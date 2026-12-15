// app/api/libraries/[id]/fetch/route.ts
// POST /api/libraries/[id]/fetch — git fetch --tags on a library

import { NextRequest, NextResponse } from 'next/server'
import { authenticateRequest } from '@/lib/apiAuthMiddleware'
import { getStorage } from '@/lib/server/storage'
import { GitLibraryService, LibraryServiceError } from '@/lib/server/libraries/GitLibraryService'

export const runtime = 'nodejs'

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await authenticateRequest(request)
  if (!auth.authenticated) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 })
  }
  try {
    const { id } = await context.params
    const res = new GitLibraryService(getStorage()).fetchLibrary(id)
    return NextResponse.json({
      library: {
        ...res.record,
        visible: res.record.visible === 1,
        live_override: res.record.live_override === 1,
        gitStatus: res.gitStatus,
      },
    })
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
