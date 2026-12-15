// app/api/libraries/route.ts
// GET  /api/libraries — list installed libraries (with gitStatus & component counts) + optional catalog entries
// POST /api/libraries — clone a Git repo, link a local directory, or init a new local library

import { NextRequest, NextResponse } from 'next/server'
import { authenticateRequest } from '@/lib/apiAuthMiddleware'
import { getStorage } from '@/lib/server/storage'
import {
  getLibraryGitStatus,
  GitLibraryService,
  LibraryServiceError
} from '@/lib/server/libraries/GitLibraryService'
import {
  syncDiscoveredLibraries,
  undismissAutoLibrary
} from '@/lib/server/libraries/discoverLibraries'

export const runtime = 'nodejs'

function errorResponse(err: unknown): NextResponse {
  if (err instanceof LibraryServiceError) {
    return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
  }
  const message = err instanceof Error ? err.message : String(err)
  return NextResponse.json({ error: message, code: 'INTERNAL_ERROR' }, { status: 500 })
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const auth = await authenticateRequest(request)
  if (!auth.authenticated) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 })
  }
  try {
    const storage = getStorage()
    const svc = new GitLibraryService(storage)
    const includeCatalog = request.nextUrl.searchParams.get('includeCatalog') === '1'
    const includeComponents = request.nextUrl.searchParams.get('includeComponents') === '1'
    const visibleOnly = request.nextUrl.searchParams.get('visibleOnly') === '1'
    const forceRescan = request.nextUrl.searchParams.get('rescan') === '1'

    const discovery = syncDiscoveredLibraries(storage, { force: forceRescan })
    const autoSet = new Set(discovery.autoDiscoveredIds)

    const records = storage.libraries
      .list()
      .filter(r => (!visibleOnly ? true : r.visible === 1))

    const libraries = records.map(rec => {
      const gitStatus = getLibraryGitStatus(rec.local_path)
      let components: ReturnType<GitLibraryService['listComponents']> = []
      let manifestError: string | null = null
      try {
        components = svc.listComponents(rec.id)
      } catch (e: any) {
        manifestError = e?.message || 'Failed to read library'
      }
      return {
        ...rec,
        visible: rec.visible === 1,
        live_override: rec.live_override === 1,
        auto_discovered: autoSet.has(rec.id),
        gitStatus,
        componentCount: components.length,
        manifestError,
        ...(includeComponents ? { components } : {}),
      }
    })

    const catalog = includeCatalog ? await svc.fetchCatalogEntries() : undefined
    return NextResponse.json({
      libraries,
      ...(catalog !== undefined ? { catalog } : {}),
    })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const auth = await authenticateRequest(request)
  if (!auth.authenticated) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 })
  }
  try {
    const body = await request.json()
    const action = body?.action as string
    const storage = getStorage()
    const svc = new GitLibraryService(storage)

    if (action === 'rescan') {
      const res = syncDiscoveredLibraries(storage, {
        force: true,
        includeDismissed: body.includeDismissed === true,
      })
      return NextResponse.json({
        discoveredCount: res.discovered.length,
        added: res.added,
        pruned: res.pruned,
      })
    }

    if (action === 'clone') {
      if (!body.repoUrl || typeof body.repoUrl !== 'string') {
        return NextResponse.json({ error: 'repoUrl is required' }, { status: 400 })
      }
      const record = svc.cloneLibrary(body.repoUrl, { visible: body.visible })
      undismissAutoLibrary(storage, record.id)
      return NextResponse.json({ library: record }, { status: 201 })
    }

    if (action === 'link') {
      if (!body.dirPath || typeof body.dirPath !== 'string') {
        return NextResponse.json({ error: 'dirPath is required' }, { status: 400 })
      }
      const record = svc.linkLocalLibrary(body.dirPath, {
        visible: body.visible,
        liveOverride: body.liveOverride,
      })
      undismissAutoLibrary(storage, record.id)
      return NextResponse.json({ library: record }, { status: 201 })
    }

    if (action === 'init') {
      if (!body.dirPath || !body.id || !body.name) {
        return NextResponse.json(
          { error: 'dirPath, id, and name are required' },
          { status: 400 }
        )
      }
      const record = svc.initLocalLibrary({
        dirPath: String(body.dirPath),
        id: String(body.id),
        name: String(body.name),
        description: body.description ? String(body.description) : undefined,
        license: body.license ? String(body.license) : undefined,
        repository: body.repository ? String(body.repository) : undefined,
        gitInit: body.gitInit !== false,
      })
      undismissAutoLibrary(storage, record.id)
      return NextResponse.json({ library: record }, { status: 201 })
    }

    return NextResponse.json(
      { error: 'action must be "clone", "link", "init", or "rescan"' },
      { status: 400 }
    )
  } catch (err) {
    return errorResponse(err)
  }
}
