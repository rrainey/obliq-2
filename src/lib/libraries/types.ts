// lib/libraries/types.ts
//
// Pure types and helpers for obliq-2 Component Subsystem Libraries.
// Shared across browser UI, API routes, CLI scripts, and codegen.

import type {
  DataStore,
  EmbeddedComponentSnapshot,
  ModelParameter,
  Sheet,
  SubsystemPortSpec
} from '@/lib/modelSchema'
import type { SubsystemFunction } from '@/lib/layout/subsystemRole'

export interface LibraryDependencySpec {
  id: string
  repoUrl?: string
  defaultRef?: string
}

export interface LibraryComponentIndexEntry {
  id: string
  path: string
  category?: string
  tags?: string[]
}

/** Unambiguous format marker written to obliq-library.json for auto-discovery. */
export const LIBRARY_MANIFEST_FORMAT = 'obliq-component-library'

/** Bundled component library subdirectories recognized inside the running app's CWD. */
export const BUNDLED_LIBRARY_DIRS = ['obliq-engineering-core'] as const

export interface LibraryManifest {
  format?: string
  schemaVersion: string
  id: string
  name: string
  description?: string
  version: string
  minObliqVersion?: string
  license?: string
  repository?: string
  dependencies?: LibraryDependencySpec[]
  categories?: string[]
  components: LibraryComponentIndexEntry[]
}

export interface ComponentTestEntry {
  id: string
  name: string
  path: string
}

export interface ComponentDeprecation {
  message: string
  replacedBy?: string
}

export interface ComponentDocument {
  schemaVersion: string
  id: string
  name: string
  version: string
  category?: string
  icon?: string
  description?: string
  minObliqVersion?: string
  deprecated?: ComponentDeprecation | null
  blockType?: 'subsystem' | 'for_iterator_subsystem'
  subsystemFunction?: SubsystemFunction
  showEnableInput?: boolean
  inputPortSpecs: SubsystemPortSpec[]
  outputPortSpecs: SubsystemPortSpec[]
  parameters?: ModelParameter[]
  dataStores?: DataStore[]
  iterationLimit?: number
  indexBase?: 0 | 1
  resetStates?: 'held' | 'reset'
  accumulateOutputs?: boolean
  sheets: Sheet[]
  tests?: ComponentTestEntry[]
}

export interface LibraryRecord {
  id: string
  name: string
  description: string | null
  source_kind: 'git' | 'local'
  repo_url: string | null
  local_path: string
  visible: number
  live_override: number
  default_ref: string | null
  head_commit: string | null
  last_fetched_at: string | null
  created_at: string
  updated_at: string
}

export interface LibraryCatalogSource {
  id: string
  name: string
  url: string
  enabled: number
  last_synced_at: string | null
  created_at: string
}

export interface LibraryCatalogEntry {
  id: string
  name: string
  description?: string
  repoUrl: string
  categories?: string[]
  minObliqVersion?: string
  catalogSource?: string
}

export interface LibraryGitStatus {
  isGitRepo: boolean
  branch: string | null
  headCommit: string | null
  dirty: boolean
  dirtyFiles: string[]
  tags: string[]
}

export interface ComponentSummary {
  libraryId: string
  libraryName: string
  id: string
  name: string
  version: string
  category: string
  icon: string
  description: string
  tags: string[]
  blockType: 'subsystem' | 'for_iterator_subsystem'
  inputPortSpecs: SubsystemPortSpec[]
  outputPortSpecs: SubsystemPortSpec[]
  parameters: ModelParameter[]
  testsCount: number
  deprecated?: ComponentDeprecation | null
  minObliqVersion?: string
  ref: string
  commit?: string
  dirty?: boolean
}

export interface ComponentCommitEntry {
  commit: string
  shortCommit: string
  date: string
  subject: string
  tags: string[]
}

export interface ComponentPortDiff {
  added: SubsystemPortSpec[]
  removed: SubsystemPortSpec[]
  changed: Array<{
    name: string
    before: SubsystemPortSpec
    after: SubsystemPortSpec
  }>
}

export interface ComponentParamDiff {
  added: ModelParameter[]
  removed: ModelParameter[]
  changed: Array<{
    name: string
    before: ModelParameter
    after: ModelParameter
  }>
}

export interface ComponentUpgradeDiff {
  libraryId: string
  componentId: string
  fromCommit: string
  toCommit: string
  toRef?: string
  hasFunctionalChange: boolean
  commits: ComponentCommitEntry[]
  inputs: ComponentPortDiff
  outputs: ComponentPortDiff
  parameters: ComponentParamDiff
  deprecated?: ComponentDeprecation | null
  minObliqVersion?: string
}

export interface ResolvedComponent {
  libraryId: string
  componentId: string
  ref: string
  commit: string
  tag?: string
  contentHash: string
  dirty: boolean
  repoUrl?: string
  document: ComponentDocument
  readme?: string
}

export interface ComponentProvenanceRecord {
  libraryId: string
  repoUrl?: string
  componentId: string
  ref: string
  commit: string
  contentHash: string
  dirty: boolean
  cModule: string
  instances: string[]
}

/** Deterministic snapshot key for deduplicating snapshots inside ModelData.componentSnapshots. */
export function makeSnapshotKey(
  libraryId: string,
  componentId: string,
  commit: string
): string {
  const shortCommit = commit === 'local-dirty' ? 'local-dirty' : commit.slice(0, 12)
  return `${libraryId}/${componentId}@${shortCommit}`
}

/** Convert a ResolvedComponent to an EmbeddedComponentSnapshot suitable for ModelData.componentSnapshots. */
export function toEmbeddedSnapshot(
  resolved: ResolvedComponent,
  dependencies?: EmbeddedComponentSnapshot['dependencies']
): EmbeddedComponentSnapshot {
  const doc = resolved.document
  return {
    libraryId: resolved.libraryId,
    componentId: resolved.componentId,
    commit: resolved.commit,
    ...(resolved.tag ? { tag: resolved.tag } : {}),
    contentHash: resolved.contentHash,
    ...(resolved.dirty ? { dirty: true } : {}),
    syncedAt: new Date().toISOString(),
    ...(doc.minObliqVersion ? { minObliqVersion: doc.minObliqVersion } : {}),
    blockType: doc.blockType || 'subsystem',
    name: doc.name,
    ...(doc.description ? { description: doc.description } : {}),
    ...(doc.category ? { category: doc.category } : {}),
    ...(doc.icon ? { icon: doc.icon } : {}),
    ...(doc.subsystemFunction ? { subsystemFunction: doc.subsystemFunction } : {}),
    inputPortSpecs: doc.inputPortSpecs || [],
    outputPortSpecs: doc.outputPortSpecs || [],
    ...(doc.showEnableInput ? { showEnableInput: true } : {}),
    parameters: doc.parameters || [],
    dataStores: doc.dataStores || [],
    ...(doc.iterationLimit !== undefined ? { iterationLimit: doc.iterationLimit } : {}),
    ...(doc.indexBase !== undefined ? { indexBase: doc.indexBase } : {}),
    ...(doc.resetStates !== undefined ? { resetStates: doc.resetStates } : {}),
    ...(doc.accumulateOutputs !== undefined ? { accumulateOutputs: doc.accumulateOutputs } : {}),
    sheets: doc.sheets,
    ...(dependencies && dependencies.length > 0 ? { dependencies } : {}),
  }
}

/** Compute a deterministic canonical JSON string (sorted object keys) for content hashing. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  return `{${keys
    .filter(k => obj[k] !== undefined)
    .map(k => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`
}

/** Canonical functional payload of a ComponentDocument (excludes tests so test-only edits don't change contentHash). */
export function canonicalComponentPayload(doc: ComponentDocument): string {
  const { tests: _tests, ...functional } = doc
  void _tests
  return canonicalJson(functional)
}
