// lib/server/storage/LibraryRepository.ts
//
// SQLite repository for registered Component Libraries and catalog sources.

import * as crypto from 'crypto'
import type { Db } from './db'
import type { LibraryCatalogSource, LibraryRecord } from '@/lib/libraries/types'

export interface UpsertLibraryInput {
  id: string
  name: string
  description?: string | null
  source_kind: 'git' | 'local'
  repo_url?: string | null
  local_path: string
  visible?: boolean
  live_override?: boolean
  default_ref?: string | null
  head_commit?: string | null
  last_fetched_at?: string | null
}

export class LibraryRepository {
  constructor(private db: Db) {}

  list(): LibraryRecord[] {
    return this.db
      .prepare('SELECT * FROM component_libraries ORDER BY name COLLATE NOCASE ASC')
      .all() as LibraryRecord[]
  }

  get(id: string): LibraryRecord | null {
    const row = this.db
      .prepare('SELECT * FROM component_libraries WHERE id = ?')
      .get(id) as LibraryRecord | undefined
    return row ?? null
  }

  findByLocalPath(localPath: string): LibraryRecord | null {
    const row = this.db
      .prepare('SELECT * FROM component_libraries WHERE local_path = ?')
      .get(localPath) as LibraryRecord | undefined
    return row ?? null
  }

  upsert(input: UpsertLibraryInput): LibraryRecord {
    const now = new Date().toISOString()
    const existing = this.get(input.id)
    if (existing) {
      this.db
        .prepare(
          `UPDATE component_libraries
           SET name = ?, description = ?, source_kind = ?, repo_url = ?, local_path = ?,
               visible = ?, live_override = ?, default_ref = ?, head_commit = ?,
               last_fetched_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          input.name,
          input.description ?? existing.description,
          input.source_kind,
          input.repo_url !== undefined ? input.repo_url : existing.repo_url,
          input.local_path,
          input.visible !== undefined ? (input.visible ? 1 : 0) : existing.visible,
          input.live_override !== undefined ? (input.live_override ? 1 : 0) : existing.live_override,
          input.default_ref !== undefined ? input.default_ref : existing.default_ref,
          input.head_commit !== undefined ? input.head_commit : existing.head_commit,
          input.last_fetched_at !== undefined ? input.last_fetched_at : existing.last_fetched_at,
          now,
          input.id
        )
      return this.get(input.id)!
    }

    this.db
      .prepare(
        `INSERT INTO component_libraries
         (id, name, description, source_kind, repo_url, local_path, visible, live_override,
          default_ref, head_commit, last_fetched_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.id,
        input.name,
        input.description ?? null,
        input.source_kind,
        input.repo_url ?? null,
        input.local_path,
        input.visible === false ? 0 : 1,
        input.live_override ? 1 : 0,
        input.default_ref ?? null,
        input.head_commit ?? null,
        input.last_fetched_at ?? null,
        now,
        now
      )
    return this.get(input.id)!
  }

  updateFlags(
    id: string,
    patch: {
      visible?: boolean
      live_override?: boolean
      default_ref?: string | null
      head_commit?: string | null
      last_fetched_at?: string | null
      name?: string
      description?: string | null
    }
  ): LibraryRecord | null {
    const existing = this.get(id)
    if (!existing) return null
    const now = new Date().toISOString()
    this.db
      .prepare(
        `UPDATE component_libraries
         SET name = ?, description = ?, visible = ?, live_override = ?,
             default_ref = ?, head_commit = ?, last_fetched_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.name ?? existing.name,
        patch.description !== undefined ? patch.description : existing.description,
        patch.visible !== undefined ? (patch.visible ? 1 : 0) : existing.visible,
        patch.live_override !== undefined ? (patch.live_override ? 1 : 0) : existing.live_override,
        patch.default_ref !== undefined ? patch.default_ref : existing.default_ref,
        patch.head_commit !== undefined ? patch.head_commit : existing.head_commit,
        patch.last_fetched_at !== undefined ? patch.last_fetched_at : existing.last_fetched_at,
        now,
        id
      )
    return this.get(id)
  }

  delete(id: string): boolean {
    const res = this.db.prepare('DELETE FROM component_libraries WHERE id = ?').run(id)
    return res.changes > 0
  }

  liveOverrideLibraryIds(): Set<string> {
    const rows = this.db
      .prepare('SELECT id FROM component_libraries WHERE live_override = 1')
      .all() as Array<{ id: string }>
    return new Set(rows.map(r => r.id))
  }

  // --- Catalog Sources ---

  listCatalogs(): LibraryCatalogSource[] {
    return this.db
      .prepare('SELECT * FROM library_catalog_sources ORDER BY name COLLATE NOCASE ASC')
      .all() as LibraryCatalogSource[]
  }

  addCatalog(name: string, url: string): LibraryCatalogSource {
    const now = new Date().toISOString()
    const id = crypto.randomUUID()
    this.db
      .prepare(
        `INSERT INTO library_catalog_sources (id, name, url, enabled, created_at)
         VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(url) DO UPDATE SET name = excluded.name, enabled = 1`
      )
      .run(id, name.trim() || url, url.trim(), now)
    return this.db
      .prepare('SELECT * FROM library_catalog_sources WHERE url = ?')
      .get(url.trim()) as LibraryCatalogSource
  }

  deleteCatalog(id: string): boolean {
    const res = this.db.prepare('DELETE FROM library_catalog_sources WHERE id = ?').run(id)
    return res.changes > 0
  }

  markCatalogSynced(id: string): void {
    this.db
      .prepare('UPDATE library_catalog_sources SET last_synced_at = ? WHERE id = ?')
      .run(new Date().toISOString(), id)
  }
}
