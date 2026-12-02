/**
 * Tests for CodeGenerationValidator, CCodeBuilder utilities, and wasmExports parity
 * with the C functions emitted by WasmCodeGenerator.
 */

import { CodeGenerationValidator } from '@/lib/codegen/CodeGenerationValidator'
import { CCodeBuilder } from '@/lib/codegen/CCodeBuilder'
import type { FlattenedBlock, FlattenedConnection, FlattenedModel } from '@/lib/codegen/ModelFlattener'
import { WASM_EXPORTED_FUNCTIONS, emccExportedFunctionsArg } from '@/lib/wasm/wasmExports'
import { WasmCodeGenerator } from '@/lib/wasm/codegen/WasmCodeGenerator'
import type { Sheet } from '@/lib/simulationTypes'

function makeBlock(
  originalId: string,
  flattenedName: string,
  type: string,
  parameters: Record<string, unknown> = {}
): FlattenedBlock {
  return {
    originalId,
    flattenedName,
    originalSheetId: 'main',
    subsystemPath: [],
    enableScope: null,
    sampleScope: null,
    block: {
      id: originalId,
      type,
      name: flattenedName,
      position: { x: 0, y: 0 },
      parameters
    }
  }
}

function makeConn(
  id: string,
  sourceBlockId: string,
  sourcePortIndex: number,
  targetBlockId: string,
  targetPortIndex: number
): FlattenedConnection {
  return {
    id,
    originalWireId: id,
    sourceBlockId,
    sourcePortIndex,
    targetBlockId,
    targetPortIndex,
    connectionType: 'direct'
  }
}

function makeFlattenedModel(overrides: Partial<FlattenedModel> = {}): FlattenedModel {
  const blocks = overrides.blocks ?? []
  const connections = overrides.connections ?? []
  return {
    blocks,
    connections,
    blockMap: new Map(blocks.map(b => [b.originalId, b])),
    enableScopes: new Map(),
    subsystemEnableInfo: [],
    segregatedSubsystems: [],
    parameters: [],
    metadata: {
      modelName: 'TestModel',
      totalBlocks: blocks.length,
      totalConnections: connections.length,
      subsystemCount: 0,
      maxNestingDepth: 0
    },
    ...overrides
  }
}

describe('CodeGenerationValidator', () => {
  it('passes a clean flattened model with no errors', () => {
    const validator = new CodeGenerationValidator()
    const model = makeFlattenedModel({
      blocks: [
        makeBlock('in1', 'Input1', 'input_port', { portName: 'u', dataType: 'double' }),
        makeBlock('g1', 'Gain1', 'scale', { gain: 2 })
      ],
      connections: [makeConn('w1', 'in1', 0, 'g1', 0)]
    })

    const res = validator.validate(model)
    expect(res.valid).toBe(true)
    expect(res.errors).toEqual([])
  })

  it('detects duplicate flattened names, dangling connections, and multiple connections to one input port', () => {
    const validator = new CodeGenerationValidator()
    const model = makeFlattenedModel({
      blocks: [
        makeBlock('b1', 'DupName', 'source', { value: 1 }),
        makeBlock('b2', 'DupName', 'source', { value: 2 }),
        makeBlock('g1', 'Gain', 'scale', { gain: 1 })
      ],
      connections: [
        makeConn('w1', 'b1', 0, 'g1', 0),
        makeConn('w2', 'b2', 0, 'g1', 0),
        makeConn('w3', 'ghost', 0, 'g1', 1)
      ]
    })

    const res = validator.validate(model)
    expect(res.valid).toBe(false)
    const codes = res.errors.map(e => e.code)
    expect(codes).toContain('DUPLICATE_NAME')
    expect(codes).toContain('MULTIPLE_INPUT_CONNECTIONS')
    expect(codes).toContain('INVALID_CONNECTION')
  })

  it('emits UNSUPPORTED_BLOCK warning for unknown block types while allowing signal_display/signal_logger', () => {
    const validator = new CodeGenerationValidator()
    const model = makeFlattenedModel({
      blocks: [
        makeBlock('disp1', 'Disp', 'signal_display'),
        makeBlock('unk1', 'Mystery', 'nonexistent_block_type')
      ]
    })

    const res = validator.validate(model)
    expect(res.warnings.some(w => w.code === 'UNSUPPORTED_BLOCK' && w.blockId === 'unk1')).toBe(true)
    expect(res.warnings.some(w => w.blockId === 'disp1')).toBe(false)
  })
})

describe('CCodeBuilder helpers', () => {
  it('sanitizes C identifiers and generates valid include guards', () => {
    expect(CCodeBuilder.sanitizeIdentifier('My Block 1!')).toBe('My_Block_1_')
    expect(CCodeBuilder.sanitizeIdentifier('123start')).toBe('_123start')

    const guard = CCodeBuilder.generateIncludeGuard('flight-ctrl.h')
    expect(guard.start).toContain('#ifndef FLIGHT_CTRL_H')
    expect(guard.start).toContain('#define FLIGHT_CTRL_H')
    expect(guard.end).toContain('#endif')
  })
})

describe('wasmExports parity with WasmCodeGenerator', () => {
  it('every _wasm_* symbol in WASM_EXPORTED_FUNCTIONS is defined in generated wasmWrapper', () => {
    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          { id: 'in1', type: 'input_port', name: 'u', position: { x: 0, y: 0 }, parameters: { portName: 'u', dataType: 'double' } },
          { id: 'disp1', type: 'signal_display', name: 'Scope', position: { x: 100, y: 0 }, parameters: { maxSamples: 100 } },
          { id: 'out1', type: 'output_port', name: 'y', position: { x: 200, y: 0 }, parameters: { portName: 'y' } }
        ],
        connections: [
          { id: 'w1', sourceBlockId: 'in1', sourcePortIndex: 0, targetBlockId: 'disp1', targetPortIndex: 0 },
          { id: 'w2', sourceBlockId: 'in1', sourcePortIndex: 0, targetBlockId: 'out1', targetPortIndex: 0 }
        ],
        extents: { width: 800, height: 600 }
      }
    ]

    const gen = new WasmCodeGenerator({ modelName: 'ExportParityModel' })
    const { wasmWrapper } = gen.generateWasm(sheets)

    const wasmFns = WASM_EXPORTED_FUNCTIONS.filter(fn => fn.startsWith('_wasm_'))
    expect(wasmFns.length).toBeGreaterThan(10)

    for (const exported of wasmFns) {
      const cName = exported.slice(1) // strip leading underscore
      expect(wasmWrapper).toContain(`${cName}(`)
    }

    const arg = emccExportedFunctionsArg()
    expect(arg).toContain('EXPORTED_FUNCTIONS=')
    expect(arg).toContain('\\"_wasm_init\\"')
    expect(arg).toContain('\\"_malloc\\"')
    expect(arg).toContain('\\"_free\\"')
  })
})
