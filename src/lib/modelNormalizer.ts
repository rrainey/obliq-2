// lib/modelNormalizer.ts
//
// Pure normalization pass for minimal / externally generated obliq-2 model JSON
// (e.g. Python scripts). Leaves already-canonical ModelData unchanged while:
//   - Filling optional authoring defaults (version, metadata, globalSettings,
//     sheet id/name/extents, block id/position, wire id, library codeGenStrategy)
//   - Converting JSON numbers, booleans, 1D/2D arrays into C99 initializer strings
//     on ModelParameter.defaultValue, SubsystemPortSpec.defaultValue, and
//     DataStore.initialValue
//   - Resolving wire `sourceBlock`/`targetBlock` (by block name or id),
//     `sourcePort`/`targetPort` aliases, and single-port default index 0
//   - Resolving `sourcePortName`/`targetPortName` via `resolveSheetPortNames`

import { BlockModuleFactory } from '@/lib/blocks/BlockModuleFactory'
import { resolveSheetPortNames, type PortResolutionError } from '@/lib/portResolution'

export interface ModelNormalizationIssue {
  path: string
  message: string
}

/**
 * Format a JSON primitive or 1D/2D numeric/boolean array into a C99 initializer string.
 * Examples:
 *   9.81                  -> "9.81"
 *   true                  -> "true"
 *   [0, 0, 9.81]          -> "{0, 0, 9.81}"
 *   [[1, 0], [0, 1]]      -> "{{1, 0}, {0, 1}}"
 *   "{0.0, 0.0, 9.81}"    -> "{0.0, 0.0, 9.81}"
 */
export function formatC99Initializer(val: unknown): string | undefined {
  if (val === undefined || val === null) return undefined
  if (typeof val === 'string') return val
  if (typeof val === 'boolean') return val ? 'true' : 'false'
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '0.0'
    return String(val)
  }
  if (Array.isArray(val)) {
    const items = val.map((item) => formatC99Initializer(item) ?? '0')
    return `{${items.join(', ')}}`
  }
  return String(val)
}

function slugifyId(name: string, fallback: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return cleaned || fallback
}

function normalizeParameter(param: any): any {
  if (!param || typeof param !== 'object') return param
  let out = param
  if ('defaultValue' in param && param.defaultValue !== undefined && typeof param.defaultValue !== 'string') {
    out = { ...out, defaultValue: formatC99Initializer(param.defaultValue) }
  }
  if (
    out.defaultValue === undefined &&
    'value' in out &&
    out.value !== undefined &&
    typeof out.dataType === 'string'
  ) {
    out = { ...out, defaultValue: formatC99Initializer(out.value) }
  }
  return out
}

function normalizePortSpec(spec: any): any {
  if (!spec || typeof spec !== 'object') return spec
  if ('defaultValue' in spec && spec.defaultValue !== undefined && typeof spec.defaultValue !== 'string') {
    return { ...spec, defaultValue: formatC99Initializer(spec.defaultValue) }
  }
  return spec
}

function normalizeDataStore(ds: any): any {
  if (!ds || typeof ds !== 'object') return ds
  if ('initialValue' in ds && ds.initialValue !== undefined && typeof ds.initialValue !== 'string') {
    return { ...ds, initialValue: formatC99Initializer(ds.initialValue) }
  }
  return ds
}

function getKnownSinglePortCount(block: any, direction: 'input' | 'output'): number | null {
  if (!block || typeof block !== 'object') return null
  const p = block.parameters || {}
  if (block.type === 'subsystem' || block.type === 'for_iterator_subsystem') {
    const specs = direction === 'input' ? p.inputPortSpecs : p.outputPortSpecs
    if (Array.isArray(specs) && specs.length > 0) return specs.length
    const list = direction === 'input' ? p.inputPorts : p.outputPorts
    if (Array.isArray(list)) return list.length
    return null
  }
  try {
    const mod = BlockModuleFactory.getBlockModule(block.type)
    const count =
      direction === 'input' ? mod.getInputPortCount(block) : mod.getOutputPortCount(block)
    return typeof count === 'number' ? count : null
  } catch {
    return null
  }
}

function normalizeSheet(
  rawSheet: any,
  sheetIndex: number,
  sheetPath: string,
  issues: ModelNormalizationIssue[]
): any {
  if (!rawSheet || typeof rawSheet !== 'object') return rawSheet

  const sheetId =
    typeof rawSheet.id === 'string' && rawSheet.id.trim().length > 0
      ? rawSheet.id
      : sheetIndex === 0
        ? 'main'
        : `sheet_${sheetIndex + 1}`
  const sheetName =
    typeof rawSheet.name === 'string' && rawSheet.name.trim().length > 0
      ? rawSheet.name
      : sheetIndex === 0
        ? 'Main'
        : `Sheet ${sheetIndex + 1}`

  const usedIds = new Set<string>()
  const rawBlocks = Array.isArray(rawSheet.blocks) ? rawSheet.blocks : []
  const normalizedBlocks = rawBlocks.map((rawBlock: any, bIdx: number) => {
    if (!rawBlock || typeof rawBlock !== 'object') return rawBlock
    let block = rawBlock

    // Default missing block id from name (preserving explicit empty string "" so schema catches it)
    if (block.id === undefined) {
      const base = slugifyId(typeof block.name === 'string' ? block.name : '', `block_${bIdx + 1}`)
      let candidate = base
      let n = 2
      while (usedIds.has(candidate)) {
        candidate = `${base}_${n++}`
      }
      block = { ...block, id: candidate }
    }
    if (typeof block.id === 'string' && block.id.length > 0) {
      usedIds.add(block.id)
    }

    // Default missing position so external scripts can omit coordinates before running obliq:layout
    if (block.position === undefined) {
      block = { ...block, position: { x: 0, y: 0 } }
    }

    // Normalize subsystem / component parameters, port specs, data stores, nested sheets
    if (block.parameters && typeof block.parameters === 'object') {
      let params = block.parameters
      let paramsChanged = false

      if (Array.isArray(params.parameters)) {
        const nextParams = params.parameters.map(normalizeParameter)
        if (nextParams.some((p: any, i: number) => p !== params.parameters[i])) {
          params = { ...params, parameters: nextParams }
          paramsChanged = true
        }
      }
      if (Array.isArray(params.inputPortSpecs)) {
        const nextSpecs = params.inputPortSpecs.map(normalizePortSpec)
        if (nextSpecs.some((s: any, i: number) => s !== params.inputPortSpecs[i])) {
          params = { ...params, inputPortSpecs: nextSpecs }
          paramsChanged = true
        }
      }
      if (Array.isArray(params.outputPortSpecs)) {
        const nextSpecs = params.outputPortSpecs.map(normalizePortSpec)
        if (nextSpecs.some((s: any, i: number) => s !== params.outputPortSpecs[i])) {
          params = { ...params, outputPortSpecs: nextSpecs }
          paramsChanged = true
        }
      }
      if (Array.isArray(params.dataStores)) {
        const nextStores = params.dataStores.map(normalizeDataStore)
        if (nextStores.some((s: any, i: number) => s !== params.dataStores[i])) {
          params = { ...params, dataStores: nextStores }
          paramsChanged = true
        }
      }
      if (
        (block.type === 'subsystem' || block.type === 'for_iterator_subsystem') &&
        params.externalRef?.kind === 'library' &&
        params.codeGenStrategy === undefined
      ) {
        params = { ...params, codeGenStrategy: 'segregated' }
        paramsChanged = true
      }
      if (Array.isArray(params.sheets) && params.sheets.length > 0) {
        const nextInner = params.sheets.map((inner: any, iIdx: number) =>
          normalizeSheet(inner, iIdx, `${sheetPath}.blocks.${bIdx}.parameters.sheets.${iIdx}`, issues)
        )
        if (nextInner.some((s: any, i: number) => s !== params.sheets[i])) {
          params = { ...params, sheets: nextInner }
          paramsChanged = true
        }
      }
      if (paramsChanged) {
        block = { ...block, parameters: params }
      }
    }

    return block
  })

  // Build lookups for resolving wire `sourceBlock` / `targetBlock` by id or unique name
  const blockById = new Map<string, any>()
  const blocksByName = new Map<string, any[]>()
  for (const b of normalizedBlocks) {
    if (!b || typeof b !== 'object') continue
    if (typeof b.id === 'string' && b.id.length > 0) blockById.set(b.id, b)
    if (typeof b.name === 'string' && b.name.length > 0) {
      const list = blocksByName.get(b.name) || []
      list.push(b)
      blocksByName.set(b.name, list)
    }
  }

  const resolveBlockRef = (
    refName: string,
    connPath: string,
    field: 'sourceBlock' | 'targetBlock'
  ): string | undefined => {
    if (blockById.has(refName)) return refName
    const matches = blocksByName.get(refName) || []
    if (matches.length === 1) return matches[0].id
    if (matches.length > 1) {
      issues.push({
        path: `${connPath}.${field}`,
        message: `Ambiguous block name "${refName}" on sheet "${sheetName}" (${matches.length} matches); use ${field}Id instead`,
      })
      return undefined
    }
    issues.push({
      path: `${connPath}.${field}`,
      message: `No block named "${refName}" found on sheet "${sheetName}"`,
    })
    return undefined
  }

  const usedWireIds = new Set<string>()
  const rawConns = Array.isArray(rawSheet.connections) ? rawSheet.connections : []
  const normalizedConns = rawConns.map((rawConn: any, cIdx: number) => {
    if (!rawConn || typeof rawConn !== 'object') return rawConn
    const connPath = `${sheetPath}.connections.${cIdx}`
    let conn = rawConn
    let changed = false

    const ensureCopy = () => {
      if (!changed) {
        conn = { ...rawConn }
        changed = true
      }
    }

    // Auto-generate missing wire id
    if (conn.id === undefined) {
      let candidate = `w_${cIdx + 1}`
      let n = cIdx + 2
      while (usedWireIds.has(candidate)) {
        candidate = `w_${n++}`
      }
      ensureCopy()
      conn.id = candidate
    }
    if (typeof conn.id === 'string' && conn.id.length > 0) {
      usedWireIds.add(conn.id)
    }

    // Resolve sourceBlock -> sourceBlockId
    if (!conn.sourceBlockId && typeof conn.sourceBlock === 'string' && conn.sourceBlock.length > 0) {
      const resolvedId = resolveBlockRef(conn.sourceBlock, connPath, 'sourceBlock')
      if (resolvedId) {
        ensureCopy()
        conn.sourceBlockId = resolvedId
        delete conn.sourceBlock
      }
    }
    // Resolve targetBlock -> targetBlockId
    if (!conn.targetBlockId && typeof conn.targetBlock === 'string' && conn.targetBlock.length > 0) {
      const resolvedId = resolveBlockRef(conn.targetBlock, connPath, 'targetBlock')
      if (resolvedId) {
        ensureCopy()
        conn.targetBlockId = resolvedId
        delete conn.targetBlock
      }
    }

    // Normalize sourcePort / targetPort aliases -> sourcePortName / targetPortName
    if (conn.sourcePortName === undefined && typeof conn.sourcePort === 'string' && conn.sourcePort.length > 0) {
      ensureCopy()
      conn.sourcePortName = conn.sourcePort
      delete conn.sourcePort
    }
    if (conn.targetPortName === undefined && typeof conn.targetPort === 'string' && conn.targetPort.length > 0) {
      ensureCopy()
      conn.targetPortName = conn.targetPort
      delete conn.targetPort
    }

    // Default port index to 0 when the referenced block has exactly 1 port in that direction
    if (conn.sourcePortIndex === undefined && !conn.sourcePortName && conn.sourceBlockId) {
      const srcBlock = blockById.get(conn.sourceBlockId)
      if (getKnownSinglePortCount(srcBlock, 'output') === 1) {
        ensureCopy()
        conn.sourcePortIndex = 0
      }
    }
    if (conn.targetPortIndex === undefined && !conn.targetPortName && conn.targetBlockId) {
      const tgtBlock = blockById.get(conn.targetBlockId)
      if (getKnownSinglePortCount(tgtBlock, 'input') === 1) {
        ensureCopy()
        conn.targetPortIndex = 0
      }
    }

    return conn
  })

  return {
    ...rawSheet,
    id: sheetId,
    name: sheetName,
    blocks: normalizedBlocks,
    connections: normalizedConns,
    extents: rawSheet.extents ?? { width: 1000, height: 800 },
  }
}

/**
 * Normalize raw/minimal model JSON into canonical ModelData form without mutating input.
 * Already-canonical models are preserved intact.
 */
export function normalizeModelData<T extends Record<string, any>>(
  raw: T
): { data: T; issues: ModelNormalizationIssue[]; portErrors: PortResolutionError[] } {
  const issues: ModelNormalizationIssue[] = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { data: raw, issues, portErrors: [] }
  }

  const next: Record<string, any> = { ...raw }

  if (next.version === undefined) {
    next.version = '2.3'
  }

  if (next.metadata === undefined) {
    next.metadata = { created: new Date().toISOString(), description: '' }
  } else if (next.metadata && typeof next.metadata === 'object' && !next.metadata.created) {
    next.metadata = { ...next.metadata, created: new Date().toISOString() }
  }

  if (next.globalSettings === undefined) {
    next.globalSettings = {
      simulationTimeStep: 0.01,
      simulationDuration: 10.0,
      integrationAlgorithm: 'rk4',
    }
  } else if (next.globalSettings && typeof next.globalSettings === 'object') {
    const gs = next.globalSettings
    if (gs.simulationTimeStep === undefined || gs.simulationDuration === undefined) {
      next.globalSettings = {
        simulationTimeStep: 0.01,
        simulationDuration: 10.0,
        ...gs,
      }
    }
  }

  if (Array.isArray(next.parameters)) {
    next.parameters = next.parameters.map(normalizeParameter)
  }
  if (Array.isArray(next.dataStores)) {
    next.dataStores = next.dataStores.map(normalizeDataStore)
  }

  let portErrors: PortResolutionError[] = []
  if (Array.isArray(next.sheets)) {
    const normalizedSheets = next.sheets.map((s: any, idx: number) =>
      normalizeSheet(s, idx, `sheets.${idx}`, issues)
    )
    const resolved = resolveSheetPortNames(normalizedSheets)
    next.sheets = resolved.sheets
    portErrors = resolved.errors
  }

  return { data: next as T, issues, portErrors }
}
