/**
 * @jest-environment node
 */
/**
 * Tests for /api/tokens, /api/tokens/[id], and ApiTokenService
 */

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { NextRequest } from 'next/server'
import { GET as listTokens, POST as createToken } from '@/app/api/tokens/route'
import { GET as getToken, DELETE as deleteToken } from '@/app/api/tokens/[id]/route'
import { ApiTokenService } from '@/lib/apiTokenService'
import { getStorage, resetStorage } from '@/lib/server/storage'
import { SESSION_COOKIE, sessionCookieValue } from '@/lib/server/session'

describe('/api/tokens & ApiTokenService', () => {
  let prevHome: string | undefined
  let obliqHome: string
  let cookieHeader: string

  beforeAll(() => {
    prevHome = process.env.OBLIQ_HOME
    obliqHome = fs.mkdtempSync(path.join(os.tmpdir(), 'obliq-tokens-api-'))
    process.env.OBLIQ_HOME = obliqHome
    resetStorage()
    cookieHeader = `${SESSION_COOKIE}=${sessionCookieValue()}`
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

  function authedRequest(
    url: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {}
  ): NextRequest {
    return new NextRequest(url, {
      ...init,
      headers: {
        Cookie: cookieHeader,
        ...init.headers
      }
    })
  }

  describe('ApiTokenService helpers', () => {
    it('creates valid 128-hex tokens with deterministic SHA-256 hashes', () => {
      const { token, tokenHash } = ApiTokenService.createToken()
      expect(token).toMatch(/^[0-9a-f]{128}$/)
      expect(tokenHash).toMatch(/^[0-9a-f]{64}$/)
      expect(ApiTokenService.isValidTokenFormat(token)).toBe(true)
      expect(ApiTokenService.hashToken(token)).toBe(tokenHash)
      expect(ApiTokenService.isValidTokenFormat('not-a-token')).toBe(false)
    })

    it('detects expired vs active expiry timestamps', () => {
      const past = new Date(Date.now() - 60_000).toISOString()
      const future = new Date(Date.now() + 60_000).toISOString()

      expect(ApiTokenService.isTokenExpired(null)).toBe(false)
      expect(ApiTokenService.isTokenExpired(future)).toBe(false)
      expect(ApiTokenService.isTokenExpired(past)).toBe(true)
    })
  })

  describe('Route handlers', () => {
    it('rejects unauthenticated GET and POST with 401', async () => {
      const resGet = await listTokens(new NextRequest('http://localhost:3000/api/tokens'))
      expect(resGet.status).toBe(401)

      const resPost = await createToken(
        new NextRequest('http://localhost:3000/api/tokens', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'unauth' })
        })
      )
      expect(resPost.status).toBe(401)
    })

    it('creates a token, omits raw token and hash from list/get, rejects duplicate names, and deletes cleanly', async () => {
      const createRes = await createToken(
        authedRequest('http://localhost:3000/api/tokens', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'CI Automation', expiresInDays: 30 })
        })
      )
      expect(createRes.status).toBe(201)
      const created = await createRes.json()
      expect(created.id).toBeDefined()
      expect(created.name).toBe('CI Automation')
      expect(created.token).toMatch(/^[0-9a-f]{128}$/)
      expect(created.expiresInDays).toBe(30)
      expect(created.expires_at).toBeTruthy()

      // Duplicate name -> 409
      const dupRes = await createToken(
        authedRequest('http://localhost:3000/api/tokens', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'CI Automation', expiresInDays: null })
        })
      )
      expect(dupRes.status).toBe(409)

      // List tokens -> raw token and token_hash must not be exposed
      const listRes = await listTokens(authedRequest('http://localhost:3000/api/tokens'))
      expect(listRes.status).toBe(200)
      const listed = await listRes.json()
      expect(listed.count).toBeGreaterThanOrEqual(1)
      const found = listed.tokens.find((t: any) => t.id === created.id)
      expect(found).toBeDefined()
      expect(found.token).toBeUndefined()
      expect(found.token_hash).toBeUndefined()
      expect(found.isExpired).toBe(false)
      expect(found.expiresInDays).toBeGreaterThanOrEqual(29)

      // GET /api/tokens/[id]
      const getRes = await getToken(
        authedRequest(`http://localhost:3000/api/tokens/${created.id}`),
        { params: Promise.resolve({ id: created.id }) }
      )
      expect(getRes.status).toBe(200)
      const single = await getRes.json()
      expect(single.id).toBe(created.id)
      expect(single.token).toBeUndefined()

      // DELETE /api/tokens/[id]
      const delRes = await deleteToken(
        authedRequest(`http://localhost:3000/api/tokens/${created.id}`, { method: 'DELETE' }),
        { params: Promise.resolve({ id: created.id }) }
      )
      expect(delRes.status).toBe(200)

      // Subsequent GET -> 404
      const missingRes = await getToken(
        authedRequest(`http://localhost:3000/api/tokens/${created.id}`),
        { params: Promise.resolve({ id: created.id }) }
      )
      expect(missingRes.status).toBe(404)
      expect(getStorage().tokens.get(created.id)).toBeNull()
    })

    it('validates bad JSON, missing name, invalid expiry, and malformed token IDs', async () => {
      const badJson = await createToken(
        authedRequest('http://localhost:3000/api/tokens', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{bad'
        })
      )
      expect(badJson.status).toBe(400)

      const missingName = await createToken(
        authedRequest('http://localhost:3000/api/tokens', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        })
      )
      expect(missingName.status).toBe(400)

      const badExpiry = await createToken(
        authedRequest('http://localhost:3000/api/tokens', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'BadExpiry', expiresInDays: 7 })
        })
      )
      expect(badExpiry.status).toBe(400)

      const badIdGet = await getToken(
        authedRequest('http://localhost:3000/api/tokens/not-a-uuid'),
        { params: Promise.resolve({ id: 'not-a-uuid' }) }
      )
      expect(badIdGet.status).toBe(400)

      const badIdDel = await deleteToken(
        authedRequest('http://localhost:3000/api/tokens/not-a-uuid', { method: 'DELETE' }),
        { params: Promise.resolve({ id: 'not-a-uuid' }) }
      )
      expect(badIdDel.status).toBe(400)
    })
  })
})
