/**
 * @jest-environment node
 */
/**
 * Tests for POST /api/automations (listModels, validateModel, generateCode, error paths)
 */

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/automations/route'
import { getStorage, resetStorage, type ModelData } from '@/lib/server/storage'
import { ApiTokenService } from '@/lib/apiTokenService'

function buildValidModelData(): ModelData {
  return {
    version: '2.1',
    metadata: {
      created: new Date().toISOString(),
      description: 'Automations API test model'
    },
    sheets: [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          {
            id: 'in1',
            type: 'input_port',
            name: 'u',
            position: { x: 100, y: 100 },
            parameters: { portName: 'u', dataType: 'double', defaultValue: 0 }
          },
          {
            id: 'g1',
            type: 'scale',
            name: 'Gain',
            position: { x: 250, y: 100 },
            parameters: { gain: 3.0 }
          },
          {
            id: 'out1',
            type: 'output_port',
            name: 'y',
            position: { x: 400, y: 100 },
            parameters: { portName: 'y' }
          }
        ],
        connections: [
          { id: 'w1', sourceBlockId: 'in1', sourcePortIndex: 0, targetBlockId: 'g1', targetPortIndex: 0 },
          { id: 'w2', sourceBlockId: 'g1', sourcePortIndex: 0, targetBlockId: 'out1', targetPortIndex: 0 }
        ],
        extents: { width: 1000, height: 800 }
      }
    ],
    globalSettings: {
      simulationTimeStep: 0.01,
      simulationDuration: 1.0
    }
  }
}

describe('POST /api/automations', () => {
  let prevHome: string | undefined
  let obliqHome: string
  let token: string
  let modelId: string

  beforeAll(() => {
    prevHome = process.env.OBLIQ_HOME
    obliqHome = fs.mkdtempSync(path.join(os.tmpdir(), 'obliq-auto-api-'))
    process.env.OBLIQ_HOME = obliqHome
    resetStorage()

    const createdToken = ApiTokenService.createToken()
    token = createdToken.token
    getStorage().tokens.create({
      name: 'automation-test-token',
      tokenHash: createdToken.tokenHash,
      expiresAt: null
    })

    const model = getStorage().models.create({
      name: 'AutoGainModel',
      data: buildValidModelData()
    })
    modelId = model.id
  })

  afterAll(() => {
    resetStorage()
    if (prevHome === undefined) {
      delete process.env.OBLIQ_HOME
    } else {
      process.env.OBLIQ_HOME = prevHome
    }
    fs.rmSync(obliqHome, { recursive: true, force: true })
  })

  function postAutomation(body: unknown, auth = true): NextRequest {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (auth) headers.Authorization = `Bearer ${token}`
    return new NextRequest('http://localhost:3000/api/automations', {
      method: 'POST',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body)
    })
  }

  it('rejects unauthenticated requests with 401', async () => {
    const res = await POST(postAutomation({ action: 'listModels' }, false))
    expect(res.status).toBe(401)
  })

  it('lists models without requiring modelId', async () => {
    const res = await POST(postAutomation({ action: 'listModels' }))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.success).toBe(true)
    expect(json.action).toBe('listModels')
    expect(json.data.models.some((m: any) => m.id === modelId)).toBe(true)
  })

  it('validates a model and returns validation summary', async () => {
    const res = await POST(postAutomation({ action: 'validateModel', modelId }))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.success).toBe(true)
    expect(json.action).toBe('validateModel')
    expect(json.modelId).toBe(modelId)
    expect(json.data.validation.errors).toEqual([])
    expect(json.data.validation.totalBlocks).toBe(3)
    expect(json.data.validation.totalWires).toBe(2)
  })

  it('generates C header and source files for a valid model', async () => {
    const res = await POST(postAutomation({ action: 'generateCode', modelId }))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.success).toBe(true)
    expect(json.action).toBe('generateCode')
    expect(json.data.filesGenerated).toEqual(['AutoGainModel.h', 'AutoGainModel.c'])
    expect(json.data.summary.headerFile).toBe('AutoGainModel.h')
    expect(json.data.summary.sourceFile).toBe('AutoGainModel.c')
    expect(json.data.summary.blocksProcessed).toBeGreaterThanOrEqual(3)
  })

  it('returns 400 for invalid JSON, unknown action, missing modelId, and bad UUID', async () => {
    expect((await POST(postAutomation('{bad'))).status).toBe(400)
    expect((await POST(postAutomation({ action: 'bogusAction' }))).status).toBe(400)
    expect((await POST(postAutomation({ action: 'validateModel' }))).status).toBe(400)
    expect((await POST(postAutomation({ action: 'validateModel', modelId: 'bad-id' }))).status).toBe(400)
  })

  it('returns 404 for unknown modelId and unknown version', async () => {
    const missingModel = await POST(
      postAutomation({ action: 'validateModel', modelId: '550e8400-e29b-41d4-a716-446655440000' })
    )
    expect(missingModel.status).toBe(404)

    const missingVer = await POST(
      postAutomation({ action: 'validateModel', modelId, version: 999 })
    )
    expect(missingVer.status).toBe(404)
  })
})
