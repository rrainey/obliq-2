// lib/libraryApi.ts
//
// Browser HTTP client for /api/libraries/** endpoints.

import type {
  ComponentDocument,
  ComponentSummary,
  ComponentUpgradeDiff,
  LibraryCatalogEntry,
  LibraryCatalogSource,
  LibraryGitStatus,
  LibraryManifest,
  ResolvedComponent
} from '@/lib/libraries/types'
import type { ModelTestReport } from '@/lib/testing/modelTestRunner'

export interface LibraryListItem {
  id: string
  name: string
  description: string | null
  source_kind: 'git' | 'local'
  repo_url: string | null
  local_path: string
  visible: boolean
  live_override: boolean
  auto_discovered?: boolean
  default_ref: string | null
  head_commit: string | null
  last_fetched_at: string | null
  created_at: string
  updated_at: string
  gitStatus: LibraryGitStatus
  componentCount: number
  manifestError: string | null
  components?: ComponentSummary[]
}

export interface LibraryDetailResponse {
  library: LibraryListItem
  manifest: LibraryManifest
  components: ComponentSummary[]
  dependents: Array<{ modelId: string; modelName: string; components: string[] }>
}

export interface LibraryTestRunResponse {
  libraryId: string
  componentId: string | null
  summary: { total: number; passed: number; failed: number; errors: number; noTests: number }
  results: Array<{
    libraryId: string
    componentId: string
    testId: string
    testName: string
    filePath: string
    report: ModelTestReport
  }>
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`)
  }
  return data as T
}

export const libraryApi = {
  async list(opts: {
    includeCatalog?: boolean
    includeComponents?: boolean
    visibleOnly?: boolean
  } = {}): Promise<{ libraries: LibraryListItem[]; catalog?: LibraryCatalogEntry[] }> {
    const q = new URLSearchParams()
    if (opts.includeCatalog) q.set('includeCatalog', '1')
    if (opts.includeComponents) q.set('includeComponents', '1')
    if (opts.visibleOnly) q.set('visibleOnly', '1')
    const qs = q.toString()
    return jsonFetch(`/api/libraries${qs ? `?${qs}` : ''}`)
  },

  async get(id: string, ref?: string): Promise<LibraryDetailResponse> {
    const qs = ref ? `?ref=${encodeURIComponent(ref)}` : ''
    return jsonFetch(`/api/libraries/${encodeURIComponent(id)}${qs}`)
  },

  async clone(repoUrl: string, visible = true): Promise<{ library: LibraryListItem }> {
    return jsonFetch('/api/libraries', {
      method: 'POST',
      body: JSON.stringify({ action: 'clone', repoUrl, visible }),
    })
  },

  async linkLocal(dirPath: string, visible = true, liveOverride = false): Promise<{ library: LibraryListItem }> {
    return jsonFetch('/api/libraries', {
      method: 'POST',
      body: JSON.stringify({ action: 'link', dirPath, visible, liveOverride }),
    })
  },

  async initLocal(input: {
    dirPath: string
    id: string
    name: string
    description?: string
    gitInit?: boolean
  }): Promise<{ library: LibraryListItem }> {
    return jsonFetch('/api/libraries', {
      method: 'POST',
      body: JSON.stringify({ action: 'init', ...input }),
    })
  },

  async updateFlags(
    id: string,
    patch: { visible?: boolean; live_override?: boolean; default_ref?: string | null }
  ): Promise<{ library: LibraryListItem }> {
    return jsonFetch(`/api/libraries/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
  },

  async remove(id: string): Promise<{ deleted: boolean }> {
    return jsonFetch(`/api/libraries/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },

  async fetchUpdates(id: string): Promise<{ library: LibraryListItem }> {
    return jsonFetch(`/api/libraries/${encodeURIComponent(id)}/fetch`, { method: 'POST' })
  },

  async rescanPeerFolders(includeDismissed = false): Promise<{
    discoveredCount: number
    added: string[]
    pruned: string[]
  }> {
    return jsonFetch('/api/libraries', {
      method: 'POST',
      body: JSON.stringify({ action: 'rescan', includeDismissed }),
    })
  },

  async getComponent(
    libraryId: string,
    componentId: string,
    ref?: string
  ): Promise<{
    component: ResolvedComponent
    editable: boolean
    gitStatus: LibraryGitStatus | null
    testFiles: Array<{ libraryId: string; componentId: string; testId: string; name: string; filePath: string }>
  }> {
    const qs = ref ? `?ref=${encodeURIComponent(ref)}` : ''
    return jsonFetch(
      `/api/libraries/${encodeURIComponent(libraryId)}/components/${encodeURIComponent(componentId)}${qs}`
    )
  },

  async createComponent(
    libraryId: string,
    payload: {
      id?: string
      name?: string
      category?: string
      icon?: string
      description?: string
      document?: ComponentDocument
      readme?: string
      tags?: string[]
      createStarterTest?: boolean
    }
  ): Promise<{ component: ResolvedComponent }> {
    return jsonFetch(`/api/libraries/${encodeURIComponent(libraryId)}/components`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  async saveComponent(
    libraryId: string,
    componentId: string,
    document: ComponentDocument,
    readme?: string
  ): Promise<{ component: ResolvedComponent }> {
    return jsonFetch(
      `/api/libraries/${encodeURIComponent(libraryId)}/components/${encodeURIComponent(componentId)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ document, ...(readme !== undefined ? { readme } : {}) }),
      }
    )
  },

  async deleteComponent(libraryId: string, componentId: string): Promise<{ deleted: boolean }> {
    return jsonFetch(
      `/api/libraries/${encodeURIComponent(libraryId)}/components/${encodeURIComponent(componentId)}`,
      { method: 'DELETE' }
    )
  },

  async checkUpdates(
    libraryId: string,
    componentId: string,
    fromCommit: string,
    targetRef = 'HEAD'
  ): Promise<{ diff: ComponentUpgradeDiff }> {
    const q = new URLSearchParams({ fromCommit, targetRef })
    return jsonFetch(
      `/api/libraries/${encodeURIComponent(libraryId)}/components/${encodeURIComponent(componentId)}/updates?${q}`
    )
  },

  async runTests(
    libraryId: string,
    opts: { componentId?: string; testId?: string; timeoutMs?: number } = {}
  ): Promise<LibraryTestRunResponse> {
    return jsonFetch(`/api/libraries/${encodeURIComponent(libraryId)}/test`, {
      method: 'POST',
      body: JSON.stringify(opts),
    })
  },

  async openTestBenchInEditor(
    libraryId: string,
    filePath: string,
    name?: string
  ): Promise<{ modelId: string; name: string }> {
    return jsonFetch(`/api/libraries/${encodeURIComponent(libraryId)}/test`, {
      method: 'POST',
      body: JSON.stringify({ action: 'openBench', filePath, name }),
    })
  },

  async listCatalogs(): Promise<{ catalogs: LibraryCatalogSource[]; entries?: LibraryCatalogEntry[] }> {
    return jsonFetch('/api/libraries/catalogs?includeEntries=1')
  },

  async addCatalog(name: string, url: string): Promise<{ catalog: LibraryCatalogSource }> {
    return jsonFetch('/api/libraries/catalogs', {
      method: 'POST',
      body: JSON.stringify({ name, url }),
    })
  },

  async removeCatalog(id: string): Promise<{ deleted: boolean }> {
    return jsonFetch(`/api/libraries/catalogs?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  },
}
