/**
 * @jest-environment node
 */
// __tests__/integration/api/security-api.test.ts

import { getStorage } from '@/lib/server/storage';
import { ApiTokenService } from '@/lib/apiTokenService';
import { SESSION_COOKIE, sessionCookieValue } from '@/lib/server/session';
import {
  TestApiClient,
  InProcessApiTestEnv,
  setupInProcessApiTest,
  createInvalidTokenClient,
  createMalformedTokenClient,
  uniqueModelName
} from '../../support';

describe('Model Builder API Authentication Tests', () => {
  let env: InProcessApiTestEnv;
  let client: TestApiClient;
  let modelId: string;

  beforeAll(async () => {
    env = setupInProcessApiTest('obliq-security-api-');
    client = env.client;
    const created = await client.createModel(uniqueModelName('AuthTestModel'));
    expect(created.success).toBe(true);
    modelId = created.data.id;
  });

  afterAll(() => {
    env.cleanup();
  });

  it('rejects requests with no Authorization header or session cookie (401)', async () => {
    const anonClient = new TestApiClient(null);
    const result = await anonClient.getModel(modelId);

    expect(result.success).toBe(false);
    expect(result.status).toBe(401);
  });

  it('rejects requests with an unknown 128-hex API token (401)', async () => {
    const invalidClient = createInvalidTokenClient();
    const result = await invalidClient.getModel(modelId);

    expect(result.success).toBe(false);
    expect(result.status).toBe(401);
    expect(result.code).toBe('UNAUTHORIZED');
  });

  it('rejects requests with a malformed API token (401)', async () => {
    const malformedClient = createMalformedTokenClient();
    const result = await malformedClient.createModel('ShouldFail');

    expect(result.success).toBe(false);
    expect(result.status).toBe(401);
    expect(result.code).toBe('UNAUTHORIZED');
  });

  it('rejects an expired API token (401)', async () => {
    const { token, tokenHash } = ApiTokenService.createToken();
    getStorage().tokens.create({
      name: 'expired-token',
      tokenHash,
      expiresAt: new Date(Date.now() - 60_000).toISOString()
    });

    const expiredClient = new TestApiClient(token);
    const result = await expiredClient.getModel(modelId);

    expect(result.success).toBe(false);
    expect(result.status).toBe(401);
  });

  it('rejects invalid tokens across POST, PUT, and DELETE mutations', async () => {
    const invalidClient = createInvalidTokenClient();

    const postRes = await invalidClient.addBlock(modelId, 'main', 'scale');
    expect(postRes.success).toBe(false);
    expect(postRes.status).toBe(401);

    const putRes = await invalidClient.updateModelName(modelId, 'Hacked');
    expect(putRes.success).toBe(false);
    expect(putRes.status).toBe(401);

    const delRes = await invalidClient.deleteModel(modelId);
    expect(delRes.success).toBe(false);
    expect(delRes.status).toBe(401);
  });

  it('accepts a valid local browser session cookie', async () => {
    const cookieClient = new TestApiClient(null, undefined, {
      Cookie: `${SESSION_COOKIE}=${sessionCookieValue()}`
    });
    const result = await cookieClient.getModel(modelId);

    expect(result.success).toBe(true);
    expect(result.data.id).toBe(modelId);
  });

  it('rejects a tampered session cookie (401)', async () => {
    const badCookieClient = new TestApiClient(null, undefined, {
      Cookie: `${SESSION_COOKIE}=invalid-signature`
    });
    const result = await badCookieClient.getModel(modelId);

    expect(result.success).toBe(false);
    expect(result.status).toBe(401);
  });
});
