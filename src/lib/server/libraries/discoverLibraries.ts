// lib/server/libraries/discoverLibraries.ts
//
// Automatic local discovery for obliq-2 component libraries.
// Checks bundled library folders directly inside process.cwd() (such as
// `obliq-engineering-core`) and scans immediate sibling directories of
// process.cwd() (plus optional OBLIQ_LIBRARY_SCAN_DIRS) for folders containing
// an unambiguous `obliq-library.json` manifest and a `components/` directory.

import * as fs from 'fs'
import * as path from 'path'
import type { Storage } from '@/lib/server/storage'
import {
  BUNDLED_LIBRARY_DIRS,
  LIBRARY_MANIFEST_FORMAT,
  type LibraryManifest
} from '@/lib/libraries/types'
import { GitLibraryService } from './GitLibraryService'

const META_AUTO_DISCOVERED = 'auto_discovered_libraries'
const META_DISMISSED_AUTO = 'dismissed_auto_libraries'

const SAFE_ID_RE = /^[A-Za-z0-9._-]+$/

export interface DiscoveredLibrary {
  dirPath: string
  manifest: LibraryManifest
}

export interface SyncDiscoveryResult {
  discovered: DiscoveredLibrary[]
  added: string[]
  pruned: string[]
  autoDiscoveredIds: string[]
}

/** Auto-discovery is enabled by default unless OBLIQ_AUTO_DISCOVER_LIBRARIES=0|false. */
export function isAutoDiscoverEnabled(): boolean {
  const raw = process.env.OBLIQ_AUTO_DISCOVER_LIBRARIES
  if (raw === undefined || raw === '') return true
  const v = raw.trim().toLowerCase()
  return v !== '0' && v !== 'false' && v !== 'no' && v !== 'off'
}

/** Default parent directories whose immediate subdirectories are scanned. */
export function getDefaultScanRoots(cwd: string = process.cwd()): string[] {
  const roots: string[] = []
  const resolvedCwd = path.resolve(cwd)
  const parent = path.dirname(resolvedCwd)
  if (parent && parent !== resolvedCwd) {
    roots.push(parent)
  }
  const extra = process.env.OBLIQ_LIBRARY_SCAN_DIRS || ''
  for (const entry of extra.split(path.delimiter)) {
    const trimmed = entry.trim()
    if (!trimmed) continue
    const abs = path.resolve(trimmed)
    if (!roots.includes(abs)) roots.push(abs)
  }
  return roots
}

/**
 * Unambiguously check whether `dirPath` is an obliq-2 component library folder:
 *  1. `<dirPath>/obliq-library.json` exists and is a regular file.
 *  2. `<dirPath>/components/` exists and is a directory.
 *  3. Manifest has either `format === 'obliq-component-library'` or a valid
 *     legacy v1.0 shape (`schemaVersion === '1.0'`, safe `id`, non-empty `name`,
 *     and `Array.isArray(components)`). If `format` is present with any other
 *     value, the directory is rejected.
 */
export function inspectComponentLibraryDir(dirPath: string): LibraryManifest | null {
  try {
    const manifestPath = path.join(dirPath, 'obliq-library.json')
    const componentsDir = path.join(dirPath, 'components')
    if (!fs.existsSync(manifestPath) || !fs.statSync(manifestPath).isFile()) return null
    if (!fs.existsSync(componentsDir) || !fs.statSync(componentsDir).isDirectory()) return null

    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Partial<LibraryManifest>
    if (!parsed || typeof parsed !== 'object') return null

    if (parsed.format !== undefined && parsed.format !== LIBRARY_MANIFEST_FORMAT) {
      return null
    }
    if (
      parsed.format !== LIBRARY_MANIFEST_FORMAT &&
      parsed.schemaVersion !== '1.0'
    ) {
      return null
    }
    if (typeof parsed.id !== 'string' || !SAFE_ID_RE.test(parsed.id) || parsed.id === '.' || parsed.id === '..') {
      return null
    }
    if (typeof parsed.name !== 'string' || !parsed.name.trim()) return null
    if (!Array.isArray(parsed.components)) return null

    return parsed as LibraryManifest
  } catch {
    return null
  }
}

/**
 * Discover bundled component library directories located directly inside `cwd`
 * (for example, `<cwd>/obliq-engineering-core`).
 */
export function getBundledLibraryDirs(cwd: string = process.cwd()): DiscoveredLibrary[] {
  const resolvedCwd = path.resolve(cwd)
  const found: DiscoveredLibrary[] = []
  const seenIds = new Set<string>()

  for (const dirName of BUNDLED_LIBRARY_DIRS) {
    const candidate = path.join(resolvedCwd, dirName)
    let isDir = false
    try {
      isDir = fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()
    } catch {
      isDir = false
    }
    if (!isDir) continue

    const manifest = inspectComponentLibraryDir(candidate)
    if (!manifest || seenIds.has(manifest.id)) continue
    seenIds.add(manifest.id)
    found.push({ dirPath: path.resolve(candidate), manifest })
  }

  return found
}

/**
 * Discover bundled library folders inside `cwd` (such as `obliq-engineering-core`)
 * and scan immediate child directories of `scanRoots` (default: sibling folders of cwd)
 * for component library repositories. Never descends more than 1 level and skips
 * hidden directories, `node_modules`, and `cwd` itself.
 */
export function scanPeerLibraryDirs(opts: {
  cwd?: string
  scanRoots?: string[]
  includeBundled?: boolean
} = {}): DiscoveredLibrary[] {
  const resolvedCwd = path.resolve(opts.cwd || process.cwd())
  const includeBundled = opts.includeBundled ?? (opts.scanRoots === undefined)
  const roots = opts.scanRoots ?? getDefaultScanRoots(resolvedCwd)
  const found: DiscoveredLibrary[] = []
  const seenIds = new Set<string>()

  if (includeBundled) {
    for (const bundled of getBundledLibraryDirs(resolvedCwd)) {
      if (seenIds.has(bundled.manifest.id)) continue
      seenIds.add(bundled.manifest.id)
      found.push(bundled)
    }
  }

  for (const root of roots) {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const candidate = path.join(root, entry.name)
      if (path.resolve(candidate) === resolvedCwd) continue

      let isDir = entry.isDirectory()
      if (!isDir && entry.isSymbolicLink()) {
        try {
          isDir = fs.statSync(candidate).isDirectory()
        } catch {
          isDir = false
        }
      }
      if (!isDir) continue

      const manifest = inspectComponentLibraryDir(candidate)
      if (!manifest) continue
      if (seenIds.has(manifest.id)) continue
      seenIds.add(manifest.id)
      found.push({ dirPath: path.resolve(candidate), manifest })
    }
  }

  return found
}

// ---------------------------------------------------------------------------
// SQLite `meta` tracking for auto-discovered & user-dismissed libraries
// ---------------------------------------------------------------------------

function readMetaJson<T>(storage: Storage, key: string, fallback: T): T {
  try {
    const row = storage.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined
    if (!row?.value) return fallback
    return JSON.parse(row.value) as T
  } catch {
    return fallback
  }
}

function writeMetaJson(storage: Storage, key: string, value: unknown): void {
  storage.db
    .prepare(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    )
    .run(key, JSON.stringify(value))
}

export function getAutoDiscoveredMap(storage: Storage): Record<string, string> {
  return readMetaJson<Record<string, string>>(storage, META_AUTO_DISCOVERED, {})
}

export function getDismissedAutoLibraries(storage: Storage): Set<string> {
  return new Set(readMetaJson<string[]>(storage, META_DISMISSED_AUTO, []))
}

export function dismissAutoLibrary(storage: Storage, libraryId: string): void {
  const autoMap = getAutoDiscoveredMap(storage)
  const wasAuto = Object.prototype.hasOwnProperty.call(autoMap, libraryId)
  if (wasAuto) {
    delete autoMap[libraryId]
    writeMetaJson(storage, META_AUTO_DISCOVERED, autoMap)
    const dismissed = getDismissedAutoLibraries(storage)
    dismissed.add(libraryId)
    writeMetaJson(storage, META_DISMISSED_AUTO, [...dismissed])
  }
}

export function undismissAutoLibrary(storage: Storage, libraryId: string): void {
  const dismissed = getDismissedAutoLibraries(storage)
  if (dismissed.delete(libraryId)) {
    writeMetaJson(storage, META_DISMISSED_AUTO, [...dismissed])
  }
}

/**
 * Synchronize SQLite `component_libraries` with peer component library directories.
 *  - Auto-links newly discovered peer libraries (visible=true, live_override=false)
 *    without overriding any explicitly registered library with the same id.
 *  - Respects user dismissals (unlinked/removed auto-discovered libraries stay out
 *    unless `includeDismissed: true` is requested).
 *  - Prunes previously auto-discovered entries whose directory vanished from disk.
 */
export function syncDiscoveredLibraries(
  storage: Storage,
  opts: {
    cwd?: string
    scanRoots?: string[]
    force?: boolean
    includeDismissed?: boolean
  } = {}
): SyncDiscoveryResult {
  const autoMap = getAutoDiscoveredMap(storage)
  if (!opts.force && !isAutoDiscoverEnabled()) {
    return {
      discovered: [],
      added: [],
      pruned: [],
      autoDiscoveredIds: Object.keys(autoMap),
    }
  }

  const dismissed = opts.includeDismissed ? new Set<string>() : getDismissedAutoLibraries(storage)
  if (opts.includeDismissed) {
    writeMetaJson(storage, META_DISMISSED_AUTO, [])
  }

  const discovered = scanPeerLibraryDirs({
    cwd: opts.cwd,
    scanRoots: opts.scanRoots,
  })
  const svc = new GitLibraryService(storage)
  const added: string[] = []
  const pruned: string[] = []
  let autoMapChanged = false

  // 1. Prune stale auto-discovered entries whose folder was removed or is no longer a valid library
  for (const [id, recordedPath] of Object.entries(autoMap)) {
    const rec = storage.libraries.get(id)
    if (!rec) {
      delete autoMap[id]
      autoMapChanged = true
      continue
    }
    // Only prune if it still points to the auto-discovered local path
    if (rec.source_kind === 'local' && path.resolve(rec.local_path) === path.resolve(recordedPath)) {
      if (!inspectComponentLibraryDir(rec.local_path)) {
        storage.libraries.delete(id)
        delete autoMap[id]
        pruned.push(id)
        autoMapChanged = true
      }
    }
  }

  // 2. Link newly discovered bundled/peer libraries without overriding active registrations
  for (const item of discovered) {
    const id = item.manifest.id
    if (dismissed.has(id)) continue
    const existing = storage.libraries.get(id)
    if (existing) {
      // Preserve any explicit or working registration. If a previously linked local
      // path no longer exists on disk (e.g. a library moved into CWD), re-link it.
      if (
        existing.source_kind === 'local' &&
        path.resolve(existing.local_path) !== path.resolve(item.dirPath) &&
        !fs.existsSync(existing.local_path)
      ) {
        try {
          svc.linkLocalLibrary(item.dirPath, {
            visible: existing.visible === 1,
            liveOverride: existing.live_override === 1,
          })
          autoMap[id] = item.dirPath
          added.push(id)
          autoMapChanged = true
        } catch {
          // Skip unreadable folder without breaking startup/listing
        }
      }
      continue
    }

    try {
      svc.linkLocalLibrary(item.dirPath, { visible: true, liveOverride: false })
      autoMap[id] = item.dirPath
      added.push(id)
      autoMapChanged = true
    } catch {
      // Skip unreadable or invalid library folder without breaking startup/listing
    }
  }

  if (autoMapChanged) {
    writeMetaJson(storage, META_AUTO_DISCOVERED, autoMap)
  }

  return {
    discovered,
    added,
    pruned,
    autoDiscoveredIds: Object.keys(autoMap),
  }
}
