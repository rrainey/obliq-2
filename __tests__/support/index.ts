// __tests__/support/index.ts
// Test support utilities for in-process API integration tests

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getStorage, resetStorage } from '@/lib/server/storage';
import { ApiTokenService } from '@/lib/apiTokenService';
import { TestApiClient } from './api-client';
import type { ApiResponse, CreateModelResponse, BlockResponse, ConnectionResponse } from './api-client';

export { TestApiClient };
export type { ApiResponse, CreateModelResponse, BlockResponse, ConnectionResponse };

export interface InProcessApiTestEnv {
  client: TestApiClient;
  token: string;
  obliqHome: string;
  cleanup: () => void;
}

/**
 * Set up an isolated temporary $OBLIQ_HOME store and an authenticated
 * in-process TestApiClient backed by a freshly minted API token.
 */
export function setupInProcessApiTest(prefix: string = 'obliq-api-test-'): InProcessApiTestEnv {
  const prevHome = process.env.OBLIQ_HOME;
  const obliqHome = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.OBLIQ_HOME = obliqHome;
  resetStorage();

  const { token, tokenHash } = ApiTokenService.createToken();
  getStorage().tokens.create({
    name: `test-token-${Date.now()}`,
    tokenHash,
    expiresAt: null
  });

  const client = new TestApiClient(token);

  const cleanup = () => {
    resetStorage();
    if (prevHome === undefined) {
      delete process.env.OBLIQ_HOME;
    } else {
      process.env.OBLIQ_HOME = prevHome;
    }
    fs.rmSync(obliqHome, { recursive: true, force: true });
  };

  return { client, token, obliqHome, cleanup };
}

/**
 * Create a test client with an invalid 128-hex token.
 */
export function createInvalidTokenClient(): TestApiClient {
  return new TestApiClient('0'.repeat(128));
}

/**
 * Create a test client with a malformed token.
 */
export function createMalformedTokenClient(): TestApiClient {
  return new TestApiClient('invalid-token-format');
}

/**
 * Generate a unique test model name.
 */
export function uniqueModelName(prefix: string = 'Test'): string {
  const timestamp = Date.now();
  const random = Math.random().toString(36).substring(2, 8);
  return `${prefix}_${timestamp}_${random}`;
}
