// lib/portResolution.ts
//
// Pure helpers for subsystem port interface contracts (`inputPortSpecs`,
// `outputPortSpecs`), optional unconnected input default values, and
// port-name wire resolution (`sourcePortName`, `targetPortName`).

import type { BlockData } from '@/components/BlockNode'
import type { SubsystemPortSpec } from '@/lib/modelSchema'
import { BlockModuleFactory } from '@/lib/blocks/BlockModuleFactory'

export interface PortResolutionError {
  sheetId: string
  wireId: string
  blockId: string
  blockName: string
  direction: 'input' | 'output'
  portName: string
  message: string
}

/**
 * Unit suffix lookup table matching CLAUDE.md engineering conventions.
 * Ordered longest suffix first so `_mps2` matches before `_mps` and `_m`.
 */
const UNIT_SUFFIXES: Array<[string, string]> = [
  ['_radps2', 'rad/s^2'],
  ['_radps', 'rad/s'],
  ['_mps2', 'm/s^2'],
  ['_msec', 'ms'],
  ['_degK', 'K'],
  ['_degC', 'degC'],
  ['_mps', 'm/s'],
  ['_dps', 'deg/s'],
  ['_rad', 'rad'],
  ['_deg', 'deg'],
  ['_mAh', 'mAh'],
  ['_pct', '%'],
  ['_cm', 'cm'],
  ['_km', 'km'],
  ['_Nm', 'N*m'],
  ['_Pa', 'Pa'],
  ['_kg', 'kg'],
  ['_Hz', 'Hz'],
  ['_us', 'us'],
  ['_uT', 'uT'],
  ['_m', 'm'],
  ['_N', 'N'],
  ['_s', 's'],
  ['_V', 'V'],
  ['_A', 'A'],
  ['_W', 'W'],
]

/** Infer physical unit from a port/signal name suffix (per CLAUDE.md). */
export function inferUnitFromName(name: string): string | undefined {
  for (const [suffix, unit] of UNIT_SUFFIXES) {
    if (name.endsWith(suffix) && name.length > suffix.length) {
      return unit
    }
  }
  return undefined
}

/** Get the ordered port names of a block in the given direction. */
export function getBlockPortNames(
  block: BlockData,
  direction: 'input' | 'output'
): string[] {
  const p = block.parameters || {}
  if (block.type === 'subsystem' || block.type === 'for_iterator_subsystem') {
    const specs = (direction === 'input' ? p.inputPortSpecs : p.outputPortSpecs) as
      | SubsystemPortSpec[]
      | undefined
    if (Array.isArray(specs) && specs.length > 0) {
      return specs.map(s => s.name)
    }
    const list = (direction === 'input' ? p.inputPorts : p.outputPorts) as
      | string[]
      | undefined
    if (Array.isArray(list)) return list
    return []
  }

  // Regular block: ask its block module for port labels, falling back to port counts
  try {
    const mod = BlockModuleFactory.getBlockModule(block.type)
    const labels =
      direction === 'input'
        ? mod.getInputPortLabels?.(block)
        : mod.getOutputPortLabels?.(block)
    if (Array.isArray(labels) && labels.length > 0) return labels
    const count =
      direction === 'input'
        ? mod.getInputPortCount(block)
        : mod.getOutputPortCount(block)
    if (typeof count === 'number' && count > 0) {
      return Array.from({ length: count }, (_, i) =>
        count === 1 ? direction : `${direction}${i + 1}`
      )
    }
  } catch {
    // Unknown or annotation block (e.g. comment)
  }
  return []
}

/**
 * Resolve a port name on a block to its numeric port index.
 * Supports special `_enable` / `enable` name → -1 for enabled subsystems.
 */
export function resolvePortNameToIndex(
  block: BlockData,
  direction: 'input' | 'output',
  portName: string
): number | undefined {
  if (
    direction === 'input' &&
    (portName === '_enable' || portName === 'enable') &&
    (block.type === 'subsystem' || block.type === 'for_iterator_subsystem') &&
    block.parameters?.showEnableInput
  ) {
    return -1
  }
  const names = getBlockPortNames(block, direction)
  const idx = names.indexOf(portName)
  return idx >= 0 ? idx : undefined
}

/**
 * Resolve `sourcePortName` and `targetPortName` on all wires recursively across
 * sheets, populating concrete `sourcePortIndex` and `targetPortIndex`.
 * Does not mutate input sheets when nothing needs resolution.
 */
export function resolveSheetPortNames<S extends { id: string; blocks?: any[]; connections?: any[] }>(
  sheets: S[]
): { sheets: S[]; errors: PortResolutionError[] } {
  const errors: PortResolutionError[] = []

  const visit = <T extends { id: string; blocks?: any[]; connections?: any[] }>(list: T[]): T[] => {
    let listChanged = false
    const nextList = list.map(sheet => {
      const blocks = (sheet.blocks || []) as BlockData[]
      const blockById = new Map<string, BlockData>(blocks.map(b => [b.id, b]))

      let blocksChanged = false
      const nextBlocks = blocks.map(b => {
        let out = b
        // Keep inputPorts/outputPorts synced with inputPortSpecs/outputPortSpecs
        if (b.type === 'subsystem' || b.type === 'for_iterator_subsystem') {
          const p = b.parameters || {}
          const inSpecs = p.inputPortSpecs as SubsystemPortSpec[] | undefined
          const outSpecs = p.outputPortSpecs as SubsystemPortSpec[] | undefined
          let pChanged = false
          const nextParams: Record<string, any> = { ...p }
          if (Array.isArray(inSpecs) && inSpecs.length > 0) {
            const specNames = inSpecs.map(s => s.name)
            const curNames = (p.inputPorts || []) as string[]
            if (
              curNames.length !== specNames.length ||
              specNames.some((n, i) => curNames[i] !== n)
            ) {
              nextParams.inputPorts = specNames
              pChanged = true
            }
          }
          if (Array.isArray(outSpecs) && outSpecs.length > 0) {
            const specNames = outSpecs.map(s => s.name)
            const curNames = (p.outputPorts || []) as string[]
            if (
              curNames.length !== specNames.length ||
              specNames.some((n, i) => curNames[i] !== n)
            ) {
              nextParams.outputPorts = specNames
              pChanged = true
            }
          }
          if (Array.isArray(p.sheets) && p.sheets.length > 0) {
            const inner = visit(p.sheets)
            if (inner !== p.sheets) {
              nextParams.sheets = inner
              pChanged = true
            }
          }
          if (pChanged) {
            out = { ...b, parameters: nextParams }
            blocksChanged = true
          }
        }
        return out
      })

      if (blocksChanged) {
        blockById.clear()
        for (const b of nextBlocks) blockById.set(b.id, b)
      }

      let connsChanged = false
      const nextConns = (sheet.connections || []).map((c: any) => {
        let next = c
        if (typeof c.sourcePortName === 'string' && c.sourcePortName.length > 0) {
          const srcBlock = blockById.get(c.sourceBlockId)
          if (srcBlock) {
            const resolved = resolvePortNameToIndex(srcBlock, 'output', c.sourcePortName)
            if (resolved === undefined) {
              errors.push({
                sheetId: sheet.id,
                wireId: c.id,
                blockId: srcBlock.id,
                blockName: srcBlock.name,
                direction: 'output',
                portName: c.sourcePortName,
                message: `Wire "${c.id}": block "${srcBlock.name}" has no output port named "${c.sourcePortName}"`,
              })
            } else if (next.sourcePortIndex !== resolved) {
              next = { ...next, sourcePortIndex: resolved }
              connsChanged = true
            }
          }
        }
        if (typeof c.targetPortName === 'string' && c.targetPortName.length > 0) {
          const tgtBlock = blockById.get(c.targetBlockId)
          if (tgtBlock) {
            const resolved = resolvePortNameToIndex(tgtBlock, 'input', c.targetPortName)
            if (resolved === undefined) {
              errors.push({
                sheetId: sheet.id,
                wireId: c.id,
                blockId: tgtBlock.id,
                blockName: tgtBlock.name,
                direction: 'input',
                portName: c.targetPortName,
                message: `Wire "${c.id}": block "${tgtBlock.name}" has no input port named "${c.targetPortName}"`,
              })
            } else if (next.targetPortIndex !== resolved) {
              next = { ...next, targetPortIndex: resolved }
              connsChanged = true
            }
          }
        }
        return next
      })

      if (!blocksChanged && !connsChanged) return sheet
      listChanged = true
      return {
        ...sheet,
        ...(blocksChanged ? { blocks: nextBlocks } : {}),
        ...(connsChanged ? { connections: nextConns } : {}),
      }
    })
    return listChanged ? nextList : list
  }

  return { sheets: visit(sheets), errors }
}

/**
 * Look up the declared input port specification for a subsystem block by index or name.
 */
export function getSubsystemInputPortSpec(
  subsystemBlock: BlockData,
  portIndex: number,
  portName?: string
): SubsystemPortSpec | undefined {
  const specs = subsystemBlock.parameters?.inputPortSpecs as SubsystemPortSpec[] | undefined
  if (!Array.isArray(specs) || specs.length === 0) return undefined
  if (portName) {
    const byName = specs.find(s => s.name === portName)
    if (byName) return byName
  }
  return specs[portIndex]
}

/**
 * Return the optional default value and type for an unconnected subsystem input port.
 * Checks `inputPortSpecs` first, then the inner `input_port` block's `defaultValue`.
 */
export function getSubsystemInputDefault(
  subsystemBlock: BlockData,
  portIndex: number,
  portName: string,
  innerPortBlock?: BlockData
): { dataType: string; defaultValue: string } | undefined {
  const spec = getSubsystemInputPortSpec(subsystemBlock, portIndex, portName)
  if (spec && spec.defaultValue !== undefined && spec.defaultValue !== '') {
    return {
      dataType: spec.dataType || String(innerPortBlock?.parameters?.dataType || 'double'),
      defaultValue: String(spec.defaultValue),
    }
  }
  const innerDefault = innerPortBlock?.parameters?.defaultValue
  if (innerDefault !== undefined && innerDefault !== null && String(innerDefault) !== '') {
    return {
      dataType: spec?.dataType || String(innerPortBlock?.parameters?.dataType || 'double'),
      defaultValue: String(innerDefault),
    }
  }
  return undefined
}

/**
 * Infer structured `inputPortSpecs` and `outputPortSpecs` for a subsystem block
 * from its existing port lists, inner port blocks, and optional propagated type map.
 * Non-destructive: returns new arrays without mutating the input block.
 */
export function inferSubsystemPortSpecs(
  subsystemBlock: BlockData,
  innerTypeMap?: Map<string, string>
): { inputPortSpecs: SubsystemPortSpec[]; outputPortSpecs: SubsystemPortSpec[] } {
  const p = subsystemBlock.parameters || {}
  const existingIn = (p.inputPortSpecs || []) as SubsystemPortSpec[]
  const existingOut = (p.outputPortSpecs || []) as SubsystemPortSpec[]
  const existingInByName = new Map(existingIn.map(s => [s.name, s]))
  const existingOutByName = new Map(existingOut.map(s => [s.name, s]))

  const inNames: string[] = Array.isArray(p.inputPorts)
    ? p.inputPorts
    : existingIn.map(s => s.name)
  const outNames: string[] = Array.isArray(p.outputPorts)
    ? p.outputPorts
    : existingOut.map(s => s.name)

  const innerBlocks: BlockData[] = []
  for (const sh of (p.sheets || []) as Array<{ blocks?: BlockData[] }>) {
    for (const b of sh.blocks || []) innerBlocks.push(b)
  }

  const findPortBlock = (type: 'input_port' | 'output_port', name: string) =>
    innerBlocks.find(
      b => b.type === type && (b.parameters?.portName === name || b.name === name)
    )

  const inputPortSpecs: SubsystemPortSpec[] = inNames.map(name => {
    const prev = existingInByName.get(name)
    const pb = findPortBlock('input_port', name)
    const dataType =
      prev?.dataType ||
      (pb && innerTypeMap?.get(pb.id)) ||
      String(pb?.parameters?.dataType || 'double')
    const rawDef = prev?.defaultValue ?? pb?.parameters?.defaultValue
    const defaultValue =
      rawDef !== undefined && rawDef !== null && String(rawDef) !== ''
        ? String(rawDef)
        : undefined
    return {
      name,
      dataType,
      ...(prev?.unit || inferUnitFromName(name)
        ? { unit: prev?.unit ?? inferUnitFromName(name) }
        : {}),
      ...(prev?.description ? { description: prev.description } : {}),
      ...(defaultValue !== undefined ? { defaultValue } : {}),
    }
  })

  const outputPortSpecs: SubsystemPortSpec[] = outNames.map(name => {
    const prev = existingOutByName.get(name)
    const pb = findPortBlock('output_port', name)
    const dataType =
      prev?.dataType ||
      (pb && innerTypeMap?.get(pb.id)) ||
      String(pb?.parameters?.dataType || 'double')
    return {
      name,
      dataType,
      ...(prev?.unit || inferUnitFromName(name)
        ? { unit: prev?.unit ?? inferUnitFromName(name) }
        : {}),
      ...(prev?.description ? { description: prev.description } : {}),
    }
  })

  return { inputPortSpecs, outputPortSpecs }
}
