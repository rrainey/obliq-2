// app/api/libraries/[id]/components/[cid]/route.ts
// GET    /api/libraries/[id]/components/[cid]?ref=<tag|sha>
// PUT    /api/libraries/[id]/components/[cid] — save edited component in a local library
// DELETE /api/libraries/[id]/components/[cid] — delete component from a local library

import { NextRequest, NextResponse } from 'next/server'
import { authenticateRequest } from '@/lib/apiAuthMiddleware'
import { getStorage } from '@/lib/server/storage'
import {
  getLibraryGitStatus,
  GitLibraryService,
  LibraryServiceError
} from '@/lib/server/libraries/GitLibraryService'
import type { ComponentDocument } from '@/lib/libraries/types'

export const runtime = 'nodejs'

function errorResponse(err: unknown): NextResponse {
  if (err instanceof LibraryServiceError) {
    return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
  }
  return NextResponse.json(
    { error: err instanceof Error ? err.message : String(err) },
    { status: 500 }
  )
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string; cid: string }> }
): Promise<NextResponse> {
  const auth = await authenticateRequest(request)
  if (!auth.authenticated) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 })
  }
  try {
    const { id, cid } = await context.params
    const ref = request.nextUrl.searchParams.get('ref') || undefined
    const storage = getStorage()
    const svc = new GitLibraryService(storage)
    const resolved = svc.resolveComponent(id, cid, ref)
    const rec = storage.libraries.get(id)
    const gitStatus = rec ? getLibraryGitStatus(rec.local_path) : null
    const testFiles = svc.listComponentTestFiles(id, cid)
    return NextResponse.json({
      component: resolved,
      editable: rec?.source_kind === 'local',
      gitStatus,
      testFiles,
    })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string; cid: string }> }
): Promise<NextResponse> {
  const auth = await authenticateRequest(request)
  if (!auth.authenticated) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 })
  }
  try {
    const { id, cid } = await context.params
    const body = await request.json()
    const doc = (body.document || body) as ComponentDocument
    if (!doc || typeof doc !== 'object') {
      return NextResponse.json({ error: 'Component document is required' }, { status: 400 })
    }
    const normalized: ComponentDocument = { ...doc, id: cid }
    const resolved = new GitLibraryService(getStorage()).saveComponent(id, normalized, {
      readme: typeof body.readme === 'string' ? body.readme : undefined,
      tags: Array.isArray(body.tags) ? body.tags : undefined,
    })
    return NextResponse.json({ component: resolved })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string; cid: string }> }
): Promise<NextResponse> {
  const auth = await authenticateRequest(request)
  if (!auth.authenticated) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 })
  }
  try {
    const { id, cid } = await context.params
    new GitLibraryService(getStorage()).deleteComponent(id, cid)
    return NextResponse.json({ deleted: true, libraryId: id, componentId: cid })
  } catch (err) {
    return errorResponse(err)
  }
}
