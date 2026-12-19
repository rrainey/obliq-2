// lib/server/libraries/GitLibraryService.ts
//
// Server-only service for Component Subsystem Libraries:
// - Safe local `git` CLI operations (clone, fetch, status, log, tags, `git show`)
// - Immutable per-commit snapshot cache under $OBLIQ_HOME/libraries/<id>/snapshots/
// - Local linked library CRUD for Component Authoring Mode
// - Per-component update detection and interface/parameter diffing
// - Catalog loading (local files or HTTPS JSON)
// - ComponentLoader implementation for expandExternalReferences() / CLI / API

import { execFileSync } from 'child_process'
import * as crypto from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import type { Storage } from '@/lib/server/storage'
import { writeFileAtomic } from '@/lib/server/storage/fileIO'
import {
  BUNDLED_LIBRARY_DIRS,
  canonicalComponentPayload,
  LIBRARY_MANIFEST_FORMAT,
  type ComponentCommitEntry,
  type ComponentDocument,
  type ComponentSummary,
  type ComponentUpgradeDiff,
  type LibraryCatalogEntry,
  type LibraryGitStatus,
  type LibraryManifest,
  type LibraryRecord,
  type ResolvedComponent
} from '@/lib/libraries/types'
import {
  diffParameterSchemas,
  diffPortSpecs,
  ExternalReferenceError,
  type ComponentLoader
} from '@/lib/externalReferences'

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const SAFE_REF_RE = /^[A-Za-z0-9._/@^~-]+$/
const ALLOWED_REPO_URL_RE = /^(https?:\/\/|ssh:\/\/|git@|file:\/\/)/i
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/i

export class LibraryServiceError extends Error {
  readonly code: string
  readonly status: number

  constructor(message: string, code = 'LIBRARY_ERROR', status = 400) {
    super(message)
    this.name = 'LibraryServiceError'
    this.code = code
    this.status = status
  }
}

export function assertSafeId(value: string, label: string): string {
  if (!SAFE_ID_RE.test(value) || value === '.' || value === '..') {
    throw new LibraryServiceError(`Invalid ${label}: "${value}"`, 'INVALID_ID', 400)
  }
  return value
}

export function assertSafeGitRef(ref: string): string {
  if (!ref || ref.startsWith('-') || !SAFE_REF_RE.test(ref) || ref.includes('..')) {
    throw new LibraryServiceError(`Invalid Git ref: "${ref}"`, 'INVALID_REF', 400)
  }
  return ref
}

export function assertSafeRepoUrl(url: string): string {
  const trimmed = url.trim()
  if (!trimmed || trimmed.startsWith('-')) {
    throw new LibraryServiceError(`Invalid repository URL: "${url}"`, 'INVALID_REPO_URL', 400)
  }
  if (ALLOWED_REPO_URL_RE.test(trimmed)) return trimmed
  // Also allow an existing local directory path for git clone (used in local dev & tests)
  if (path.isAbsolute(trimmed) && fs.existsSync(trimmed)) return trimmed
  throw new LibraryServiceError(
    `Unsupported repository URL scheme: "${url}". Use https://, ssh://, git@, or an absolute local path.`,
    'INVALID_REPO_URL',
    400
  )
}

function runGit(args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): string {
  try {
    return execFileSync('git', args, {
      cwd: opts.cwd,
      timeout: opts.timeoutMs ?? 15_000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }).trim()
  } catch (err: any) {
    const stderr = (err?.stderr ? String(err.stderr) : '').trim()
    throw new LibraryServiceError(
      stderr || err?.message || `git ${args[0]} failed`,
      'GIT_ERROR',
      500
    )
  }
}

export function computeComponentHash(doc: ComponentDocument): string {
  const canonical = canonicalComponentPayload(doc)
  return 'sha256:' + crypto.createHash('sha256').update(canonical).digest('hex')
}

function isGitRepoDir(dir: string): boolean {
  return fs.existsSync(path.join(dir, '.git'))
}

function resolveInside(rootDir: string, relPath: string): string {
  const absRoot = path.resolve(rootDir)
  const target = path.resolve(absRoot, relPath)
  if (target !== absRoot && !target.startsWith(absRoot + path.sep)) {
    throw new LibraryServiceError(`Path escapes library root: "${relPath}"`, 'PATH_TRAVERSAL', 400)
  }
  return target
}

/** Read and validate obliq-library.json from a directory on disk. */
export function readManifestFromDir(dir: string): LibraryManifest {
  const file = path.join(dir, 'obliq-library.json')
  if (!fs.existsSync(file)) {
    throw new LibraryServiceError(
      `No obliq-library.json found in "${dir}"`,
      'MANIFEST_NOT_FOUND',
      404
    )
  }
  let raw: any
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e: any) {
    throw new LibraryServiceError(
      `Invalid JSON in ${file}: ${e.message}`,
      'MANIFEST_INVALID',
      400
    )
  }
  if (raw?.format !== undefined && raw.format !== LIBRARY_MANIFEST_FORMAT) {
    throw new LibraryServiceError(
      `obliq-library.json in "${dir}" has unsupported format "${String(raw.format)}" (expected "${LIBRARY_MANIFEST_FORMAT}")`,
      'MANIFEST_INVALID',
      400
    )
  }
  if (!raw || typeof raw.id !== 'string' || !raw.id || !Array.isArray(raw.components)) {
    throw new LibraryServiceError(
      `obliq-library.json in "${dir}" must declare "id" and "components[]"`,
      'MANIFEST_INVALID',
      400
    )
  }
  assertSafeId(raw.id, 'library id')
  return raw as LibraryManifest
}

/** Read Git status (read-only) for any library directory. */
export function getLibraryGitStatus(dir: string): LibraryGitStatus {
  if (!isGitRepoDir(dir)) {
    return { isGitRepo: false, branch: null, headCommit: null, dirty: false, dirtyFiles: [], tags: [] }
  }
  let branch: string | null = null
  let headCommit: string | null = null
  let dirtyFiles: string[] = []
  let tags: string[] = []
  try {
    const b = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir })
    branch = b === 'HEAD' ? null : b
  } catch {
    branch = null
  }
  try {
    headCommit = runGit(['rev-parse', 'HEAD'], { cwd: dir })
  } catch {
    headCommit = null
  }
  try {
    const status = runGit(['status', '--porcelain'], { cwd: dir })
    dirtyFiles = status
      ? status
          .split('\n')
          .map(l => l.trim())
          .filter(Boolean)
      : []
  } catch {
    dirtyFiles = []
  }
  try {
    const t = runGit(['tag', '--sort=-creatordate'], { cwd: dir })
    tags = t ? t.split('\n').map(s => s.trim()).filter(Boolean) : []
  } catch {
    tags = []
  }
  return {
    isGitRepo: true,
    branch,
    headCommit,
    dirty: dirtyFiles.length > 0,
    dirtyFiles,
    tags,
  }
}

export class GitLibraryService {
  constructor(private storage: Storage) {}

  /** Clone a Git library repo into $OBLIQ_HOME/libraries/<id>/repo and register it. */
  cloneLibrary(repoUrl: string, opts: { visible?: boolean } = {}): LibraryRecord {
    const safeUrl = assertSafeRepoUrl(repoUrl)
    fs.mkdirSync(this.storage.paths.librariesDir, { recursive: true })
    const tmpDir = fs.mkdtempSync(path.join(this.storage.paths.librariesDir, '.clone-'))
    try {
      runGit(['clone', '--quiet', safeUrl, tmpDir], { timeoutMs: 60_000 })
      const manifest = readManifestFromDir(tmpDir)
      const destRepo = this.storage.paths.libraryRepoDir(manifest.id)
      fs.mkdirSync(path.dirname(destRepo), { recursive: true })
      if (fs.existsSync(destRepo)) {
        fs.rmSync(destRepo, { recursive: true, force: true })
      }
      fs.renameSync(tmpDir, destRepo)
      const git = getLibraryGitStatus(destRepo)
      const now = new Date().toISOString()
      return this.storage.libraries.upsert({
        id: manifest.id,
        name: manifest.name || manifest.id,
        description: manifest.description ?? null,
        source_kind: 'git',
        repo_url: safeUrl,
        local_path: destRepo,
        visible: opts.visible ?? true,
        live_override: false,
        default_ref: git.branch || 'HEAD',
        head_commit: git.headCommit,
        last_fetched_at: now,
      })
    } catch (err) {
      if (fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
      throw err
    }
  }

  /** Link an existing local library directory in place (for authoring or offline work). */
  linkLocalLibrary(dirPath: string, opts: { visible?: boolean; liveOverride?: boolean } = {}): LibraryRecord {
    const absDir = path.resolve(dirPath)
    if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
      throw new LibraryServiceError(`Library directory not found: "${absDir}"`, 'DIR_NOT_FOUND', 404)
    }
    const manifest = readManifestFromDir(absDir)
    const git = getLibraryGitStatus(absDir)
    return this.storage.libraries.upsert({
      id: manifest.id,
      name: manifest.name || manifest.id,
      description: manifest.description ?? null,
      source_kind: 'local',
      repo_url: manifest.repository ?? null,
      local_path: absDir,
      visible: opts.visible ?? true,
      live_override: opts.liveOverride ?? false,
      default_ref: git.branch || 'local',
      head_commit: git.headCommit,
    })
  }

  /** Initialize a brand-new local component library folder and link it. */
  initLocalLibrary(input: {
    dirPath: string
    id: string
    name: string
    description?: string
    license?: string
    repository?: string
    gitInit?: boolean
  }): LibraryRecord {
    const id = assertSafeId(input.id, 'library id')
    const absDir = path.resolve(input.dirPath)
    fs.mkdirSync(path.join(absDir, 'components'), { recursive: true })

    const manifest: LibraryManifest = {
      format: LIBRARY_MANIFEST_FORMAT,
      schemaVersion: '1.0',
      id,
      name: input.name.trim() || id,
      description: input.description?.trim() || '',
      version: '0.1.0',
      minObliqVersion: '3.10.0',
      license: input.license || 'MIT',
      ...(input.repository ? { repository: input.repository } : {}),
      categories: ['Kinematics', 'Dynamics', 'Propulsion', 'Sensors', 'Timing', 'Control'],
      components: [],
    }
    writeFileAtomic(path.join(absDir, 'obliq-library.json'), JSON.stringify(manifest, null, 2) + '\n')
    const readmePath = path.join(absDir, 'README.md')
    if (!fs.existsSync(readmePath)) {
      writeFileAtomic(
        readmePath,
        `# ${manifest.name}\n\n${manifest.description || 'Modular obliq-2 component library.'}\n`
      )
    }
    if (input.gitInit && !isGitRepoDir(absDir)) {
      runGit(['init', '--quiet'], { cwd: absDir })
    }
    return this.linkLocalLibrary(absDir, { visible: true, liveOverride: false })
  }

  /** Fetch upstream updates and tags for a Git-backed library. */
  fetchLibrary(libraryId: string): { record: LibraryRecord; gitStatus: LibraryGitStatus } {
    const rec = this.storage.libraries.get(libraryId)
    if (!rec) {
      throw new LibraryServiceError(`Library "${libraryId}" is not registered`, 'LIBRARY_NOT_FOUND', 404)
    }
    if (!isGitRepoDir(rec.local_path)) {
      throw new LibraryServiceError(`Library "${libraryId}" is not a Git repository`, 'NOT_A_GIT_REPO', 400)
    }
    runGit(['fetch', '--tags', '--prune', '--quiet'], { cwd: rec.local_path, timeoutMs: 60_000 })
    // For cloned (non-local) repos, fast-forward HEAD if tracking a remote branch
    if (rec.source_kind === 'git') {
      try {
        runGit(['merge', '--ff-only', '@{u}'], { cwd: rec.local_path, timeoutMs: 15_000 })
      } catch {
        // Detached HEAD or diverged remote: keep fetched objects/tags without touching working tree
      }
    }
    const gitStatus = getLibraryGitStatus(rec.local_path)
    let manifest: LibraryManifest | null = null
    try {
      manifest = readManifestFromDir(rec.local_path)
    } catch {
      manifest = null
    }
    const updated = this.storage.libraries.updateFlags(libraryId, {
      head_commit: gitStatus.headCommit,
      last_fetched_at: new Date().toISOString(),
      ...(manifest ? { name: manifest.name || rec.name, description: manifest.description ?? rec.description } : {}),
    })!
    return { record: updated, gitStatus }
  }

  /** Remove a registered library (deletes cloned dir for source_kind='git'; leaves local dirs untouched). */
  removeLibrary(libraryId: string): void {
    const rec = this.storage.libraries.get(libraryId)
    if (!rec) {
      throw new LibraryServiceError(`Library "${libraryId}" not found`, 'LIBRARY_NOT_FOUND', 404)
    }
    this.storage.libraries.delete(libraryId)
    if (rec.source_kind === 'git') {
      const libDir = this.storage.paths.libraryDir(libraryId)
      if (fs.existsSync(libDir)) {
        fs.rmSync(libDir, { recursive: true, force: true })
      }
    }
  }

  /** Read manifest at working tree ('local') or at a specific Git ref. */
  readManifest(libraryId: string, ref?: string): LibraryManifest {
    const rec = this.storage.libraries.get(libraryId)
    if (!rec) {
      throw new LibraryServiceError(`Library "${libraryId}" not found`, 'LIBRARY_NOT_FOUND', 404)
    }
    if (!ref || ref === 'local' || !isGitRepoDir(rec.local_path)) {
      return readManifestFromDir(rec.local_path)
    }
    const safeRef = assertSafeGitRef(ref)
    const raw = runGit(['show', `${safeRef}:obliq-library.json`], { cwd: rec.local_path })
    return JSON.parse(raw) as LibraryManifest
  }

  /** Resolve a component from a registered library at a Git ref/commit or working tree ('local'). */
  resolveComponent(
    libraryId: string,
    componentId: string,
    ref?: string
  ): ResolvedComponent {
    assertSafeId(libraryId, 'library id')
    assertSafeId(componentId, 'component id')
    const rec = this.storage.libraries.get(libraryId)
    if (!rec) {
      throw new LibraryServiceError(`Library "${libraryId}" is not registered`, 'LIBRARY_NOT_FOUND', 404)
    }

    const useLocalTree =
      ref === 'local' ||
      (!ref && (rec.source_kind === 'local' || rec.live_override === 1)) ||
      !isGitRepoDir(rec.local_path)

    if (useLocalTree) {
      return this.readComponentFromWorkingTree(rec, componentId)
    }

    const requestedRef = assertSafeGitRef(ref || 'HEAD')
    const resolvedCommit = runGit(['rev-parse', `${requestedRef}^{commit}`], { cwd: rec.local_path })
    if (!COMMIT_SHA_RE.test(resolvedCommit)) {
      throw new LibraryServiceError(
        `Could not resolve Git ref "${requestedRef}" in library "${libraryId}"`,
        'REF_NOT_FOUND',
        404
      )
    }

    const tag = requestedRef !== resolvedCommit && requestedRef !== 'HEAD' ? requestedRef : undefined

    // Check immutable disk cache first
    const cacheFile = this.storage.paths.librarySnapshotFile(libraryId, resolvedCommit, componentId)
    if (fs.existsSync(cacheFile)) {
      const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as {
        document: ComponentDocument
        readme?: string
      }
      return {
        libraryId,
        componentId,
        ref: tag || resolvedCommit,
        commit: resolvedCommit,
        ...(tag ? { tag } : {}),
        contentHash: computeComponentHash(cached.document),
        dirty: false,
        repoUrl: rec.repo_url ?? undefined,
        document: cached.document,
        readme: cached.readme,
      }
    }

    // Read manifest + component blob via `git show` (never touches working tree)
    const manifest = this.readManifest(libraryId, resolvedCommit)
    const entry = manifest.components.find(c => c.id === componentId)
    const relCompPath = entry?.path || `components/${componentId}/component.json`
    const normalizedGitPath = relCompPath.replace(/\\/g, '/')
    const compRaw = runGit(['show', `${resolvedCommit}:${normalizedGitPath}`], { cwd: rec.local_path })
    const document = JSON.parse(compRaw) as ComponentDocument

    let readme: string | undefined
    const readmeGitPath = path.posix.join(path.posix.dirname(normalizedGitPath), 'README.md')
    try {
      readme = runGit(['show', `${resolvedCommit}:${readmeGitPath}`], { cwd: rec.local_path })
    } catch {
      readme = undefined
    }

    // Store in immutable commit cache
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true })
    writeFileAtomic(cacheFile, JSON.stringify({ document, readme }, null, 2))

    return {
      libraryId,
      componentId,
      ref: tag || resolvedCommit,
      commit: resolvedCommit,
      ...(tag ? { tag } : {}),
      contentHash: computeComponentHash(document),
      dirty: false,
      repoUrl: rec.repo_url ?? undefined,
      document,
      readme,
    }
  }

  private readComponentFromWorkingTree(rec: LibraryRecord, componentId: string): ResolvedComponent {
    const manifest = readManifestFromDir(rec.local_path)
    const entry = manifest.components.find(c => c.id === componentId)
    const relPath = entry?.path || `components/${componentId}/component.json`
    const absPath = resolveInside(rec.local_path, relPath)
    if (!fs.existsSync(absPath)) {
      throw new LibraryServiceError(
        `Component "${componentId}" not found at "${absPath}"`,
        'COMPONENT_NOT_FOUND',
        404
      )
    }
    const document = JSON.parse(fs.readFileSync(absPath, 'utf8')) as ComponentDocument
    const readmePath = path.join(path.dirname(absPath), 'README.md')
    const readme = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, 'utf8') : undefined
    const git = getLibraryGitStatus(rec.local_path)
    const dirty = !git.isGitRepo || git.dirty || !git.headCommit
    const commit = dirty ? 'local-dirty' : git.headCommit!
    return {
      libraryId: rec.id,
      componentId,
      ref: 'local',
      commit,
      contentHash: computeComponentHash(document),
      dirty,
      repoUrl: rec.repo_url ?? undefined,
      document,
      readme,
    }
  }

  /** List all component summaries for a library (at HEAD/local or specific ref). */
  listComponents(libraryId: string, ref?: string): ComponentSummary[] {
    const rec = this.storage.libraries.get(libraryId)
    if (!rec) {
      throw new LibraryServiceError(`Library "${libraryId}" not found`, 'LIBRARY_NOT_FOUND', 404)
    }
    const manifest = this.readManifest(libraryId, ref)
    const out: ComponentSummary[] = []
    for (const entry of manifest.components) {
      try {
        const resolved = this.resolveComponent(libraryId, entry.id, ref)
        const doc = resolved.document
        out.push({
          libraryId: rec.id,
          libraryName: manifest.name || rec.name,
          id: doc.id || entry.id,
          name: doc.name || entry.id,
          version: doc.version || manifest.version || '0.1.0',
          category: doc.category || entry.category || 'General',
          icon: doc.icon || '📦',
          description: doc.description || '',
          tags: entry.tags || [],
          blockType: doc.blockType || 'subsystem',
          inputPortSpecs: doc.inputPortSpecs || [],
          outputPortSpecs: doc.outputPortSpecs || [],
          parameters: doc.parameters || [],
          testsCount: (doc.tests || []).length,
          deprecated: doc.deprecated ?? null,
          minObliqVersion: doc.minObliqVersion,
          ref: resolved.tag || resolved.ref,
          commit: resolved.commit,
          dirty: resolved.dirty,
        })
      } catch {
        // Skip unreadable component entry rather than failing the whole library list
      }
    }
    return out
  }

  /** Save (create or update) a component inside a local library (Authoring Mode). */
  saveComponent(
    libraryId: string,
    doc: ComponentDocument,
    opts: { readme?: string; tags?: string[] } = {}
  ): ResolvedComponent {
    const rec = this.storage.libraries.get(libraryId)
    if (!rec) {
      throw new LibraryServiceError(`Library "${libraryId}" not found`, 'LIBRARY_NOT_FOUND', 404)
    }
    if (rec.source_kind !== 'local') {
      throw new LibraryServiceError(
        `Library "${libraryId}" is a read-only Git clone. Link a local working copy to edit components.`,
        'LIBRARY_READ_ONLY',
        403
      )
    }
    const cid = assertSafeId(doc.id, 'component id')
    const manifest = readManifestFromDir(rec.local_path)
    const relPath = `components/${cid}/component.json`
    const absCompPath = resolveInside(rec.local_path, relPath)
    const compDir = path.dirname(absCompPath)
    fs.mkdirSync(path.join(compDir, 'tests'), { recursive: true })
    writeFileAtomic(absCompPath, JSON.stringify(doc, null, 2) + '\n')

    if (opts.readme !== undefined) {
      writeFileAtomic(path.join(compDir, 'README.md'), opts.readme)
    } else if (!fs.existsSync(path.join(compDir, 'README.md'))) {
      writeFileAtomic(
        path.join(compDir, 'README.md'),
        `# ${doc.name}\n\n${doc.description || ''}\n`
      )
    }

    // Update obliq-library.json index
    const existingIdx = manifest.components.findIndex(c => c.id === cid)
    const indexEntry = {
      id: cid,
      path: relPath,
      ...(doc.category ? { category: doc.category } : {}),
      ...(opts.tags ? { tags: opts.tags } : existingIdx >= 0 && manifest.components[existingIdx]!.tags ? { tags: manifest.components[existingIdx]!.tags } : {}),
    }
    if (existingIdx >= 0) {
      manifest.components[existingIdx] = indexEntry
    } else {
      manifest.components.push(indexEntry)
    }
    writeFileAtomic(
      path.join(rec.local_path, 'obliq-library.json'),
      JSON.stringify(manifest, null, 2) + '\n'
    )

    return this.readComponentFromWorkingTree(rec, cid)
  }

  /** Delete a component from a local library. */
  deleteComponent(libraryId: string, componentId: string): void {
    const rec = this.storage.libraries.get(libraryId)
    if (!rec) {
      throw new LibraryServiceError(`Library "${libraryId}" not found`, 'LIBRARY_NOT_FOUND', 404)
    }
    if (rec.source_kind !== 'local') {
      throw new LibraryServiceError(
        `Library "${libraryId}" is read-only; link a local copy to delete components.`,
        'LIBRARY_READ_ONLY',
        403
      )
    }
    const cid = assertSafeId(componentId, 'component id')
    const manifest = readManifestFromDir(rec.local_path)
    const entry = manifest.components.find(c => c.id === cid)
    manifest.components = manifest.components.filter(c => c.id !== cid)
    writeFileAtomic(
      path.join(rec.local_path, 'obliq-library.json'),
      JSON.stringify(manifest, null, 2) + '\n'
    )
    const compDir = resolveInside(
      rec.local_path,
      entry ? path.dirname(entry.path) : `components/${cid}`
    )
    if (fs.existsSync(compDir)) {
      fs.rmSync(compDir, { recursive: true, force: true })
    }
  }

  /**
   * Detect commits/tags touching `components/<cid>/` after `fromCommit` and
   * compute the structured port + parameter diff against targetRef (default HEAD).
   */
  checkComponentUpdates(
    libraryId: string,
    componentId: string,
    fromCommit: string,
    targetRef: string = 'HEAD'
  ): ComponentUpgradeDiff {
    const rec = this.storage.libraries.get(libraryId)
    if (!rec) {
      throw new LibraryServiceError(`Library "${libraryId}" not found`, 'LIBRARY_NOT_FOUND', 404)
    }
    assertSafeId(componentId, 'component id')
    const safeTarget = assertSafeGitRef(targetRef)
    const after = this.resolveComponent(libraryId, componentId, safeTarget)

    let beforeDoc: ComponentDocument | null = null
    let commits: ComponentCommitEntry[] = []
    if (isGitRepoDir(rec.local_path) && fromCommit && fromCommit !== 'local-dirty') {
      try {
        const before = this.resolveComponent(libraryId, componentId, fromCommit)
        beforeDoc = before.document
      } catch {
        beforeDoc = null
      }
      try {
        const safeFrom = assertSafeGitRef(fromCommit)
        const manifest = this.readManifest(libraryId, safeTarget)
        const entry = manifest.components.find(c => c.id === componentId)
        const compDir = entry ? path.posix.dirname(entry.path.replace(/\\/g, '/')) : `components/${componentId}`
        const logOut = runGit(
          [
            'log',
            `${safeFrom}..${after.commit}`,
            '--format=%H%x09%cI%x09%s%x09%D',
            '--',
            compDir,
          ],
          { cwd: rec.local_path }
        )
        if (logOut) {
          commits = logOut
            .split('\n')
            .filter(Boolean)
            .map(line => {
              const [hash, date, subject, refs] = line.split('\t')
              const tags = (refs || '')
                .split(',')
                .map(s => s.trim())
                .filter(s => s.startsWith('tag: '))
                .map(s => s.slice(5))
              return {
                commit: hash || '',
                shortCommit: (hash || '').slice(0, 7),
                date: date || '',
                subject: subject || '',
                tags,
              }
            })
        }
      } catch {
        commits = []
      }
    }

    const beforeHash = beforeDoc ? computeComponentHash(beforeDoc) : ''
    return {
      libraryId,
      componentId,
      fromCommit,
      toCommit: after.commit,
      toRef: after.tag || after.ref,
      hasFunctionalChange: beforeHash !== after.contentHash,
      commits,
      inputs: diffPortSpecs(beforeDoc?.inputPortSpecs || [], after.document.inputPortSpecs || []),
      outputs: diffPortSpecs(beforeDoc?.outputPortSpecs || [], after.document.outputPortSpecs || []),
      parameters: diffParameterSchemas(beforeDoc?.parameters || [], after.document.parameters || []),
      deprecated: after.document.deprecated ?? null,
      minObliqVersion: after.document.minObliqVersion,
    }
  }

  /** Resolve component test bench file paths on disk (for local or cloned library). */
  listComponentTestFiles(
    libraryId: string,
    componentId?: string
  ): Array<{ libraryId: string; componentId: string; testId: string; name: string; filePath: string }> {
    const rec = this.storage.libraries.get(libraryId)
    if (!rec) {
      throw new LibraryServiceError(`Library "${libraryId}" not found`, 'LIBRARY_NOT_FOUND', 404)
    }
    const manifest = readManifestFromDir(rec.local_path)
    const entries = componentId
      ? manifest.components.filter(c => c.id === componentId)
      : manifest.components
    const results: Array<{
      libraryId: string
      componentId: string
      testId: string
      name: string
      filePath: string
    }> = []

    for (const entry of entries) {
      const compPath = resolveInside(rec.local_path, entry.path)
      if (!fs.existsSync(compPath)) continue
      const compDir = path.dirname(compPath)
      const doc = JSON.parse(fs.readFileSync(compPath, 'utf8')) as ComponentDocument
      if (Array.isArray(doc.tests) && doc.tests.length > 0) {
        for (const t of doc.tests) {
          const abs = resolveInside(compDir, t.path)
          if (fs.existsSync(abs)) {
            results.push({
              libraryId,
              componentId: entry.id,
              testId: t.id,
              name: t.name || t.id,
              filePath: abs,
            })
          }
        }
      } else {
        // Fallback: auto-discover tests/*.json inside component folder
        const testsDir = path.join(compDir, 'tests')
        if (fs.existsSync(testsDir) && fs.statSync(testsDir).isDirectory()) {
          for (const f of fs.readdirSync(testsDir).sort()) {
            if (!f.endsWith('.json')) continue
            const id = f.replace(/\.json$/i, '')
            results.push({
              libraryId,
              componentId: entry.id,
              testId: id,
              name: id,
              filePath: path.join(testsDir, f),
            })
          }
        }
      }
    }
    return results
  }

  /** Fetch entries from all enabled catalog sources (local JSON files or HTTPS URLs). */
  async fetchCatalogEntries(): Promise<LibraryCatalogEntry[]> {
    const sources = this.storage.libraries.listCatalogs().filter(s => s.enabled === 1)
    const all: LibraryCatalogEntry[] = []
    for (const src of sources) {
      try {
        let json: any
        if (/^https?:\/\//i.test(src.url)) {
          const res = await fetch(src.url, { signal: AbortSignal.timeout(10_000) })
          if (!res.ok) continue
          json = await res.json()
        } else if (fs.existsSync(src.url)) {
          json = JSON.parse(fs.readFileSync(src.url, 'utf8'))
        } else {
          continue
        }
        const list = Array.isArray(json) ? json : Array.isArray(json?.libraries) ? json.libraries : []
        for (const item of list) {
          if (item && typeof item.id === 'string' && typeof item.repoUrl === 'string') {
            all.push({
              id: item.id,
              name: item.name || item.id,
              description: item.description,
              repoUrl: item.repoUrl,
              categories: item.categories,
              minObliqVersion: item.minObliqVersion,
              catalogSource: src.name,
            })
          }
        }
        this.storage.libraries.markCatalogSynced(src.id)
      } catch {
        // Skip unreachable catalog source
      }
    }
    return all
  }
}

/**
 * Resolve a component directly from a list of library directories (for headless CLI/CI
 * via `--library-path` / `OBLIQ_LIBRARY_PATH` without requiring SQLite).
 */
export function directoryComponentLoader(libraryPaths: string[]): ComponentLoader {
  // Index candidate library directories (each entry can be a library dir itself or a parent folder)
  const dirByLibId = new Map<string, string>()
  const scanDir = (dir: string) => {
    const abs = path.resolve(dir)
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) return
    const manifestFile = path.join(abs, 'obliq-library.json')
    if (fs.existsSync(manifestFile)) {
      try {
        const m = readManifestFromDir(abs)
        if (!dirByLibId.has(m.id)) dirByLibId.set(m.id, abs)
      } catch {
        // ignore invalid manifest
      }
      return
    }
    for (const child of fs.readdirSync(abs)) {
      const sub = path.join(abs, child)
      if (fs.existsSync(path.join(sub, 'obliq-library.json'))) {
        try {
          const m = readManifestFromDir(sub)
          if (!dirByLibId.has(m.id)) dirByLibId.set(m.id, sub)
        } catch {
          // ignore
        }
      }
    }
  }
  for (const p of libraryPaths) scanDir(p)

  return req => {
    const dir = dirByLibId.get(req.libraryId)
    if (!dir) {
      throw new ExternalReferenceError(
        `Library "${req.libraryId}" not found in search paths`,
        { code: 'LIBRARY_NOT_FOUND', libraryId: req.libraryId, componentId: req.componentId, repoUrl: req.repoUrl }
      )
    }
    assertSafeId(req.componentId, 'component id')
    const git = getLibraryGitStatus(dir)
    const requested = req.commit || req.ref
    if (requested && requested !== 'local' && git.isGitRepo) {
      const safeRef = assertSafeGitRef(requested)
      const resolvedCommit = runGit(['rev-parse', `${safeRef}^{commit}`], { cwd: dir })
      const manifestRaw = runGit(['show', `${resolvedCommit}:obliq-library.json`], { cwd: dir })
      const manifest = JSON.parse(manifestRaw) as LibraryManifest
      const entry = manifest.components.find(c => c.id === req.componentId)
      const relPath = (entry?.path || `components/${req.componentId}/component.json`).replace(/\\/g, '/')
      const compRaw = runGit(['show', `${resolvedCommit}:${relPath}`], { cwd: dir })
      const document = JSON.parse(compRaw) as ComponentDocument
      const tag = safeRef !== resolvedCommit && safeRef !== 'HEAD' ? safeRef : undefined
      return {
        libraryId: req.libraryId,
        componentId: req.componentId,
        ref: tag || resolvedCommit,
        commit: resolvedCommit,
        ...(tag ? { tag } : {}),
        contentHash: computeComponentHash(document),
        dirty: false,
        repoUrl: manifest.repository || req.repoUrl,
        document,
      }
    }

    const manifest = readManifestFromDir(dir)
    const entry = manifest.components.find(c => c.id === req.componentId)
    const relPath = entry?.path || `components/${req.componentId}/component.json`
    const absPath = resolveInside(dir, relPath)
    if (!fs.existsSync(absPath)) {
      throw new ExternalReferenceError(
        `Component "${req.componentId}" not found in library "${req.libraryId}" at "${dir}"`,
        { code: 'COMPONENT_NOT_FOUND', libraryId: req.libraryId, componentId: req.componentId }
      )
    }
    const document = JSON.parse(fs.readFileSync(absPath, 'utf8')) as ComponentDocument
    const dirty = !git.isGitRepo || git.dirty || !git.headCommit
    return {
      libraryId: req.libraryId,
      componentId: req.componentId,
      ref: 'local',
      commit: dirty ? 'local-dirty' : git.headCommit!,
      contentHash: computeComponentHash(document),
      dirty,
      repoUrl: manifest.repository || req.repoUrl,
      document,
    }
  }
}

/**
 * Combined ComponentLoader: checks explicit CLI/env library paths first, then the
 * registered `$OBLIQ_HOME` storage via GitLibraryService, and finally bundled CWD
 * library folders (such as `<cwd>/obliq-engineering-core`).
 */
export function createComponentLoader(opts: {
  storage?: Storage | null
  libraryPaths?: string[]
  cwd?: string
} = {}): ComponentLoader {
  const envPaths = (process.env.OBLIQ_LIBRARY_PATH || '')
    .split(path.delimiter)
    .map(s => s.trim())
    .filter(Boolean)
  const allPaths = [...(opts.libraryPaths || []), ...envPaths]
  const dirLoader = allPaths.length > 0 ? directoryComponentLoader(allPaths) : null
  const gitService = opts.storage ? new GitLibraryService(opts.storage) : null
  const resolvedCwd = path.resolve(opts.cwd || process.cwd())
  const bundledPaths = BUNDLED_LIBRARY_DIRS.map(dirName => path.join(resolvedCwd, dirName)).filter(
    dir => fs.existsSync(path.join(dir, 'obliq-library.json'))
  )
  const bundledLoader = bundledPaths.length > 0 ? directoryComponentLoader(bundledPaths) : null

  return req => {
    if (dirLoader) {
      try {
        return dirLoader(req)
      } catch (e) {
        if (!gitService && !bundledLoader) throw e
      }
    }
    if (gitService) {
      const hasInStorage = Boolean(opts.storage?.libraries.get(req.libraryId))
      if (hasInStorage || !bundledLoader) {
        try {
          return gitService.resolveComponent(req.libraryId, req.componentId, req.commit || req.ref)
        } catch (e: any) {
          throw new ExternalReferenceError(e.message, {
            code: e.code || 'COMPONENT_NOT_FOUND',
            libraryId: req.libraryId,
            componentId: req.componentId,
            repoUrl: req.repoUrl,
          })
        }
      }
    }
    if (bundledLoader) {
      return bundledLoader(req)
    }
    throw new ExternalReferenceError(
      `Component "${req.libraryId}/${req.componentId}@${req.ref}" could not be resolved (no library path or store available)`,
      { code: 'COMPONENT_NOT_FOUND', libraryId: req.libraryId, componentId: req.componentId, repoUrl: req.repoUrl }
    )
  }
}
