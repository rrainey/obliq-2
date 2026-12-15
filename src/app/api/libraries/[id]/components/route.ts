// app/api/libraries/[id]/components/route.ts
// GET  /api/libraries/[id]/components?ref=<tag|sha> — list components
// POST /api/libraries/[id]/components — create a new component (and optional starter test bench)

import { NextRequest, NextResponse } from 'next/server'
import * as fs from 'fs'
import * as path from 'path'
import { authenticateRequest } from '@/lib/apiAuthMiddleware'
import { getStorage } from '@/lib/server/storage'
import { writeFileAtomic } from '@/lib/server/storage/fileIO'
import {
  assertSafeId,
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
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await authenticateRequest(request)
  if (!auth.authenticated) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 })
  }
  try {
    const { id } = await context.params
    const ref = request.nextUrl.searchParams.get('ref') || undefined
    const components = new GitLibraryService(getStorage()).listComponents(id, ref)
    return NextResponse.json({ libraryId: id, components })
  } catch (err) {
    return errorResponse(err)
  }
}

function buildStarterTestBench(libraryId: string, doc: ComponentDocument): Record<string, unknown> {
  const blocks: any[] = []
  const connections: any[] = []
  let y = 60

  for (let i = 0; i < (doc.inputPortSpecs || []).length; i++) {
    const port = doc.inputPortSpecs[i]!
    const srcId = `tb_in_${i}`
    blocks.push({
      id: srcId,
      type: 'source',
      name: `Stim_${port.name}`,
      position: { x: 60, y },
      parameters: { signalType: 'constant', dataType: port.dataType || 'double', value: 1.0 },
    })
    connections.push({
      id: `tb_w_in_${i}`,
      sourceBlockId: srcId,
      sourcePortIndex: 0,
      targetBlockId: 'tb_dut',
      targetPortIndex: i,
      targetPortName: port.name,
    })
    y += 90
  }

  blocks.push({
    id: 'tb_dut',
    type: doc.blockType || 'subsystem',
    name: doc.name,
    position: { x: 300, y: 100 },
    parameters: {
      externalRef: {
        kind: 'library',
        libraryId,
        componentId: doc.id,
        ref: 'local',
      },
      codeGenStrategy: 'segregated_atomic',
      inputPorts: (doc.inputPortSpecs || []).map(p => p.name),
      outputPorts: (doc.outputPortSpecs || []).map(p => p.name),
      inputPortSpecs: doc.inputPortSpecs || [],
      outputPortSpecs: doc.outputPortSpecs || [],
      parameters: doc.parameters || [],
      sheets: [],
    },
  })

  if ((doc.outputPortSpecs || []).length > 0) {
    const firstOut = doc.outputPortSpecs[0]!
    blocks.push({
      id: 'tb_assert_0',
      type: 'assert',
      name: `Check_${firstOut.name}`,
      position: { x: 560, y: 100 },
      parameters: { mode: 'bounds', lower: -1e9, upper: 1e9, onFailure: 'continue' },
    })
    connections.push({
      id: 'tb_w_out_0',
      sourceBlockId: 'tb_dut',
      sourcePortIndex: 0,
      sourcePortName: firstOut.name,
      targetBlockId: 'tb_assert_0',
      targetPortIndex: 0,
    })
  }

  return {
    name: `${doc.name} Basic Test`,
    data: {
      version: '2.3',
      metadata: {
        created: new Date().toISOString(),
        description: `Starter test bench for ${libraryId}/${doc.id}.`,
      },
      globalSettings: {
        simulationTimeStep: 0.01,
        simulationDuration: 1.0,
        integrationAlgorithm: 'rk4',
        debugMath: false,
      },
      parameters: [],
      dataStores: [],
      sheets: [
        {
          id: 'main',
          name: 'Test Bench',
          blocks,
          connections,
          extents: { width: 1000, height: 700 },
        },
      ],
    },
  }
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
    const body = await request.json()
    const storage = getStorage()
    const svc = new GitLibraryService(storage)

    let doc: ComponentDocument
    if (body.document && typeof body.document === 'object') {
      doc = body.document as ComponentDocument
    } else {
      const cid = assertSafeId(String(body.id || ''), 'component id')
      const name = String(body.name || cid).trim()
      const inputPortSpecs = Array.isArray(body.inputPortSpecs) && body.inputPortSpecs.length > 0
        ? body.inputPortSpecs
        : [{ name: 'u', dataType: 'double' }]
      const outputPortSpecs = Array.isArray(body.outputPortSpecs) && body.outputPortSpecs.length > 0
        ? body.outputPortSpecs
        : [{ name: 'y', dataType: 'double' }]

      const innerBlocks: any[] = []
      const innerConnections: any[] = []
      inputPortSpecs.forEach((p: any, idx: number) => {
        innerBlocks.push({
          id: `in_${idx}`,
          type: 'input_port',
          name: p.name,
          position: { x: 80, y: 80 + idx * 80 },
          parameters: { portName: p.name, dataType: p.dataType || 'double', ...(p.defaultValue ? { defaultValue: p.defaultValue } : {}) },
        })
      })
      outputPortSpecs.forEach((p: any, idx: number) => {
        innerBlocks.push({
          id: `out_${idx}`,
          type: 'output_port',
          name: p.name,
          position: { x: 420, y: 80 + idx * 80 },
          parameters: { portName: p.name, dataType: p.dataType || 'double' },
        })
      })
      if (inputPortSpecs.length > 0 && outputPortSpecs.length > 0) {
        innerConnections.push({
          id: 'w_pass',
          sourceBlockId: 'in_0',
          sourcePortIndex: 0,
          targetBlockId: 'out_0',
          targetPortIndex: 0,
        })
      }

      doc = {
        schemaVersion: '1.0',
        id: cid,
        name,
        version: String(body.version || '0.1.0'),
        category: String(body.category || 'General'),
        icon: String(body.icon || '📦'),
        description: String(body.description || ''),
        minObliqVersion: '3.10.0',
        blockType: body.blockType === 'for_iterator_subsystem' ? 'for_iterator_subsystem' : 'subsystem',
        inputPortSpecs,
        outputPortSpecs,
        parameters: Array.isArray(body.parameters) ? body.parameters : [],
        dataStores: Array.isArray(body.dataStores) ? body.dataStores : [],
        sheets: Array.isArray(body.sheets) && body.sheets.length > 0
          ? body.sheets
          : [
              {
                id: `${cid}_main`,
                name: `${name} Main`,
                blocks: innerBlocks,
                connections: innerConnections,
                extents: { width: 800, height: 500 },
              },
            ],
        tests: [],
      }
    }

    // Optionally scaffold a starter test bench
    const createStarterTest = body.createStarterTest !== false
    if (createStarterTest && (!doc.tests || doc.tests.length === 0)) {
      doc = {
        ...doc,
        tests: [{ id: 'basic', name: `${doc.name} Basic Test`, path: 'tests/t01-basic.json' }],
      }
    }

    const resolved = svc.saveComponent(libraryId, doc, {
      readme: typeof body.readme === 'string' ? body.readme : undefined,
      tags: Array.isArray(body.tags) ? body.tags : undefined,
    })

    if (createStarterTest) {
      const rec = storage.libraries.get(libraryId)!
      const testPath = path.join(rec.local_path, 'components', doc.id, 'tests', 't01-basic.json')
      if (!fs.existsSync(testPath)) {
        const bench = buildStarterTestBench(libraryId, doc)
        writeFileAtomic(testPath, JSON.stringify(bench, null, 2) + '\n')
      }
    }

    return NextResponse.json({ component: resolved }, { status: 201 })
  } catch (err) {
    return errorResponse(err)
  }
}
