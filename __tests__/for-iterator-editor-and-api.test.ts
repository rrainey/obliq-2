/**
 * @jest-environment node
 *
 * Tests for GitHub issue #5 (For Iterator Subsystem editor, API, type propagation,
 * navigation, clipboard, PDF export, and dialog parameter merging):
 * - block-parameter API CRUD on for_iterator_subsystem
 * - Editor multi-sheet signal type propagation into for_iterator_subsystem body sheets
 *   with iteration_index, derivative, and variable_transport_delay
 * - Navigation (getSheetPath), clipboard remap, PDF glyphs, sheetTree export plan,
 *   and mergeDialogParameters
 */

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { openStorage, type Storage } from '@/lib/server/storage'
import { handleAddBlock } from '@/app/api/model-builder/handlers/block'
import {
  handleAddBlockParameter,
  handleListBlockParameters,
  handleGetBlockParameter,
  handleUpdateBlockParameter,
  handleDeleteBlockParameter,
} from '@/app/api/model-builder/handlers/block-parameter'
import { propagateSignalTypesMultiSheet } from '@/lib/signalTypePropagation'
import { validateModelTypeCompatibilityMultiSheet } from '@/lib/typeCompatibilityValidator'
import { getSheetPath } from '@/lib/navigationUtils'
import { collectIdsFromSheets, remapClipboardSelection } from '@/lib/clipboardRemap'
import { getGlyphSpec } from '@/lib/export/blockGlyphs'
import { buildExportPlan } from '@/lib/export/sheetTree'
import { mergeDialogParameters } from '@/lib/blocks/dialogParameters'
import { Sheet } from '@/lib/simulationTypes'
import { BlockData } from '@/components/BlockNode'
import { WireData } from '@/components/Wire'

function block(
  id: string,
  type: string,
  name: string,
  parameters: Record<string, unknown> = {}
): BlockData {
  return { id, type, name, position: { x: 0, y: 0 }, parameters }
}

function wire(
  id: string,
  sourceBlockId: string,
  sourcePortIndex: number,
  targetBlockId: string,
  targetPortIndex: number
): WireData {
  return { id, sourceBlockId, sourcePortIndex, targetBlockId, targetPortIndex }
}

describe('For Iterator Subsystem: block-parameter API CRUD (issue #5)', () => {
  let dir: string
  let storage: Storage
  let modelId: string
  let fiId: string

  const call = async (fn: (c: any) => Promise<any>, body: any, query: Record<string, string> = {}) => {
    const searchParams = new URLSearchParams(query)
    const res = await fn({ storage, body, searchParams, userId: 'u', token: '', startTime: 0 } as any)
    return { status: res.status, json: await res.json() }
  }

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obliq-fi-bp-'))
    storage = openStorage(path.join(dir, 'home'), { referenceModelsDir: null })
    modelId = storage.models.create({
      name: 'FI Block Params',
      data: {
        sheets: [{ id: 'main', name: 'Main', blocks: [], connections: [], extents: { width: 800, height: 600 } }],
      } as any,
    }).id

    const added = await call(handleAddBlock, {
      modelId,
      sheetId: 'main',
      blockType: 'for_iterator_subsystem',
      name: 'Loop',
      parameters: { iterationLimit: 4 },
      position: { x: 100, y: 100 },
    })
    expect(added.status).toBe(201)
    fiId = added.json.data.block.id
  })

  afterAll(() => {
    storage.db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  test('supports add, list, get, update, and delete on a for_iterator_subsystem', async () => {
    const addRes = await call(handleAddBlockParameter, {
      modelId,
      blockId: fiId,
      name: 'BLADE_CHORD',
      dataType: 'double',
      defaultValue: '0.25',
    })
    expect(addRes.status).toBe(201)
    expect(addRes.json.data.parameter).toMatchObject({
      name: 'BLADE_CHORD',
      dataType: 'double',
      defaultValue: '0.25',
    })

    const listRes = await call(handleListBlockParameters, {}, { modelId, blockId: fiId })
    expect(listRes.status).toBe(200)
    expect(listRes.json.data.parameters).toHaveLength(1)
    expect(listRes.json.data.parameters[0].name).toBe('BLADE_CHORD')

    const getRes = await call(handleGetBlockParameter, {}, { modelId, blockId: fiId, paramName: 'BLADE_CHORD' })
    expect(getRes.status).toBe(200)
    expect(getRes.json.data.parameter.defaultValue).toBe('0.25')

    const updRes = await call(handleUpdateBlockParameter, {
      modelId,
      blockId: fiId,
      paramName: 'BLADE_CHORD',
      defaultValue: '0.35',
    })
    expect(updRes.status).toBe(200)
    expect(updRes.json.data.parameter.defaultValue).toBe('0.35')

    const delRes = await call(handleDeleteBlockParameter, {
      modelId,
      blockId: fiId,
      paramName: 'BLADE_CHORD',
    })
    expect(delRes.status).toBe(200)

    const listAfter = await call(handleListBlockParameters, {}, { modelId, blockId: fiId })
    expect(listAfter.status).toBe(200)
    expect(listAfter.json.data.parameters).toEqual([])
  })
})

describe('For Iterator Subsystem: editor type propagation, navigation, clipboard, PDF & dialog helpers (issue #5)', () => {
  const buildModel = (): Sheet[] => {
    const bodySheet: Sheet = {
      id: 'fi_body_1',
      name: 'LoopBody',
      blocks: [
        block('in_vec', 'input_port', 'VecIn', { portName: 'VecIn', dataType: 'double' }),
        block('idx', 'iteration_index', 'Idx', { indexBase: 1 }),
        block('gain', 'scale', 'Scale', { gain: 2.0 }),
        block('out_vec', 'output_port', 'VecOut', { portName: 'VecOut', dataType: 'double' }),
        block('out_idx', 'output_port', 'IdxOut', { portName: 'IdxOut', dataType: 'double' }),
      ],
      connections: [
        wire('wb1', 'in_vec', 0, 'gain', 0),
        wire('wb2', 'gain', 0, 'out_vec', 0),
        wire('wb3', 'idx', 0, 'out_idx', 0),
      ],
      extents: { width: 800, height: 600 },
    }

    const mainSheet: Sheet = {
      id: 'main',
      name: 'Main',
      blocks: [
        block('src_vec', 'source', 'SrcVec', { signalType: 'constant', value: [1, 2, 3], dataType: 'double[3]' }),
        block('src_scalar', 'source', 'SrcScalar', { signalType: 'constant', value: 1.5, dataType: 'double' }),
        block('src_delay', 'source', 'SrcDelay', { signalType: 'constant', value: 0.05, dataType: 'double' }),
        block('fi', 'for_iterator_subsystem', 'BladeLoop', {
          inputPorts: ['VecIn'],
          outputPorts: ['VecOut', 'IdxOut'],
          codeGenStrategy: 'segregated_atomic',
          iterationLimit: 4,
          indexBase: 1,
          resetStates: 'held',
          accumulateOutputs: true,
          sheets: [bodySheet],
        }),
        block('deriv', 'derivative', 'Deriv', { initialCondition: 0 }),
        block('vtd', 'variable_transport_delay', 'VTD', { maximumDelay: 1.0, maximumPoints: 256, initialInput: 0 }),
        block('out_v', 'output_port', 'OutVec', { portName: 'OutVec' }),
        block('out_i', 'output_port', 'OutIdx', { portName: 'OutIdx' }),
        block('out_d', 'output_port', 'OutDeriv', { portName: 'OutDeriv' }),
        block('out_vtd', 'output_port', 'OutVTD', { portName: 'OutVTD' }),
      ],
      connections: [
        wire('wm1', 'src_vec', 0, 'fi', 0),
        wire('wm2', 'fi', 0, 'out_v', 0),
        wire('wm3', 'fi', 1, 'out_i', 0),
        wire('wm4', 'src_vec', 0, 'deriv', 0),
        wire('wm5', 'deriv', 0, 'out_d', 0),
        wire('wm6', 'src_scalar', 0, 'vtd', 0),
        wire('wm7', 'src_delay', 0, 'vtd', 1),
        wire('wm8', 'vtd', 0, 'out_vtd', 0),
      ],
      extents: { width: 1200, height: 800 },
    }
    return [mainSheet]
  }

  test('propagates scalar and vector types into for_iterator_subsystem body and through derivative/vtd without warnings', () => {
    const sheets = buildModel()
    const prop = propagateSignalTypesMultiSheet(sheets)
    expect(prop.errors).toEqual([])

    // Inside body: VecIn receives double[3] from parent, Idx produces double
    expect(prop.signalTypes.get('wb1')?.type).toBe('double[3]')
    expect(prop.signalTypes.get('wb2')?.type).toBe('double[3]')
    expect(prop.signalTypes.get('wb3')?.type).toBe('double')

    // Parent outputs from For Iterator, Derivative, and VTD
    expect(prop.signalTypes.get('wm2')?.type).toBe('double[3]')
    expect(prop.signalTypes.get('wm3')?.type).toBe('double')
    expect(prop.signalTypes.get('wm5')?.type).toBe('double[3]')
    expect(prop.signalTypes.get('wm8')?.type).toBe('double')

    const compat = validateModelTypeCompatibilityMultiSheet(sheets)
    expect(compat.errors).toEqual([])
    expect(compat.warnings).toEqual([])
  })

  test('navigation, clipboard remap, PDF glyphs, sheetTree, and mergeDialogParameters handle for_iterator_subsystem', () => {
    const sheets = buildModel()

    // Navigation breadcrumb into body sheet
    const crumbs = getSheetPath(sheets as any, 'fi_body_1')
    expect(crumbs.map(c => c.sheetId)).toEqual(['main', 'fi_body_1'])
    expect(crumbs.map(c => c.sheetName)).toEqual(['Main', 'LoopBody'])

    // Clipboard deep ID remap collects and remaps nested sheets of for_iterator_subsystem
    const existingIds = collectIdsFromSheets(sheets as any)
    expect(existingIds.has('fi_body_1')).toBe(true)
    expect(existingIds.has('idx')).toBe(true)
    const fiBlock = sheets[0].blocks.find(b => b.id === 'fi')!
    const pasted = remapClipboardSelection({
      blocks: [fiBlock],
      wires: [],
      existingIds,
      existingNames: new Set(sheets[0].blocks.map(b => b.name)),
      positionOffset: { x: 40, y: 40 },
    })
    const pastedBody = pasted.blocks[0].parameters?.sheets?.[0]
    expect(pastedBody).toBeDefined()
    expect(pastedBody.id).not.toBe('fi_body_1')
    expect(pastedBody.blocks.every((b: BlockData) => !existingIds.has(b.id))).toBe(true)

    // PDF glyphs for the 4 block types
    expect(getGlyphSpec(fiBlock).text).toBe('For 4')
    expect(getGlyphSpec(block('i', 'iteration_index', 'I')).text).toBe('i')
    expect(getGlyphSpec(block('d', 'derivative', 'D')).text).toBe('du/dt')
    expect(getGlyphSpec(block('v', 'variable_transport_delay', 'V')).text).toBe('u(t-d)')

    // PDF export plan includes the for_iterator_subsystem body sheet
    const plan = buildExportPlan(sheets as any, 'model', 'main')
    expect(plan.sheets.map(s => s.id)).toEqual(['main', 'fi_body_1'])

    // mergeDialogParameters preserves canvas-set subsystem parameters for for_iterator_subsystem
    const merged = mergeDialogParameters(
      'for_iterator_subsystem',
      { width: 220, height: 140, sampleTimeSec: 0.01, showName: true, flipped: false, iterationLimit: 4 },
      { iterationLimit: 8, indexBase: 0, resetStates: 'reset', accumulateOutputs: false }
    )
    expect(merged).toMatchObject({
      width: 220,
      height: 140,
      sampleTimeSec: 0.01,
      showName: true,
      flipped: false,
      iterationLimit: 8,
      indexBase: 0,
      resetStates: 'reset',
      accumulateOutputs: false,
    })
  })
})
