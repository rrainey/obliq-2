// app/api/libraries/catalogs/route.ts
// GET    /api/libraries/catalogs — list catalog sources + optional entries
// POST   /api/libraries/catalogs — add a catalog JSON URL or local file path
// DELETE /api/libraries/catalogs?id=<id> — remove a catalog source

import { NextRequest, NextResponse } from 'next/server'
import { authenticateRequest } from '@/lib/apiAuthMiddleware'
import { getStorage } from '@/lib/server/storage'
import { GitLibraryService } from '@/lib/server/libraries/GitLibraryService'

export const runtime = 'nodejs'

export async function GET(request: NextRequest): Promise<NextResponse> {
  const auth = await authenticateRequest(request)
  if (!auth.authenticated) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 })
  }
  const storage = getStorage()
  const sources = storage.libraries.listCatalogs()
  const includeEntries = request.nextUrl.searchParams.get('includeEntries') === '1'
  const entries = includeEntries
    ? await new GitLibraryService(storage).fetchCatalogEntries()
    : undefined
  return NextResponse.json({
    catalogs: sources,
    ...(entries !== undefined ? { entries } : {}),
  })
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const auth = await authenticateRequest(request)
  if (!auth.authenticated) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 })
  }
  const body = await request.json()
  if (!body?.url || typeof body.url !== 'string') {
    return NextResponse.json({ error: 'url is required' }, { status: 400 })
  }
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : body.url
  const created = getStorage().libraries.addCatalog(name, body.url)
  return NextResponse.json({ catalog: created }, { status: 201 })
}

export async function DELETE(request: NextRequest): Promise<NextResponse> {
  const auth = await authenticateRequest(request)
  if (!auth.authenticated) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 })
  }
  const id = request.nextUrl.searchParams.get('id')
  if (!id) {
    return NextResponse.json({ error: 'id query parameter is required' }, { status: 400 })
  }
  const deleted = getStorage().libraries.deleteCatalog(id)
  if (!deleted) {
    return NextResponse.json({ error: 'Catalog source not found' }, { status: 404 })
  }
  return NextResponse.json({ deleted: true, id })
}
