// app/api/libraries/[id]/route.ts
// GET    /api/libraries/[id] — get library metadata, manifest, components, gitStatus, dependent models
// PATCH  /api/libraries/[id] — update visible / live_override / default_ref flags
// DELETE /api/libraries/[id] — remove (or unlink) library

import { NextRequest, NextResponse } from 'next/server'
import * as fs from 'fs'
import { authenticateRequest } from '@/lib/apiAuthMiddleware'
import { getStorage, parseModelDocument } from '@/lib/server/storage'
import {
  getLibraryGitStatus,
  GitLibraryService,
  LibraryServiceError
} from '@/lib/server/libraries/GitLibraryService'
import { dismissAutoLibrary } from '@/lib/server/libraries/discoverLibraries'
import { collectExternalRefs } from '@/lib/externalReferences'

export const runtime = 'nodejs'

function errorResponse(err: unknown): NextResponse {
  if (err instanceof LibraryServiceError) {
    return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
  }
  const message = err instanceof Error ? err.message : String(err)
  return NextResponse.json({ error: message, code: 'INTERNAL_ERROR' }, { status: 500 })
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await authenticateRequest(request)
  if (!auth.authenticated) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 })
  }
  try {
    const { id } = await context.params
    const storage = getStorage()
    const rec = storage.libraries.get(id)
    if (!rec) {
      return NextResponse.json({ error: `Library "${id}" not found` }, { status: 404 })
    }
    const svc = new GitLibraryService(storage)
    const ref = request.nextUrl.searchParams.get('ref') || undefined
    const manifest = svc.readManifest(id, ref)
    const components = svc.listComponents(id, ref)
    const gitStatus = getLibraryGitStatus(rec.local_path)

    // Find local stored models that reference this library
    const dependents: Array<{ modelId: string; modelName: string; components: string[] }> = []
    for (const m of storage.models.list()) {
      try {
        const raw = fs.readFileSync(storage.models.modelFilePath(m), 'utf8')
        if (!raw.includes(id)) continue
        const doc = parseModelDocument(raw, m.name)
        const refs = collectExternalRefs((doc.data as any).sheets || []).filter(
          r => r.kind === 'library' && r.libraryId === id
        )
        if (refs.length > 0) {
          dependents.push({
            modelId: m.id,
            modelName: m.name,
            components: [
              ...new Set(
                refs.map(r => (r.kind === 'library' ? `${r.componentId}@${r.ref}` : ''))
              ),
            ],
          })
        }
      } catch {
        // ignore unreadable model
      }
    }

    return NextResponse.json({
      library: {
        ...rec,
        visible: rec.visible === 1,
        live_override: rec.live_override === 1,
        gitStatus,
      },
      manifest,
      components,
      dependents,
    })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await authenticateRequest(request)
  if (!auth.authenticated) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 })
  }
  try {
    const { id } = await context.params
    const body = await request.json()
    const updated = getStorage().libraries.updateFlags(id, {
      ...(typeof body.visible === 'boolean' ? { visible: body.visible } : {}),
      ...(typeof body.live_override === 'boolean' ? { live_override: body.live_override } : {}),
      ...(typeof body.liveOverride === 'boolean' ? { live_override: body.liveOverride } : {}),
      ...(body.default_ref !== undefined ? { default_ref: body.default_ref } : {}),
    })
    if (!updated) {
      return NextResponse.json({ error: `Library "${id}" not found` }, { status: 404 })
    }
    return NextResponse.json({
      library: {
        ...updated,
        visible: updated.visible === 1,
        live_override: updated.live_override === 1,
      },
    })
  } catch (err) {
    return errorResponse(err)
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await authenticateRequest(request)
  if (!auth.authenticated) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 })
  }
  try {
    const { id } = await context.params
    const storage = getStorage()
    dismissAutoLibrary(storage, id)
    new GitLibraryService(storage).removeLibrary(id)
    return NextResponse.json({ deleted: true, id })
  } catch (err) {
    return errorResponse(err)
  }
}
