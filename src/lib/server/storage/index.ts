/**
 * Server-side storage entry point. Never import from client components:
 * this module touches the filesystem and a native SQLite binding.
 */

import * as fs from 'fs'
import { openDatabase, type Db } from './db'
import { createStoragePaths, resolveObliqHome, type StoragePaths } from './paths'
import { ModelRepository } from './ModelRepository'
import { TokenRepository } from './TokenRepository'
import { LibraryRepository } from './LibraryRepository'
import { markReferenceModelsPending, seedReferenceModelsIfPending } from './referenceModels'
import { isAutoDiscoverEnabled, syncDiscoveredLibraries } from '@/lib/server/libraries/discoverLibraries'

export interface Storage {
  paths: StoragePaths
  db: Db
  models: ModelRepository
  tokens: TokenRepository
  libraries: LibraryRepository
}

export interface OpenStorageOptions {
  /** Folder of reference models to import into a new store; null disables. Default: resolveReferenceModelsDir(). */
  referenceModelsDir?: string | null
  /** Auto-discover bundled and peer component libraries on startup; true forces, false disables. Default: isAutoDiscoverEnabled(). */
  autoDiscoverLibraries?: boolean
}

export function openStorage(home: string = resolveObliqHome(), opts: OpenStorageOptions = {}): Storage {
  const paths = createStoragePaths(home)
  const isNewStore = !fs.existsSync(paths.db)
  const db = openDatabase(paths.db)
  const models = new ModelRepository(db, paths)
  if (isNewStore) markReferenceModelsPending(db)
  seedReferenceModelsIfPending(db, models, opts.referenceModelsDir)
  const storage: Storage = {
    paths,
    db,
    models,
    tokens: new TokenRepository(db),
    libraries: new LibraryRepository(db)
  }
  const shouldAutoDiscover = opts.autoDiscoverLibraries ?? isAutoDiscoverEnabled()
  if (shouldAutoDiscover) {
    try {
      syncDiscoveredLibraries(storage, { force: opts.autoDiscoverLibraries === true })
    } catch {
      // Non-fatal: startup must not fail if a directory is unreadable
    }
  }
  return storage
}

// Cache on globalThis so Next.js dev hot-reloads reuse one connection.
const globalForStorage = globalThis as unknown as { __obliqStorage?: Storage }

export function getStorage(): Storage {
  if (!globalForStorage.__obliqStorage) {
    globalForStorage.__obliqStorage = openStorage()
  }
  return globalForStorage.__obliqStorage
}

/** Test helper: close and forget the process-wide storage instance. */
export function resetStorage(): void {
  globalForStorage.__obliqStorage?.db.close()
  globalForStorage.__obliqStorage = undefined
}

export * from './ModelRepository'
export * from './TokenRepository'
export * from './LibraryRepository'
export { resolveObliqHome, createStoragePaths } from './paths'
export { resolveReferenceModelsDir, readReferenceModelsRecord } from './referenceModels'
export type { ReferenceModelsRecord, SeededReferenceModel } from './referenceModels'
export type { StoragePaths } from './paths'
