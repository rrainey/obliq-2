/**
 * @jest-environment node
 */
/**
 * Tests for DNS-rebinding Host-header guard in src/middleware.ts
 */

import { NextRequest } from 'next/server'
import { middleware } from '@/middleware'

function requestWithHost(host?: string): NextRequest {
  const headers: Record<string, string> = {}
  if (host !== undefined) {
    headers.host = host
  }
  return new NextRequest('http://127.0.0.1:3000/api/models', { headers })
}

describe('middleware Host guard', () => {
  const originalAllowed = process.env.OBLIQ_ALLOWED_HOSTS

  afterEach(() => {
    if (originalAllowed === undefined) {
      delete process.env.OBLIQ_ALLOWED_HOSTS
    } else {
      process.env.OBLIQ_ALLOWED_HOSTS = originalAllowed
    }
  })

  it.each([
    'localhost',
    'localhost:3000',
    'LOCALHOST:3000',
    '127.0.0.1',
    '127.0.0.1:3000',
    '[::1]',
    '[::1]:3000'
  ])('allows loopback Host header %s', host => {
    const res = middleware(requestWithHost(host))
    expect(res.status).not.toBe(403)
  })

  it.each([
    'evil.example.com',
    'evil.example.com:3000',
    'localhost.evil.com',
    '127.0.0.1.evil.com',
    '192.168.1.50:3000'
  ])('rejects non-loopback Host header %s with 403', host => {
    const res = middleware(requestWithHost(host))
    expect(res.status).toBe(403)
  })

  it('allows explicitly configured OBLIQ_ALLOWED_HOSTS entries (case-insensitive, port-stripped)', () => {
    process.env.OBLIQ_ALLOWED_HOSTS = 'devbox.local, 10.0.0.5 '

    expect(middleware(requestWithHost('devbox.local:3000')).status).not.toBe(403)
    expect(middleware(requestWithHost('DEVBOX.LOCAL')).status).not.toBe(403)
    expect(middleware(requestWithHost('10.0.0.5:8080')).status).not.toBe(403)
    expect(middleware(requestWithHost('other.local:3000')).status).toBe(403)
  })
})
