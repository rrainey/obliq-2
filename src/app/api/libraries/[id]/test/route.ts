// app/api/libraries/[id]/test/route.ts
// POST /api/libraries/[id]/test — run native modelTestRunner tests for one component,
// one test bench, or the entire library. Also supports action: "openBench" to link a
// component test bench into the local model store so the user can open it in the WASM editor.

import { NextRequest, NextResponse } from 'next/server'
import * as fs from 'fs'
import * as path from 'path'
import { authenticateRequest } from '@/lib/apiAuthMiddleware'
import { getStorage, parseModelDocument } from '@/lib/server/storage'
import {
  createComponentLoader,
  GitLibraryService,
  LibraryServiceError
} from '@/lib/server/libraries/GitLibraryService'
import { expandExternalReferences } from '@/lib/externalReferences'
import { storageModelLoader } from '@/lib/server/modelReferenceLoader'
import { runModelTests, type ModelTestReport } from '@/lib/testing/modelTestRunner'

export const runtime = 'nodejs'

export interface LibraryTestEntryReport {
  libraryId: string
  componentId: string
  testId: string
  testName: string
  filePath: string
  report: ModelTestReport
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await authenticateRequest(request)
  if (!auth.authenticated) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 })
  }
  try {
    const { id: libraryId } = await context.params
    const body = await request.json().catch(() => ({}))
    const storage = getStorage()
    const svc = new GitLibraryService(storage)
    const rec = storage.libraries.get(libraryId)
    if (!rec) {
      return NextResponse.json({ error: `Library "${libraryId}" not found` }, { status: 404 })
    }

    // Convenience action: link a component test bench file so the user can open it in /models/[id]
    if (body?.action === 'openBench' && typeof body.filePath === 'string') {
      const absTarget = path.resolve(body.filePath)
      const absLib = path.resolve(rec.local_path)
      if (!absTarget.startsWith(absLib + path.sep)) {
        return NextResponse.json({ error: 'Test bench path escapes library root' }, { status: 400 })
      }
      const linked = storage.models.link(absTarget, {
        name: typeof body.name === 'string' ? body.name : undefined,
      })
      return NextResponse.json({ modelId: linked.id, name: linked.name })
    }

    const componentId = typeof body?.componentId === 'string' && body.componentId ? body.componentId : undefined
    const testId = typeof body?.testId === 'string' && body.testId ? body.testId : undefined
    const timeoutMs =
      typeof body?.timeoutMs === 'number' && body.timeoutMs > 0
        ? Math.min(body.timeoutMs, 600_000)
        : 60_000

    let testFiles = svc.listComponentTestFiles(libraryId, componentId)
    if (testId) {
      testFiles = testFiles.filter(t => t.testId === testId)
    }

    const compLoader = createComponentLoader({ storage, libraryPaths: [rec.local_path] })
    const modLoader = storageModelLoader(storage)
    const liveLibs = new Set(storage.libraries.liveOverrideLibraryIds())
    // Always test against the live local working tree when testing a local library
    if (rec.source_kind === 'local') liveLibs.add(libraryId)

    const results: LibraryTestEntryReport[] = []
    for (const tf of testFiles) {
      let report: ModelTestReport
      try {
        const raw = fs.readFileSync(tf.filePath, 'utf8')
        const parsed = parseModelDocument(raw, tf.name)
        const expanded = expandExternalReferences(
          parsed.data as any,
          {
            loadComponent: compLoader,
            loadModel: modLoader,
            liveOverrideLibraries: liveLibs,
          },
          { rootName: tf.name }
        )
        report = runModelTests(
          {
            name: `${tf.componentId}_${tf.testId}`,
            file: tf.filePath,
            data: expanded.data as any,
          },
          { timeoutMs }
        )
      } catch (err: any) {
        report = {
          name: `${tf.componentId}_${tf.testId}`,
          file: tf.filePath,
          status: 'error',
          error: err?.message || String(err),
          asserts: [],
          stoppedBy: null,
          steps: 0,
          stepsRun: 0,
          timeStep: 0,
          duration: 0,
          integrationAlgorithm: 'rk4',
          warnings: [],
          elapsedMs: 0,
        }
      }
      results.push({
        libraryId: tf.libraryId,
        componentId: tf.componentId,
        testId: tf.testId,
        testName: tf.name,
        filePath: tf.filePath,
        report,
      })
    }

    const passed = results.filter(r => r.report.status === 'passed').length
    const failed = results.filter(r => r.report.status === 'failed').length
    const errors = results.filter(r => r.report.status === 'error').length
    const noTests = results.filter(r => r.report.status === 'no_tests').length

    return NextResponse.json({
      libraryId,
      componentId: componentId ?? null,
      summary: { total: results.length, passed, failed, errors, noTests },
      results,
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
