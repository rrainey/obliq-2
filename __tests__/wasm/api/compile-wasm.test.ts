/**
 * @jest-environment node
 */
/**
 * Integration tests for the WASM compilation API routes:
 * - POST /api/compile-wasm
 * - POST /api/compile-wasm-stream (SSE)
 *
 * Authentication, validation, 404 lookup, and cache-hit tests run
 * hermetically against an isolated temp $OBLIQ_HOME without Docker.
 * Full Emscripten compilation tests run automatically when Docker has the
 * `obliq-emscripten:latest` image available.
 */

import { execSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { NextRequest } from 'next/server'
import { POST as compilePost } from '@/app/api/compile-wasm/route'
import { POST as streamPost } from '@/app/api/compile-wasm-stream/route'
import { getStorage, resetStorage, type ModelData } from '@/lib/server/storage'
import { SESSION_COOKIE, sessionCookieValue } from '@/lib/server/session'
import { FileCacheManager, generateCacheKey, hashModel } from '@/lib/wasm/cache'

const DOCKER_IMAGE = 'obliq-emscripten:latest'

function hasEmscriptenImage(): boolean {
  try {
    execSync(`docker image inspect ${DOCKER_IMAGE}`, { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function buildSimpleModelData(): ModelData {
  return {
    version: '2.1',
    metadata: {
      created: new Date().toISOString(),
      description: 'Simple WASM API test model'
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
            parameters: { portName: 'u', dataType: 'double', defaultValue: 1.0 }
          },
          {
            id: 'scale1',
            type: 'scale',
            name: 'Gain2',
            position: { x: 250, y: 100 },
            parameters: { gain: 2.0 }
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
          {
            id: 'w1',
            sourceBlockId: 'in1',
            sourcePortIndex: 0,
            targetBlockId: 'scale1',
            targetPortIndex: 0
          },
          {
            id: 'w2',
            sourceBlockId: 'scale1',
            sourcePortIndex: 0,
            targetBlockId: 'out1',
            targetPortIndex: 0
          }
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

function parseSseEvents(text: string): Array<{ event: string; data: any }> {
  const events: Array<{ event: string; data: any }> = []
  const chunks = text.split('\n\n').filter(c => c.trim().length > 0)
  for (const chunk of chunks) {
    let eventName = 'message'
    let dataStr = ''
    for (const line of chunk.split('\n')) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim()
      } else if (line.startsWith('data:')) {
        dataStr += line.slice(5).trim()
      }
    }
    if (dataStr) {
      events.push({ event: eventName, data: JSON.parse(dataStr) })
    }
  }
  return events
}

describe('WASM Compilation API', () => {
  let prevHome: string | undefined
  let obliqHome: string
  let cookieHeader: string
  let testModelId: string
  let testModelData: ModelData

  beforeAll(() => {
    prevHome = process.env.OBLIQ_HOME
    obliqHome = fs.mkdtempSync(path.join(os.tmpdir(), 'obliq-wasm-api-'))
    process.env.OBLIQ_HOME = obliqHome
    resetStorage()

    cookieHeader = `${SESSION_COOKIE}=${sessionCookieValue()}`

    testModelData = buildSimpleModelData()
    const created = getStorage().models.create({
      name: 'Wasm Api Test Model',
      data: testModelData
    })
    testModelId = created.id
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

  function createRequest(
    endpoint: string,
    body: unknown,
    authenticated = true
  ): NextRequest {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    }
    if (authenticated) {
      headers.Cookie = cookieHeader
    }
    return new NextRequest(`http://localhost:3000${endpoint}`, {
      method: 'POST',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body)
    })
  }

  describe('POST /api/compile-wasm', () => {
    it('should reject unauthenticated requests with 401', async () => {
      const request = createRequest('/api/compile-wasm', { modelId: testModelId }, false)
      const response = await compilePost(request)
      expect(response.status).toBe(401)
    })

    it('should reject request without modelId', async () => {
      const request = createRequest('/api/compile-wasm', {})
      const response = await compilePost(request)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toContain('modelId')
    })

    it('should reject invalid modelId format', async () => {
      const request = createRequest('/api/compile-wasm', { modelId: 'not-a-uuid' })
      const response = await compilePost(request)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toContain('Invalid model ID format')
    })

    it('should reject invalid optimization level', async () => {
      const request = createRequest('/api/compile-wasm', {
        modelId: '550e8400-e29b-41d4-a716-446655440000',
        optimizationLevel: 'O4'
      })
      const response = await compilePost(request)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toContain('optimization level')
    })

    it('should reject invalid JSON', async () => {
      const request = createRequest('/api/compile-wasm', 'not valid json')
      const response = await compilePost(request)
      const data = await response.json()

      expect(response.status).toBe(400)
      expect(data.error).toContain('Invalid JSON')
    })

    it('should return 404 for non-existent model', async () => {
      const request = createRequest('/api/compile-wasm', {
        modelId: '550e8400-e29b-41d4-a716-446655440000'
      })
      const response = await compilePost(request)
      const data = await response.json()

      expect(response.status).toBe(404)
      expect(data.error.toLowerCase()).toContain('not found')
    })

    it('should serve a pre-populated cache entry without invoking Docker', async () => {
      const cacheManager = new FileCacheManager()
      const cacheKey = generateCacheKey(
        testModelId,
        { sheets: testModelData.sheets, parameters: [] },
        { optimizationLevel: 'O1', includeDebugInfo: false, integrationAlgorithm: 'rk4' }
      )
      const fakeWasm = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
      const fakeJs = Buffer.from('function createModule() { return {}; }', 'utf8')

      await cacheManager.store(cacheKey, testModelId, fakeWasm, fakeJs, {
        modelHash: hashModel({ sheets: testModelData.sheets, parameters: [] }),
        compilationTime: 42,
        optimizationLevel: 'O1',
        wasmSize: fakeWasm.length,
        jsSize: fakeJs.length,
        blockCount: 3
      })

      const request = createRequest('/api/compile-wasm', {
        modelId: testModelId,
        optimizationLevel: 'O1'
      })
      const response = await compilePost(request)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.wasmData).toBe(fakeWasm.toString('base64'))
      expect(data.jsData).toBe(fakeJs.toString('base64'))
      expect(data.metadata.cacheHit).toBe(true)
      expect(data.metadata.cacheKey).toBe(cacheKey)
      expect(data.metadata.optimizationLevel).toBe('O1')
      expect(data.metadata.modelName).toBe('Wasm Api Test Model')
      expect(data.metadata.version).toBeGreaterThanOrEqual(0)
      // Legacy cache entry without stored port maps still gets derived inputMap/outputMap
      expect(data.metadata.inputMap).toEqual([['u', 0]])
      expect(data.metadata.outputMap).toEqual([['y', 0]])
    })

    it('should return stored inputMap, outputMap, and version on a cache hit', async () => {
      const cacheManager = new FileCacheManager()
      const cacheKey = generateCacheKey(
        testModelId,
        { sheets: testModelData.sheets, parameters: [] },
        { optimizationLevel: 'O3', includeDebugInfo: false, integrationAlgorithm: 'rk4' }
      )
      const fakeWasm = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
      const fakeJs = Buffer.from('function createModule() { return {}; }', 'utf8')

      await cacheManager.store(cacheKey, testModelId, fakeWasm, fakeJs, {
        modelHash: hashModel({ sheets: testModelData.sheets, parameters: [] }),
        compilationTime: 17,
        optimizationLevel: 'O3',
        wasmSize: fakeWasm.length,
        jsSize: fakeJs.length,
        blockCount: 3,
        inputMap: [['u', 0]],
        outputMap: [['y', 0]]
      })

      const request = createRequest('/api/compile-wasm', {
        modelId: testModelId,
        optimizationLevel: 'O3'
      })
      const response = await compilePost(request)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.metadata.cacheHit).toBe(true)
      expect(data.metadata.version).toBeGreaterThanOrEqual(0)
      expect(data.metadata.inputMap).toEqual([['u', 0]])
      expect(data.metadata.outputMap).toEqual([['y', 0]])
    })
  })

  describe('POST /api/compile-wasm-stream (SSE)', () => {
    it('should reject unauthenticated requests with 401', async () => {
      const request = createRequest('/api/compile-wasm-stream', { modelId: testModelId }, false)
      const response = await streamPost(request)
      expect(response.status).toBe(401)
    })

    it('should emit an SSE error event for invalid JSON', async () => {
      const request = createRequest('/api/compile-wasm-stream', '{bad json')
      const response = await streamPost(request)
      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Type')).toContain('text/event-stream')

      const events = parseSseEvents(await response.text())
      expect(events.some(e => e.event === 'error' && /Invalid JSON/i.test(e.data.error))).toBe(true)
    })

    it('should emit an SSE error event for invalid optimization level', async () => {
      const request = createRequest('/api/compile-wasm-stream', {
        modelId: testModelId,
        optimizationLevel: 'O9'
      })
      const response = await streamPost(request)
      const events = parseSseEvents(await response.text())

      expect(events.some(e => e.event === 'error' && /optimization level/i.test(e.data.error))).toBe(true)
    })

    it('should stream progress and complete events on a cache hit', async () => {
      const request = createRequest('/api/compile-wasm-stream', {
        modelId: testModelId,
        optimizationLevel: 'O1'
      })
      const response = await streamPost(request)
      expect(response.status).toBe(200)

      const events = parseSseEvents(await response.text())
      const progressEvents = events.filter(e => e.event === 'progress')
      const completeEvent = events.find(e => e.event === 'complete')

      expect(progressEvents.length).toBeGreaterThanOrEqual(1)
      expect(completeEvent).toBeDefined()
      expect(completeEvent!.data.metadata.cacheHit).toBe(true)
      expect(completeEvent!.data.metadata.version).toBeGreaterThanOrEqual(0)
      expect(completeEvent!.data.metadata.inputMap).toEqual([['u', 0]])
      expect(completeEvent!.data.metadata.outputMap).toEqual([['y', 0]])
      expect(typeof completeEvent!.data.wasmData).toBe('string')
      expect(typeof completeEvent!.data.jsData).toBe('string')
    })
  })

  const describeDocker = hasEmscriptenImage() ? describe : describe.skip

  describeDocker('Docker Emscripten Compilation', () => {
    it('should compile a model with O0 and hit cache on the second request', async () => {
      const response1 = await compilePost(
        createRequest('/api/compile-wasm', {
          modelId: testModelId,
          optimizationLevel: 'O0',
          noCache: true
        })
      )
      const data1 = await response1.json()

      expect(response1.status).toBe(200)
      expect(data1.metadata.cacheHit).toBe(false)
      expect(data1.metadata.optimizationLevel).toBe('O0')
      expect(data1.metadata.wasmSize).toBeGreaterThan(0)
      expect(data1.metadata.jsSize).toBeGreaterThan(0)
      expect(Array.isArray(data1.metadata.inputMap)).toBe(true)
      expect(Array.isArray(data1.metadata.outputMap)).toBe(true)
      expect(Buffer.from(data1.wasmData, 'base64').subarray(0, 4)).toEqual(
        Buffer.from([0x00, 0x61, 0x73, 0x6d])
      )

      const response2 = await compilePost(
        createRequest('/api/compile-wasm', {
          modelId: testModelId,
          optimizationLevel: 'O0'
        })
      )
      const data2 = await response2.json()

      expect(response2.status).toBe(200)
      expect(data2.metadata.cacheHit).toBe(true)
      expect(data2.wasmData).toBe(data1.wasmData)
      expect(data2.jsData).toBe(data1.jsData)
      expect(data2.metadata.version).toBe(data1.metadata.version)
      expect(data2.metadata.inputMap).toEqual(data1.metadata.inputMap)
      expect(data2.metadata.outputMap).toEqual(data1.metadata.outputMap)
    }, 60000)
  })
})
