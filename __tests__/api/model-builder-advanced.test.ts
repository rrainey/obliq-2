/**
 * @jest-environment node
 */
/**
 * Advanced Model Builder API tests:
 * - batchOperations (happy path, transactional rollback, validation limits)
 * - Model-level parameters (listParameters, setParameter, deleteParameter)
 * - Checkpointing & optimistic concurrency 409 MODEL_CONFLICT
 * - Metrics actions (summary, hourly, export CSV, invalid)
 * - Rate limiter (checkRateLimit 429 threshold)
 */

import { NextRequest } from 'next/server'
import { GET } from '@/app/api/model-builder/route'
import { checkRateLimit, persistModelData } from '@/lib/api-support/auth'
import { getStorage } from '@/lib/server/storage'
import {
  InProcessApiTestEnv,
  setupInProcessApiTest,
  uniqueModelName
} from '../support'

describe('Model Builder API - Advanced Features', () => {
  let env: InProcessApiTestEnv
  let modelId: string

  beforeAll(async () => {
    env = setupInProcessApiTest('obliq-mb-adv-')
    const created = await env.client.createModel(uniqueModelName('AdvancedMB'))
    expect(created.success).toBe(true)
    modelId = created.data.id
  })

  afterAll(() => {
    env.cleanup()
  })

  describe('batchOperations', () => {
    it('executes a multi-step batch of addBlock and listBlocks operations', async () => {
      const res = await env.client.post({
        action: 'batchOperations',
        operations: [
          { id: 'op1', action: 'addBlock', modelId, sheetId: 'main', blockType: 'source', name: 'BatchSrc' },
          { id: 'op2', action: 'addBlock', modelId, sheetId: 'main', blockType: 'scale', name: 'BatchGain' },
          { id: 'op3', action: 'listBlocks', modelId, sheetId: 'main' }
        ]
      })

      expect(res.success).toBe(true)
      expect(res.data.successCount).toBe(3)
      expect(res.data.failureCount).toBe(0)
      expect(res.data.rolledBack).toBe(false)
      expect(res.data.results[2].data.blockCount).toBe(2)
    })

    it('rolls back earlier mutations when transactional=true and a later op fails', async () => {
      const before = await env.client.listBlocks(modelId, 'main')
      const countBefore = before.data.blockCount

      const res = await env.client.post({
        action: 'batchOperations',
        transactional: true,
        operations: [
          { id: 'ok1', action: 'addBlock', modelId, sheetId: 'main', blockType: 'source', name: 'WillRollback' },
          { id: 'fail2', action: 'addBlock', modelId, sheetId: 'nonexistent-sheet', blockType: 'source' }
        ]
      })

      expect(res.success).toBe(true)
      expect(res.data.rolledBack).toBe(true)
      expect(res.data.failureCount).toBe(1)
      expect(res.data.results).toEqual([])
      expect(res.data.errors).toHaveLength(1)

      const after = await env.client.listBlocks(modelId, 'main')
      expect(after.data.blockCount).toBe(countBefore)
      expect(after.data.blocks.some((b: any) => b.name === 'WillRollback')).toBe(false)
    })

    it('rejects empty operations and batches exceeding 50 operations', async () => {
      const emptyRes = await env.client.post({
        action: 'batchOperations',
        operations: []
      })
      expect(emptyRes.success).toBe(false)
      expect(emptyRes.code).toBe('EMPTY_OPERATIONS')

      const tooManyOps = Array.from({ length: 51 }, (_, i) => ({
        id: `op_${i}`,
        action: 'listSheets',
        modelId
      }))
      const tooManyRes = await env.client.post({
        action: 'batchOperations',
        operations: tooManyOps
      })
      expect(tooManyRes.success).toBe(false)
      expect(tooManyRes.code).toBe('TOO_MANY_OPERATIONS')
    })
  })

  describe('Model-level parameters', () => {
    it('sets, lists, updates, and deletes model-level parameters', async () => {
      const setRes = await env.client.post({
        action: 'setParameter',
        modelId,
        name: 'GRAVITY',
        signalType: 'double',
        value: 9.80665
      })
      expect(setRes.success).toBe(true)

      const listRes = await env.client.get('listParameters', { modelId })
      expect(listRes.success).toBe(true)
      const params = listRes.data.parameters
      expect(params.some((p: any) => p.name === 'GRAVITY' && p.value === 9.80665)).toBe(true)

      const updateRes = await env.client.post({
        action: 'setParameter',
        modelId,
        name: 'GRAVITY',
        signalType: 'double',
        value: 9.81
      })
      expect(updateRes.success).toBe(true)

      const delRes = await env.client.delete('deleteParameter', { modelId, name: 'GRAVITY' })
      expect(delRes.success).toBe(true)

      const listAfter = await env.client.get('listParameters', { modelId })
      expect(listAfter.data.parameters.some((p: any) => p.name === 'GRAVITY')).toBe(false)
    })
  })

  describe('Checkpointing and optimistic concurrency (409)', () => {
    it('creates a saved version snapshot only when checkpoint=true', async () => {
      const beforeRec = getStorage().models.require(modelId)
      const beforeVersion = beforeRec.latest_version

      const inPlace = await env.client.addBlock(modelId, 'main', 'source', { name: 'InPlaceSrc' })
      expect(inPlace.success).toBe(true)
      expect(getStorage().models.require(modelId).latest_version).toBe(beforeVersion)

      const checkpointed = await env.client.post({
        action: 'addBlock',
        modelId,
        sheetId: 'main',
        blockType: 'source',
        name: 'CheckpointedSrc',
        checkpoint: true
      })
      expect(checkpointed.success).toBe(true)
      expect(getStorage().models.require(modelId).latest_version).toBe(beforeVersion + 1)
    })

    it('returns 409 MODEL_CONFLICT when baseHash does not match current file hash', async () => {
      const storage = getStorage()
      const current = storage.models.readCurrent(modelId)
      const persisted = persistModelData(
        {
          request: new NextRequest('http://localhost:3000/api/model-builder', { method: 'POST' }),
          storage,
          userId: 'local',
          token: env.token,
          startTime: Date.now(),
          body: {}
        },
        modelId,
        current.data,
        '0'.repeat(64)
      )

      expect(persisted.ok).toBe(false)
      if (!persisted.ok) {
        expect(persisted.errorResponse.status).toBe(409)
        const json = await persisted.errorResponse.json()
        expect(json.code).toBe('MODEL_CONFLICT')
      }
    })
  })

  describe('Metrics endpoint', () => {
    it('serves summary, hourly, CSV export, and rejects unknown metricsAction', async () => {
      const headers = { Authorization: `Bearer ${env.token}` }

      const summaryRes = await GET(
        new NextRequest('http://localhost:3000/api/model-builder?metricsAction=summary', { headers })
      )
      expect(summaryRes.status).toBe(200)
      const summaryJson = await summaryRes.json()
      expect(summaryJson.success).toBe(true)
      expect(summaryJson.data).toBeDefined()

      const hourlyRes = await GET(
        new NextRequest('http://localhost:3000/api/model-builder?metricsAction=hourly&hours=6', { headers })
      )
      expect(hourlyRes.status).toBe(200)

      const csvRes = await GET(
        new NextRequest('http://localhost:3000/api/model-builder?metricsAction=export', { headers })
      )
      expect(csvRes.status).toBe(200)
      expect(csvRes.headers.get('Content-Type')).toContain('text/csv')
      const csvText = await csvRes.text()
      expect(csvText.length).toBeGreaterThan(0)

      const invalidRes = await GET(
        new NextRequest('http://localhost:3000/api/model-builder?metricsAction=bogus', { headers })
      )
      expect(invalidRes.status).toBe(400)
    })
  })

  describe('Rate limiting', () => {
    it('blocks requests after 1000 calls within a 1-minute window and reports retryAfter', () => {
      const syntheticToken = `rate-limit-test-${Date.now()}-${Math.random()}`
      for (let i = 0; i < 1000; i++) {
        expect(checkRateLimit(syntheticToken).allowed).toBe(true)
      }
      const blocked = checkRateLimit(syntheticToken)
      expect(blocked.allowed).toBe(false)
      expect(blocked.retryAfter).toBeGreaterThan(0)
    })
  })
})
