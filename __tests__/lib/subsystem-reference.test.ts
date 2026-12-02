/**
 * Unit tests for src/lib/subsystemReference.ts:
 * - isSubsystemLike / isSubsystemDefinition / isSubsystemReference
 * - resolveSubsystemDefinition / resolveSubsystemSheets (including dangling & chain rejection)
 * - getSubsystemDeleteBlockReason
 * - syncReferenceParameterSchema / createReferenceParametersFromDefinition
 * - syncAllReferencesToDefinition / syncReferencePortsModelWide
 */

import type { BlockData } from '@/components/BlockNode'
import {
  isSubsystemDefinition,
  isSubsystemReference,
  resolveSubsystemDefinition,
  resolveSubsystemSheets,
  getSubsystemDeleteBlockReason,
  syncReferenceParameterSchema,
  createReferenceParametersFromDefinition,
  syncAllReferencesToDefinition,
  syncReferencePortsModelWide
} from '@/lib/subsystemReference'

describe('subsystemReference utilities', () => {
  const defBlock: BlockData = {
    id: 'def-1',
    type: 'subsystem',
    name: 'FilterDef',
    position: { x: 0, y: 0 },
    parameters: {
      codeGenStrategy: 'segregated_atomic',
      inputPorts: ['InA', 'InB'],
      outputPorts: ['OutY'],
      showEnableInput: true,
      sheets: [{ id: 'sub-sheet-1', name: 'Filter', blocks: [], connections: [], extents: { width: 600, height: 400 } }],
      parameters: [
        { name: 'cutoff', signalType: 'double', dataType: 'double', value: 10, defaultValue: '10' },
        { name: 'order', signalType: 'long', dataType: 'long', value: 2, defaultValue: '2' }
      ]
    }
  }

  const refBlock: BlockData = {
    id: 'ref-1',
    type: 'subsystem',
    name: 'FilterInst1',
    position: { x: 200, y: 0 },
    parameters: {
      isReference: true,
      referencedSubsystemId: 'def-1',
      codeGenStrategy: 'segregated_atomic',
      inputPorts: ['OldIn'],
      outputPorts: ['OldOut'],
      sheets: [],
      parameters: [
        { name: 'cutoff', signalType: 'double', dataType: 'double', value: 25, defaultValue: '25' },
        { name: 'removedParam', signalType: 'double', dataType: 'double', value: 99, defaultValue: '99' }
      ]
    }
  }

  it('classifies definitions vs references and resolves definitions/sheets', () => {
    expect(isSubsystemDefinition(defBlock)).toBe(true)
    expect(isSubsystemReference(defBlock)).toBe(false)
    expect(isSubsystemReference(refBlock)).toBe(true)
    expect(isSubsystemDefinition(refBlock)).toBe(false)

    const all = [defBlock, refBlock]
    expect(resolveSubsystemDefinition(defBlock, all)).toBe(defBlock)
    expect(resolveSubsystemDefinition(refBlock, all)).toBe(defBlock)
    expect(resolveSubsystemSheets(refBlock, all)).toHaveLength(1)

    // Dangling reference returns undefined
    const dangling: BlockData = {
      ...refBlock,
      id: 'ref-dangling',
      parameters: { isReference: true, referencedSubsystemId: 'missing-id' }
    }
    expect(resolveSubsystemDefinition(dangling, all)).toBeUndefined()
    expect(resolveSubsystemSheets(dangling, all)).toEqual([])

    // Reference-to-reference chain is rejected in v1
    const chained: BlockData = {
      ...refBlock,
      id: 'ref-chain',
      parameters: { isReference: true, referencedSubsystemId: 'ref-1' }
    }
    expect(resolveSubsystemDefinition(chained, [...all, chained])).toBeUndefined()
  })

  it('blocks deletion of a referenced definition and allows deleting unreferenced definitions', () => {
    const reason = getSubsystemDeleteBlockReason('def-1', [defBlock, refBlock])
    expect(reason).toBeDefined()
    expect(reason).toContain('FilterDef')
    expect(reason).toContain('FilterInst1')

    expect(getSubsystemDeleteBlockReason('def-1', [defBlock])).toBeUndefined()
    expect(getSubsystemDeleteBlockReason('ref-1', [defBlock, refBlock])).toBeUndefined()
  })

  it('syncs reference parameter schema while preserving matching instance values and dropping removed params', () => {
    const synced = syncReferenceParameterSchema(defBlock, refBlock)
    expect(synced).toHaveLength(2)

    const cutoff = synced.find(p => p.name === 'cutoff')!
    expect(cutoff.value).toBe(25) // preserved instance override

    const order = synced.find(p => p.name === 'order')!
    expect(order.value).toBe(2) // inherited new parameter default from definition

    expect(synced.find(p => p.name === 'removedParam')).toBeUndefined()

    // Incompatible type change resets to definition default
    const changedTypeRef: BlockData = {
      ...refBlock,
      parameters: {
        ...refBlock.parameters,
        parameters: [{ name: 'cutoff', signalType: 'double[3]', dataType: 'double[3]', value: [1, 2, 3], defaultValue: '{1, 2, 3}' }]
      }
    }
    const resynced = syncReferenceParameterSchema(defBlock, changedTypeRef)
    expect(resynced.find(p => p.name === 'cutoff')!.value).toBe(10)
  })

  it('builds fresh reference parameters and refuses non-definition inputs', () => {
    const params = createReferenceParametersFromDefinition(defBlock)
    expect(params.isReference).toBe(true)
    expect(params.referencedSubsystemId).toBe('def-1')
    expect(params.codeGenStrategy).toBe('segregated_atomic')
    expect(params.inputPorts).toEqual(['InA', 'InB'])
    expect(params.outputPorts).toEqual(['OutY'])
    expect(params.showEnableInput).toBe(true)

    expect(() => createReferenceParametersFromDefinition(refBlock)).toThrow(/definition subsystem/i)
  })

  it('propagates ports and parameter schemas via syncAllReferencesToDefinition and syncReferencePortsModelWide', () => {
    const updated = syncAllReferencesToDefinition('def-1', [defBlock, refBlock])
    const updatedRef = updated.find(b => b.id === 'ref-1')!
    expect(updatedRef.parameters?.inputPorts).toEqual(['InA', 'InB'])
    expect(updatedRef.parameters?.outputPorts).toEqual(['OutY'])
    expect(updatedRef.parameters?.showEnableInput).toBe(true)

    const sheets = [
      { id: 'main', name: 'Main', blocks: [defBlock], connections: [] },
      { id: 's2', name: 'Users', blocks: [refBlock], connections: [] }
    ]
    const syncedSheets = syncReferencePortsModelWide(sheets)
    expect(syncedSheets).not.toBe(sheets)
    expect(syncedSheets[1].blocks[0].parameters?.inputPorts).toEqual(['InA', 'InB'])
    expect(syncedSheets[1].blocks[0].parameters?.outputPorts).toEqual(['OutY'])

    // Idempotent: second call returns the exact same array reference
    expect(syncReferencePortsModelWide(syncedSheets)).toBe(syncedSheets)
  })
})
