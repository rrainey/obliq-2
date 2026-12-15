// lib/testing/resolveTestTargets.ts
//
// Turns `obliq:test` arguments into models to run: a path to a model JSON
// file, a stored model's id, or a stored model's name. `--all` selects every
// stored model that contains an Assert block. Server-side only (reads the
// local model store).

import * as fs from 'fs'
import * as path from 'path'
import { openStorage, type Storage } from '@/lib/server/storage'
import { createStoragePaths, resolveObliqHome } from '@/lib/server/storage/paths'
import { parseModelDocument } from '@/lib/server/storage/ModelRepository'
import { storageModelLoader } from '@/lib/server/modelReferenceLoader'
import { ModelLoader, ModelReferenceError } from '@/lib/modelReferences'
import { expandExternalReferences, hasExternalReferences } from '@/lib/externalReferences'
import { createComponentLoader } from '@/lib/server/libraries/GitLibraryService'
import type { ComponentProvenanceRecord } from '@/lib/libraries/types'
import { ModelTestTarget, modelHasAsserts } from './modelTestRunner'

export interface ResolveResult {
  targets: ModelTestTarget[]
  /** Arguments that could not be resolved, with the reason */
  errors: { arg: string; message: string }[]
}

export interface ResolveOptions {
  all?: boolean
  /** Model store folder (default: OBLIQ_HOME or ~/.config/obliq-2) */
  home?: string
  /** Extra library directories for resolving component references */
  libraryPaths?: string[]
  /** Fail if any referenced component came from a dirty working tree */
  strictClean?: boolean
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function resolveTestTargets(args: string[], opts: ResolveOptions = {}): ResolveResult {
  const result: ResolveResult = { targets: [], errors: [] }
  const home = opts.home ?? resolveObliqHome()
  let storage: Storage | null = null
  // Opened only when needed, and never created: a missing store is an error
  const store = (): Storage => {
    if (storage) return storage
    if (!fs.existsSync(createStoragePaths(home).db)) {
      throw new Error(`No model store at ${home} (set OBLIQ_HOME, or pass a model file path)`)
    }
    storage = openStorage(home, { referenceModelsDir: null })
    return storage
  }

  // External references (library components and local model references) are
  // expanded before the model is built.
  const storeExists = fs.existsSync(createStoragePaths(home).db)
  const expand = (t: ModelTestTarget): ModelTestTarget => {
    if (!hasExternalReferences(t.data.sheets)) return t
    const loaders: ModelLoader[] = []
    if (t.file) loaders.push(siblingFileLoader(path.dirname(t.file)))
    if (storeExists || !t.file) loaders.push(storageModelLoader(store()))
    const loadModel: ModelLoader = ref => {
      let last: Error | null = null
      for (const l of loaders) {
        try {
          return l(ref)
        } catch (e) {
          last = e as Error
        }
      }
      throw last ?? new ModelReferenceError(`the referenced model (${ref.modelId}) does not exist`)
    }
    const libPaths = [
      ...(opts.libraryPaths || []),
      ...(t.file ? [path.dirname(t.file)] : []),
    ]
    const activeStore = storeExists ? store() : null
    const res = expandExternalReferences(
      t.data as any,
      {
        loadModel,
        loadComponent: createComponentLoader({ storage: activeStore, libraryPaths: libPaths }),
        liveOverrideLibraries: activeStore?.libraries.liveOverrideLibraryIds(),
      },
      { rootName: t.name }
    )
    if (opts.strictClean && res.hasDirtyComponents) {
      throw new Error(
        `Model "${t.name}" uses dirty local library components (--strict-clean rejects uncommitted components)`
      )
    }
    return { ...t, data: res.data as any }
  }

  try {
    for (const arg of args) {
      try {
        if (fs.existsSync(arg) && fs.statSync(arg).isFile()) {
          const doc = parseModelDocument(fs.readFileSync(arg, 'utf8'), arg)
          result.targets.push(expand({
            name: doc.name || path.basename(arg).replace(/\.json$/i, '').replace(/\.obliq$/i, ''),
            file: arg,
            data: doc.data as any,
          }))
          continue
        }
        const s = store()
        const all = s.models.list()
        let matches = UUID.test(arg) ? all.filter(m => m.id === arg) : []
        if (matches.length === 0) matches = all.filter(m => m.name === arg)
        if (matches.length === 0) matches = all.filter(m => m.name.toLowerCase() === arg.toLowerCase())
        if (matches.length === 0) {
          result.errors.push({ arg, message: 'no model file, model id or model name matches' })
          continue
        }
        if (matches.length > 1) {
          result.errors.push({
            arg,
            message: `${matches.length} models have this name; use an id: ${matches.map(m => m.id).join(', ')}`,
          })
          continue
        }
        const current = s.models.readCurrent(matches[0]!.id)
        result.targets.push(expand({ name: current.record.name, id: current.record.id, data: current.data as any }))
      } catch (e) {
        result.errors.push({ arg, message: (e as Error).message })
      }
    }

    if (opts.all) {
      try {
        const s = store()
        const chosen = new Set(result.targets.map(t => t.id).filter(Boolean))
        for (const m of s.models.list()) {
          if (chosen.has(m.id)) continue
          try {
            const current = s.models.readCurrent(m.id)
            if (modelHasAsserts((current.data as any).sheets)) {
              result.targets.push(expand({ name: current.record.name, id: current.record.id, data: current.data as any }))
            }
          } catch (e) {
            result.errors.push({ arg: `${m.name} (${m.id})`, message: (e as Error).message })
          }
        }
      } catch (e) {
        result.errors.push({ arg: '--all', message: (e as Error).message })
      }
    }
  } finally {
    ;(storage as Storage | null)?.db.close()
  }
  return result
}

/**
 * Expands the external references (library components + model references) of a
 * model file: from `--library-path` / `OBLIQ_LIBRARY_PATH` / sibling files, then
 * from the store when one exists. Used by the command line C generator and PDF.
 */
export function expandModelFile<T extends { sheets?: any[] }>(
  data: T,
  filePath: string,
  name: string,
  opts: { libraryPaths?: string[]; home?: string; strictClean?: boolean } = {}
): T {
  return expandModelFileWithProvenance(data, filePath, name, opts).data
}

export function expandModelFileWithProvenance<T extends { sheets?: any[] }>(
  data: T,
  filePath: string,
  name: string,
  opts: { libraryPaths?: string[]; home?: string; strictClean?: boolean } = {}
): { data: T; componentProvenance: ComponentProvenanceRecord[]; hasDirtyComponents: boolean } {
  const home = opts.home ?? resolveObliqHome()
  const storeExists = fs.existsSync(createStoragePaths(home).db)
  let storage: Storage | null = null
  try {
    if (storeExists) storage = openStorage(home, { referenceModelsDir: null })
    const res = expandExternalReferences(
      data as any,
      {
        loadModel: modelFileLoader(filePath, home),
        loadComponent: createComponentLoader({
          storage,
          libraryPaths: [...(opts.libraryPaths || []), path.dirname(filePath)],
        }),
        liveOverrideLibraries: storage?.libraries.liveOverrideLibraryIds(),
      },
      { rootName: name }
    )
    if (opts.strictClean && res.hasDirtyComponents) {
      throw new Error(
        `Model "${name}" uses dirty local library components (--strict-clean rejects uncommitted components)`
      )
    }
    return {
      data: res.data as T,
      componentProvenance: res.componentProvenance,
      hasDirtyComponents: res.hasDirtyComponents,
    }
  } finally {
    storage?.db.close()
  }
}

/**
 * The loader for the model references of a model file: the model files beside
 * it, by name, then the store (OBLIQ_HOME, or `home`) when one exists. The
 * C generator (expandModelFile) and the PDF export (npm run obliq:pdf) use it.
 */
export function modelFileLoader(filePath: string, home: string = resolveObliqHome()): ModelLoader {
  const loaders: ModelLoader[] = [siblingFileLoader(path.dirname(filePath))]
  let storage: Storage | null = null
  if (fs.existsSync(createStoragePaths(home).db)) {
    loaders.push(ref => {
      storage = storage ?? openStorage(home, { referenceModelsDir: null })
      return storageModelLoader(storage)(ref)
    })
  }
  return ref => {
    let last: Error | null = null
    for (const l of loaders) {
      try {
        return l(ref)
      } catch (e) {
        last = e as Error
      }
    }
    throw last ?? new ModelReferenceError(`the referenced model (${ref.modelId}) does not exist`)
  }
}

/**
 * Resolves references against the model files in a folder, by the
 * reference's recorded model name (files carry no store id). Pinned versions
 * are not available from files.
 */
function siblingFileLoader(dir: string): ModelLoader {
  let byName: Map<string, { name: string; data: any; file: string }> | null = null
  return ref => {
    if (!byName) {
      byName = new Map()
      for (const f of fs.readdirSync(dir).filter(n => n.toLowerCase().endsWith('.json'))) {
        try {
          const file = path.join(dir, f)
          const doc = parseModelDocument(fs.readFileSync(file, 'utf8'), file)
          if (doc.name && !byName.has(doc.name)) byName.set(doc.name, { name: doc.name, data: doc.data, file })
        } catch {
          // not a model file
        }
      }
    }
    const m = ref.name ? byName.get(ref.name) : undefined
    if (!m) throw new ModelReferenceError(`no model file named "${ref.name ?? ref.modelId}" in ${dir}`)
    if (ref.version !== null) {
      throw new ModelReferenceError(`model file "${m.name}" has no saved versions (the reference pins v${ref.version})`)
    }
    return { id: ref.modelId, name: m.name, version: null, hash: m.file, data: m.data }
  }
}
