// lib/externalReferences.ts
//
// Unified external reference resolver for obliq-2:
//   - kind: 'library' — versioned Component Library subsystems (segregated_atomic,
//     per-instance parameters, encapsulated local data stores, deduplicated
//     embedded snapshots in ModelData.componentSnapshots, transitive composition).
//   - kind: 'model'   — local saved models (backwards-compatible with legacy
//     parameters.modelRef).
//
// Pure TypeScript (no Node fs/db/React imports) so editor, API routes, CLI
// commands, and Jest tests all run the exact same resolution logic.

import type {
  EmbeddedComponentSnapshot,
  ExternalRef,
  ModelLibraryRequirement,
  ModelParameter,
  SubsystemPortSpec
} from '@/lib/modelSchema'
import type {
  ComponentParamDiff,
  ComponentPortDiff,
  ComponentProvenanceRecord,
  ResolvedComponent
} from '@/lib/libraries/types'
import { makeSnapshotKey, toEmbeddedSnapshot } from '@/lib/libraries/types'
import {
  expandModelReferences,
  isModelReference,
  modelRefOf,
  remapReferencePorts,
  type ModelLoader
} from '@/lib/modelReferences'
import { resolveSheetPortNames } from '@/lib/portResolution'
import { syncReferenceParameterSchema } from '@/lib/subsystemReference'
import { CCodeBuilder } from '@/lib/codegen/CCodeBuilder'

export const MAX_EXTERNAL_REFERENCE_DEPTH = 8

export type LibraryExternalRef = Extract<ExternalRef, { kind: 'library' }>
export type ModelExternalRef = Extract<ExternalRef, { kind: 'model' }>

export interface ComponentLoadRequest {
  libraryId: string
  componentId: string
  /** Tag, commit SHA, or 'local' */
  ref: string
  /** Optional pinned commit SHA */
  commit?: string
  /** Optional repo URL hint from model.libraries[] */
  repoUrl?: string
}

export type ComponentLoader = (req: ComponentLoadRequest) => ResolvedComponent

export class ExternalReferenceError extends Error {
  readonly code: string
  readonly libraryId?: string
  readonly componentId?: string
  readonly repoUrl?: string

  constructor(
    message: string,
    opts: { code?: string; libraryId?: string; componentId?: string; repoUrl?: string } = {}
  ) {
    super(message)
    this.name = 'ExternalReferenceError'
    this.code = opts.code || 'EXTERNAL_REFERENCE_ERROR'
    this.libraryId = opts.libraryId
    this.componentId = opts.componentId
    this.repoUrl = opts.repoUrl
  }
}

export interface ExternalModelDataLike {
  version?: string
  sheets?: any[]
  parameters?: any[]
  dataStores?: any[]
  libraries?: ModelLibraryRequirement[]
  componentSnapshots?: Record<string, EmbeddedComponentSnapshot>
}

export interface ExternalExpandLoaders {
  loadComponent?: ComponentLoader
  loadModel?: ModelLoader
  /** Library IDs currently toggled into local working-tree dev override */
  liveOverrideLibraries?: Set<string>
}

export interface ExternalExpandResult<T extends ExternalModelDataLike> {
  data: T
  modelDependencies: Array<{ modelId: string; name: string; version: number | null; hash: string }>
  componentProvenance: ComponentProvenanceRecord[]
  hydratedSnapshots: Record<string, EmbeddedComponentSnapshot>
  hasDirtyComponents: boolean
}

/** True if a block carries either the new externalRef or legacy modelRef. */
export function isExternalReference(block: any): boolean {
  if (!block || (block.type !== 'subsystem' && block.type !== 'for_iterator_subsystem')) {
    return false
  }
  const ext = block.parameters?.externalRef
  if (ext && typeof ext === 'object' && (ext.kind === 'library' || ext.kind === 'model')) {
    return true
  }
  return isModelReference(block)
}

/** Return normalized ExternalRef for a block, or null if not an external reference. */
export function externalRefOf(block: any): ExternalRef | null {
  if (!block || (block.type !== 'subsystem' && block.type !== 'for_iterator_subsystem')) {
    return null
  }
  const ext = block.parameters?.externalRef
  if (ext && typeof ext === 'object') {
    if (ext.kind === 'library' && ext.libraryId && ext.componentId) {
      return {
        kind: 'library',
        libraryId: String(ext.libraryId),
        componentId: String(ext.componentId),
        ref: String(ext.ref || ext.commit || 'HEAD'),
        ...(ext.commit ? { commit: String(ext.commit) } : {}),
        ...(ext.contentHash ? { contentHash: String(ext.contentHash) } : {}),
        ...(ext.snapshotKey ? { snapshotKey: String(ext.snapshotKey) } : {}),
        ...(ext.dirty ? { dirty: true } : {}),
      }
    }
    if (ext.kind === 'model' && ext.modelId) {
      return {
        kind: 'model',
        modelId: String(ext.modelId),
        version: typeof ext.version === 'number' && ext.version > 0 ? ext.version : null,
        ...(ext.name ? { name: String(ext.name) } : {}),
        ...(ext.snapshotKey ? { snapshotKey: String(ext.snapshotKey) } : {}),
      }
    }
  }
  const legacy = modelRefOf(block)
  if (legacy) {
    return {
      kind: 'model',
      modelId: legacy.modelId,
      version: legacy.version,
      ...(legacy.name ? { name: legacy.name } : {}),
    }
  }
  return null
}

export function isLibraryComponentRef(block: any): boolean {
  return externalRefOf(block)?.kind === 'library'
}

/** True if any sheet (recursively) contains a library or model external reference. */
export function hasExternalReferences(sheets: any[]): boolean {
  for (const sheet of sheets || []) {
    for (const b of sheet.blocks || []) {
      if (isExternalReference(b)) return true
      if (Array.isArray(b.parameters?.sheets) && hasExternalReferences(b.parameters.sheets)) {
        return true
      }
    }
  }
  return false
}

/** Collect all unique ExternalRefs across sheets (not recursing into unexpanded refs). */
export function collectExternalRefs(sheets: any[]): ExternalRef[] {
  const seen = new Map<string, ExternalRef>()
  const walk = (list: any[]) => {
    for (const sh of list || []) {
      for (const b of sh.blocks || []) {
        const ref = externalRefOf(b)
        if (ref) {
          const key =
            ref.kind === 'library'
              ? `lib:${ref.libraryId}/${ref.componentId}@${ref.commit || ref.ref}`
              : `mod:${ref.modelId}@${ref.version ?? 'latest'}`
          seen.set(key, ref)
        }
        if (Array.isArray(b.parameters?.sheets)) walk(b.parameters.sheets)
      }
    }
  }
  walk(sheets)
  return [...seen.values()]
}

function findMatchingSnapshot(
  ref: LibraryExternalRef,
  snapshots: Record<string, EmbeddedComponentSnapshot> | undefined
): { key: string; snapshot: EmbeddedComponentSnapshot } | null {
  if (!snapshots) return null
  if (ref.snapshotKey && snapshots[ref.snapshotKey]) {
    const snap = snapshots[ref.snapshotKey]!
    if (snap.libraryId === ref.libraryId && snap.componentId === ref.componentId) {
      return { key: ref.snapshotKey, snapshot: snap }
    }
  }
  if (ref.commit) {
    const expectedKey = makeSnapshotKey(ref.libraryId, ref.componentId, ref.commit)
    if (snapshots[expectedKey]) {
      return { key: expectedKey, snapshot: snapshots[expectedKey]! }
    }
    for (const [k, snap] of Object.entries(snapshots)) {
      if (
        snap.libraryId === ref.libraryId &&
        snap.componentId === ref.componentId &&
        snap.commit === ref.commit
      ) {
        return { key: k, snapshot: snap }
      }
    }
  }
  return null
}

/** Build a clean, collision-free C module stem for a library component snapshot. */
function buildCModuleName(
  componentId: string,
  commit: string,
  hasMultipleCommitsForComponent: boolean
): string {
  const base = CCodeBuilder.sanitizeIdentifier(componentId)
  if (!hasMultipleCommitsForComponent) return base
  const suffix = commit === 'local-dirty' ? 'dirty' : commit.slice(0, 7)
  return CCodeBuilder.sanitizeIdentifier(`${base}_${suffix}`)
}

/**
 * Expand all external references (both library components and local model
 * references) into standard obliq-2 subsystems ready for CodeGenerator.
 *
 * Library components expand to deduplicated `segregated_atomic` shared modules
 * with per-instance parameter overrides and encapsulated local data stores.
 * Legacy `modelRef` blocks keep their exact backwards-compatible behavior.
 */
export function expandExternalReferences<T extends ExternalModelDataLike>(
  data: T,
  loaders: ExternalExpandLoaders = {},
  opts: { rootName?: string } = {}
): ExternalExpandResult<T> {
  const rootName = opts.rootName || 'this model'
  const repoUrlByLib = new Map<string, string>()
  for (const lib of data.libraries || []) {
    if (lib.id && lib.repoUrl) repoUrlByLib.set(lib.id, lib.repoUrl)
  }

  const hydratedSnapshots: Record<string, EmbeddedComponentSnapshot> = {
    ...(data.componentSnapshots || {}),
  }
  const provenanceMap = new Map<string, ComponentProvenanceRecord>()
  const resolvedCache = new Map<string, { key: string; snapshot: EmbeddedComponentSnapshot; repoUrl?: string }>()
  // Track which unique snapshot keys have been resolved per componentId (for multi-version naming)
  const commitsByComponent = new Map<string, Set<string>>()
  // Track first expanded block id per (scope + snapshotKey) so duplicate instances share one segregated module
  const definitionBlockIdBySnapshot = new Map<string, { blockId: string; definitionBlock: any }>()
  let hasDirtyComponents = false

  const resolveLibrarySnapshot = (
    ref: LibraryExternalRef,
    where: string
  ): { key: string; snapshot: EmbeddedComponentSnapshot; repoUrl?: string } => {
    const liveOverride =
      ref.ref === 'local' || !!loaders.liveOverrideLibraries?.has(ref.libraryId)
    const cacheId = `${ref.libraryId}/${ref.componentId}@${liveOverride ? 'LIVE' : (ref.commit || ref.ref)}`
    const cached = resolvedCache.get(cacheId)
    if (cached) return cached

    // Snapshot-first unless live-override is enabled
    if (!liveOverride) {
      const existing = findMatchingSnapshot(ref, hydratedSnapshots)
      if (existing) {
        const entry = {
          key: existing.key,
          snapshot: existing.snapshot,
          repoUrl: repoUrlByLib.get(ref.libraryId),
        }
        resolvedCache.set(cacheId, entry)
        return entry
      }
    }

    if (!loaders.loadComponent) {
      throw new ExternalReferenceError(
        `${where}: component "${ref.libraryId}/${ref.componentId}@${ref.ref}" has no embedded snapshot and no library loader is configured`,
        {
          code: 'COMPONENT_NOT_FOUND',
          libraryId: ref.libraryId,
          componentId: ref.componentId,
          repoUrl: repoUrlByLib.get(ref.libraryId),
        }
      )
    }

    const loaded = loaders.loadComponent({
      libraryId: ref.libraryId,
      componentId: ref.componentId,
      ref: liveOverride ? 'local' : ref.ref,
      commit: liveOverride ? undefined : ref.commit,
      repoUrl: repoUrlByLib.get(ref.libraryId),
    })

    const snap = toEmbeddedSnapshot(loaded)
    const key = makeSnapshotKey(loaded.libraryId, loaded.componentId, loaded.commit)
    hydratedSnapshots[key] = snap
    const entry = { key, snapshot: snap, repoUrl: loaded.repoUrl || repoUrlByLib.get(ref.libraryId) }
    resolvedCache.set(cacheId, entry)
    return entry
  }

  // Pass 1: expand library component references recursively (with cycle detection)
  const expandLibrarySheets = (
    sheets: any[],
    chain: Array<{ key: string; label: string }>,
    instancePathPrefix: string[]
  ): any[] => {
    // First resolve port names on this sheet level if ports are already known
    return sheets.map(sheet => {
      let connections = sheet.connections || []
      const blocks = (sheet.blocks || []).map((block: any) => {
        const ref = externalRefOf(block)
        if (ref && ref.kind === 'library') {
          const where = `Component "${block.name}"`
          const cycleKey = `${ref.libraryId}/${ref.componentId}`
          const loopAt = chain.findIndex(c => c.key === cycleKey)
          if (loopAt >= 0) {
            const names = [...chain.slice(loopAt).map(c => c.label), cycleKey]
            throw new ExternalReferenceError(`${where} creates a component cycle: ${names.join(' → ')}`, {
              code: 'COMPONENT_CYCLE',
              libraryId: ref.libraryId,
              componentId: ref.componentId,
            })
          }
          if (chain.length > MAX_EXTERNAL_REFERENCE_DEPTH) {
            throw new ExternalReferenceError(
              `${where}: component nesting exceeds maximum depth (${MAX_EXTERNAL_REFERENCE_DEPTH})`,
              { code: 'COMPONENT_MAX_DEPTH', libraryId: ref.libraryId, componentId: ref.componentId }
            )
          }

          const { key: snapKey, snapshot, repoUrl } = resolveLibrarySnapshot(ref, where)
          if (snapshot.dirty) hasDirtyComponents = true

          const compSet = commitsByComponent.get(snapshot.componentId) || new Set<string>()
          compSet.add(snapshot.commit)
          commitsByComponent.set(snapshot.componentId, compSet)

          const inputNames = snapshot.inputPortSpecs.map(p => p.name)
          const outputNames = snapshot.outputPortSpecs.map(p => p.name)

          // Remap existing numeric wires if port order changed since block was saved
          if (
            (block.parameters?.inputPorts?.length || 0) > 0 ||
            (block.parameters?.outputPorts?.length || 0) > 0
          ) {
            const remapped = remapReferencePorts(connections, block, {
              inputs: inputNames,
              outputs: outputNames,
            })
            if (remapped.missing.length > 0) {
              const m = remapped.missing[0]!
              throw new ExternalReferenceError(
                `${where} (${snapshot.libraryId}/${snapshot.componentId}@${snapshot.tag || snapshot.commit.slice(0, 7)}): ` +
                  `wire uses ${m.kind} port "${m.port}", which this component does not have`,
                { code: 'MISSING_PORT', libraryId: snapshot.libraryId, componentId: snapshot.componentId }
              )
            }
            connections = remapped.connections
          }

          // Build per-instance parameter list preserving overrides over component defaults
          const syntheticDef = {
            id: '__comp_def__',
            type: snapshot.blockType || 'subsystem',
            name: snapshot.name,
            position: { x: 0, y: 0 },
            parameters: { parameters: snapshot.parameters || [] },
          }
          const instanceParams = syncReferenceParameterSchema(syntheticDef as any, block)

          const instPath = [...instancePathPrefix, block.name].join('/')
          const multiCommit = (commitsByComponent.get(snapshot.componentId)?.size || 1) > 1
          const cModule = buildCModuleName(snapshot.componentId, snapshot.commit, multiCommit)

          let prov = provenanceMap.get(snapKey)
          if (!prov) {
            prov = {
              libraryId: snapshot.libraryId,
              ...(repoUrl ? { repoUrl } : {}),
              componentId: snapshot.componentId,
              ref: snapshot.tag || ref.ref,
              commit: snapshot.commit,
              contentHash: snapshot.contentHash,
              dirty: !!snapshot.dirty,
              cModule,
              instances: [],
            }
            provenanceMap.set(snapKey, prov)
          }
          prov.instances.push(instPath)

          const componentMeta = {
            libraryId: snapshot.libraryId,
            componentId: snapshot.componentId,
            ref: snapshot.tag || ref.ref,
            commit: snapshot.commit,
            contentHash: snapshot.contentHash,
            ...(repoUrl ? { repoUrl } : {}),
            dirty: !!snapshot.dirty,
          }

          // Deduplicate top-level instances of identical snapshot into a shared segregated module
          const isTopScope = chain.length === 1
          const existingDef = isTopScope ? definitionBlockIdBySnapshot.get(snapKey) : undefined
          if (existingDef) {
            return {
              ...block,
              type: snapshot.blockType || block.type,
              parameters: {
                ...block.parameters,
                isReference: true,
                referencedSubsystemId: existingDef.blockId,
                codeGenStrategy: 'segregated_atomic',
                isEncapsulated: true,
                moduleTypeName: cModule,
                inputPorts: inputNames,
                outputPorts: outputNames,
                inputPortSpecs: snapshot.inputPortSpecs,
                outputPortSpecs: snapshot.outputPortSpecs,
                showEnableInput: !!snapshot.showEnableInput,
                parameters: instanceParams,
                dataStores: snapshot.dataStores || [],
                sheets: [],
                componentMeta,
                ...(snapshot.iterationLimit !== undefined ? { iterationLimit: snapshot.iterationLimit } : {}),
                ...(snapshot.indexBase !== undefined ? { indexBase: snapshot.indexBase } : {}),
                ...(snapshot.resetStates !== undefined ? { resetStates: snapshot.resetStates } : {}),
                ...(snapshot.accumulateOutputs !== undefined ? { accumulateOutputs: snapshot.accumulateOutputs } : {}),
              },
            }
          }

          // First occurrence: expand inner sheets (supporting transitive component refs)
          const clonedSheets = JSON.parse(JSON.stringify(snapshot.sheets || []))
          const expandedInner = expandLibrarySheets(
            clonedSheets,
            [...chain, { key: cycleKey, label: `${snapshot.libraryId}/${snapshot.componentId}` }],
            [...instancePathPrefix, block.name]
          )

          const expandedBlock = {
            ...block,
            type: snapshot.blockType || block.type,
            parameters: {
              ...block.parameters,
              isReference: false,
              referencedSubsystemId: undefined,
              codeGenStrategy: 'segregated_atomic',
              isEncapsulated: true,
              moduleTypeName: cModule,
              inputPorts: inputNames,
              outputPorts: outputNames,
              inputPortSpecs: snapshot.inputPortSpecs,
              outputPortSpecs: snapshot.outputPortSpecs,
              showEnableInput: !!snapshot.showEnableInput,
              parameters: instanceParams,
              dataStores: snapshot.dataStores || [],
              sheets: expandedInner,
              componentMeta,
              ...(snapshot.iterationLimit !== undefined ? { iterationLimit: snapshot.iterationLimit } : {}),
              ...(snapshot.indexBase !== undefined ? { indexBase: snapshot.indexBase } : {}),
              ...(snapshot.resetStates !== undefined ? { resetStates: snapshot.resetStates } : {}),
              ...(snapshot.accumulateOutputs !== undefined ? { accumulateOutputs: snapshot.accumulateOutputs } : {}),
            },
          }

          if (isTopScope) {
            definitionBlockIdBySnapshot.set(snapKey, {
              blockId: block.id,
              definitionBlock: expandedBlock,
            })
          }
          return expandedBlock
        }

        if (Array.isArray(block.parameters?.sheets) && block.parameters.sheets.length > 0) {
          return {
            ...block,
            parameters: {
              ...block.parameters,
              sheets: expandLibrarySheets(block.parameters.sheets, chain, [...instancePathPrefix, block.name]),
            },
          }
        }
        return block
      })

      return { ...sheet, blocks, connections }
    })
  }

  let sheets = expandLibrarySheets(data.sheets || [], [{ key: '<root>', label: rootName }], [])
  // Resolve port-name wires now that all component port lists are populated
  const portRes = resolveSheetPortNames(sheets)
  if (portRes.errors.length > 0) {
    throw new ExternalReferenceError(portRes.errors[0]!.message, { code: 'PORT_RESOLUTION_ERROR' })
  }
  sheets = portRes.sheets

  let resultData = { ...data, sheets, componentSnapshots: hydratedSnapshots } as T
  let modelDependencies: ExternalExpandResult<T>['modelDependencies'] = []

  // Pass 2: expand any legacy or unified local model references
  if (loaders.loadModel) {
    const modelRes = expandModelReferences(resultData as any, loaders.loadModel, { rootName })
    resultData = modelRes.data as T
    modelDependencies = modelRes.dependencies
  }

  return {
    data: resultData,
    modelDependencies,
    componentProvenance: [...provenanceMap.values()],
    hydratedSnapshots,
    hasDirtyComponents,
  }
}

/**
 * Hydrate bare `externalRef` blocks in a model document so the saved JSON is
 * self-contained (populates `componentSnapshots`, block `commit`/`contentHash`/
 * `snapshotKey`, port lists/specs, instance parameters, and port-name indices).
 */
export function hydrateModelComponents<T extends ExternalModelDataLike>(
  data: T,
  loadComponent: ComponentLoader,
  opts: { refreshSnapshots?: boolean; liveOverrideLibraries?: Set<string> } = {}
): { data: T; hydratedCount: number } {
  const snapshots: Record<string, EmbeddedComponentSnapshot> = {
    ...(data.componentSnapshots || {}),
  }
  const repoUrlByLib = new Map<string, string>()
  for (const lib of data.libraries || []) {
    if (lib.id && lib.repoUrl) repoUrlByLib.set(lib.id, lib.repoUrl)
  }

  let hydratedCount = 0

  const hydrateSnapshotTransitive = (
    req: ComponentLoadRequest,
    chain: Set<string>
  ): { key: string; snapshot: EmbeddedComponentSnapshot; resolved: ResolvedComponent } => {
    const idKey = `${req.libraryId}/${req.componentId}`
    if (chain.has(idKey)) {
      throw new ExternalReferenceError(`Component cycle detected involving ${idKey}`, {
        code: 'COMPONENT_CYCLE',
        libraryId: req.libraryId,
        componentId: req.componentId,
      })
    }
    const resolved = loadComponent(req)
    const nextChain = new Set(chain)
    nextChain.add(idKey)

    const depList: NonNullable<EmbeddedComponentSnapshot['dependencies']> = []
    const innerRefs = collectExternalRefs(resolved.document.sheets || [])
    for (const innerRef of innerRefs) {
      if (innerRef.kind !== 'library') continue
      const child = hydrateSnapshotTransitive(
        {
          libraryId: innerRef.libraryId,
          componentId: innerRef.componentId,
          ref: innerRef.ref,
          commit: innerRef.commit,
        },
        nextChain
      )
      depList.push({
        snapshotKey: child.key,
        libraryId: child.snapshot.libraryId,
        componentId: child.snapshot.componentId,
        commit: child.snapshot.commit,
        ...(child.snapshot.tag ? { tag: child.snapshot.tag } : {}),
        contentHash: child.snapshot.contentHash,
      })
    }

    const snap = toEmbeddedSnapshot(resolved, depList)
    const key = makeSnapshotKey(resolved.libraryId, resolved.componentId, resolved.commit)
    snapshots[key] = snap
    return { key, snapshot: snap, resolved }
  }

  const walk = (sheets: any[]): any[] =>
    sheets.map(sheet => ({
      ...sheet,
      blocks: (sheet.blocks || []).map((block: any) => {
        const ref = externalRefOf(block)
        if (ref && ref.kind === 'library') {
          const live = ref.ref === 'local' || !!opts.liveOverrideLibraries?.has(ref.libraryId)
          const existing = !opts.refreshSnapshots && !live ? findMatchingSnapshot(ref, snapshots) : null
          let key: string
          let snap: EmbeddedComponentSnapshot
          if (existing) {
            key = existing.key
            snap = existing.snapshot
          } else {
            const h = hydrateSnapshotTransitive(
              {
                libraryId: ref.libraryId,
                componentId: ref.componentId,
                ref: live ? 'local' : ref.ref,
                commit: live ? undefined : ref.commit,
                repoUrl: repoUrlByLib.get(ref.libraryId),
              },
              new Set()
            )
            key = h.key
            snap = h.snapshot
          }
          hydratedCount++
          const syntheticDef = {
            id: '__comp_def__',
            type: snap.blockType || 'subsystem',
            name: snap.name,
            position: { x: 0, y: 0 },
            parameters: { parameters: snap.parameters || [] },
          }
          return {
            ...block,
            type: snap.blockType || block.type,
            parameters: {
              ...block.parameters,
              externalRef: {
                kind: 'library',
                libraryId: snap.libraryId,
                componentId: snap.componentId,
                ref: snap.tag || ref.ref,
                commit: snap.commit,
                contentHash: snap.contentHash,
                snapshotKey: key,
                ...(snap.dirty ? { dirty: true } : {}),
              },
              codeGenStrategy: 'segregated_atomic',
              inputPorts: snap.inputPortSpecs.map(p => p.name),
              outputPorts: snap.outputPortSpecs.map(p => p.name),
              inputPortSpecs: snap.inputPortSpecs,
              outputPortSpecs: snap.outputPortSpecs,
              showEnableInput: !!snap.showEnableInput,
              parameters: syncReferenceParameterSchema(syntheticDef as any, block),
              sheets: [],
            },
          }
        }
        if (Array.isArray(block.parameters?.sheets) && block.parameters.sheets.length > 0) {
          return {
            ...block,
            parameters: { ...block.parameters, sheets: walk(block.parameters.sheets) },
          }
        }
        return block
      }),
    }))

  const updatedSheets = resolveSheetPortNames(walk(data.sheets || [])).sheets
  return {
    data: {
      ...data,
      version: data.version === '2.3' ? '2.3' : hydratedCount > 0 ? '2.3' : data.version,
      sheets: updatedSheets,
      componentSnapshots: snapshots,
    } as T,
    hydratedCount,
  }
}

/** Pure port-list diff between two versions of a component. */
export function diffPortSpecs(
  before: SubsystemPortSpec[],
  after: SubsystemPortSpec[]
): ComponentPortDiff {
  const beforeMap = new Map(before.map(p => [p.name, p]))
  const afterMap = new Map(after.map(p => [p.name, p]))
  const added = after.filter(p => !beforeMap.has(p.name))
  const removed = before.filter(p => !afterMap.has(p.name))
  const changed: ComponentPortDiff['changed'] = []
  for (const afterSpec of after) {
    const prev = beforeMap.get(afterSpec.name)
    if (!prev) continue
    if (
      prev.dataType !== afterSpec.dataType ||
      (prev.unit || '') !== (afterSpec.unit || '') ||
      (prev.defaultValue || '') !== (afterSpec.defaultValue || '')
    ) {
      changed.push({ name: afterSpec.name, before: prev, after: afterSpec })
    }
  }
  return { added, removed, changed }
}

/** Pure parameter-schema diff between two versions of a component. */
export function diffParameterSchemas(
  before: ModelParameter[],
  after: ModelParameter[]
): ComponentParamDiff {
  const beforeMap = new Map(before.map(p => [p.name, p]))
  const afterMap = new Map(after.map(p => [p.name, p]))
  const added = after.filter(p => !beforeMap.has(p.name))
  const removed = before.filter(p => !afterMap.has(p.name))
  const changed: ComponentParamDiff['changed'] = []
  for (const a of after) {
    const b = beforeMap.get(a.name)
    if (!b) continue
    const bt = String(b.dataType || b.signalType || 'double')
    const at = String(a.dataType || a.signalType || 'double')
    const bv = b.defaultValue ?? JSON.stringify(b.value ?? '')
    const av = a.defaultValue ?? JSON.stringify(a.value ?? '')
    if (bt !== at || bv !== av) {
      changed.push({ name: a.name, before: b, after: a })
    }
  }
  return { added, removed, changed }
}
