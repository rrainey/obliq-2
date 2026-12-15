// app/api/libraries/[id]/components/[cid]/updates/route.ts
// GET /api/libraries/[id]/components/[cid]/updates?fromCommit=<sha>&targetRef=<ref>

import { NextRequest, NextResponse } from 'next/server'
import { authenticateRequest } from '@/lib/apiAuthMiddleware'
import { getStorage } from '@/lib/server/storage'
import { GitLibraryService, LibraryServiceError } from '@/lib/server/libraries/GitLibraryService'

export const runtime = 'nodejs'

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
    const fromCommit = request.nextUrl.searchParams.get('fromCommit') || ''
    const targetRef = request.nextUrl.searchParams.get('targetRef') || 'HEAD'
    const diff = new GitLibraryService(getStorage()).checkComponentUpdates(
      id,
      cid,
      fromCommit,
      targetRef
    )
    return NextResponse.json({ diff })
  } catch (err) {
    if (err instanceof LibraryServiceError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    )
  }
}
