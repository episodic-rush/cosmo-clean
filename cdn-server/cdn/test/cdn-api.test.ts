import { describe, test, expect, beforeEach } from 'vitest';
import { signatureSha256Header } from '../src';
import { createClient, TestClient } from './helpers/client';

const organizationId = 'organizationId';
const federatedGraphId = 'federatedGraphId';

const client: TestClient = createClient();

// Storage-backed assertions need to seed blobs, which only the in-process
// target can do. Against a real CDN we keep the protocol-level checks.
const seeded = client.supportsSeeding ? describe : describe.skip;

let token: string;
let admissionToken: string;

beforeEach(async () => {
  client.reset();
  token = await client.signToken({ organizationId, federatedGraphId });
  admissionToken = await client.signToken({ organizationId, federatedGraphId, admission: true });
});

describe(`CDN API (${client.mode} mode)`, () => {
  describe('authentication', () => {
    const path = `/${organizationId}/${federatedGraphId}/operations/clientName/operation.json`;

    test('rejects a request without any credentials', async () => {
      const res = await client.request(path);
      expect(res.status).toBe(401);
      expect(await res.text()).toContain('No token provided');
    });

    test('rejects a token signed with the wrong secret', async () => {
      const forged = await client.signToken({ organizationId, federatedGraphId, admission: true });
      const res = await client.request(path, { token: forged });
      expect(res.status).toBe(401);
    });

    test('rejects a tampered token', async () => {
      const res = await client.request(path, { token: `${token.slice(0, -2)}xy` });
      expect(res.status).toBe(401);
    });

    test('rejects a non-Bearer authorization scheme', async () => {
      const res = await client.request(path, { headers: { Authorization: `Basic ${token}` } });
      expect(res.status).toBe(401);
      expect(await res.text()).toContain('Invalid token scheme');
    });

    test('rejects an expired token', async () => {
      const expired = await client.signToken({
        organizationId,
        federatedGraphId,
        expiresAt: Math.floor(Date.now() / 1000) - 60,
      });
      const res = await client.request(path, { token: expired });
      expect(res.status).toBe(401);
    });

    test('accepts a token passed via the token query parameter', async () => {
      const res = await client.request(`${path}?token=${token}`);
      // Authentication succeeded; the blob itself is absent.
      expect(res.status).toBe(404);
    });

    test('rejects a token whose organization does not match the path', async () => {
      const res = await client.request(`/other-org/${federatedGraphId}/operations/clientName/operation.json`, {
        token,
      });
      expect(res.status).toBe(400);
    });

    test('rejects a token whose federated graph does not match the path', async () => {
      const res = await client.request(`/${organizationId}/other-graph/operations/clientName/operation.json`, {
        token,
      });
      expect(res.status).toBe(400);
    });
  });

  describe('router config validation', () => {
    test('rejects an unsupported router compatibility version', async () => {
      const res = await client.request(`/${organizationId}/${federatedGraphId}/routerconfigs/2/latest.json`, {
        method: 'POST',
        token,
        body: {},
      });
      expect(res.status).toBe(400);
      expect(await res.text()).toContain('Invalid router compatibility version');
    });

    test('requires the split-config-loading feature for the manifest mapper', async () => {
      const res = await client.request(`/${organizationId}/${federatedGraphId}/manifest/mapper.json`, {
        method: 'POST',
        token,
        body: {},
      });
      expect(res.status).toBe(403);
      expect(await res.text()).toContain('Missing required feature');
    });
  });

  seeded('persisted operations', () => {
    const clientName = 'clientName';
    const contents = JSON.stringify({ version: 1, body: 'query { hello }' });

    test('serves a stored persisted operation', async () => {
      client.seed(`${organizationId}/${federatedGraphId}/operations/${clientName}/hash.json`, contents);
      const res = await client.request(`/${organizationId}/${federatedGraphId}/operations/${clientName}/hash.json`, {
        token,
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(contents);
    });

    test('returns 404 for an unknown persisted operation', async () => {
      const res = await client.request(`/${organizationId}/${federatedGraphId}/operations/${clientName}/missing.json`, {
        token,
      });
      expect(res.status).toBe(404);
    });
  });

  seeded('latest valid router config', () => {
    const key = `${organizationId}/${federatedGraphId}/routerconfigs/latest.json`;
    const config = JSON.stringify({ engineConfig: {}, version: 'v1' });

    test('returns the config when the router has no version yet', async () => {
      client.seed(key, config, { version: 'v1' });
      const res = await client.request(`/${organizationId}/${federatedGraphId}/routerconfigs/latest.json`, {
        method: 'POST',
        token,
        body: {},
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(await res.text()).toBe(config);
    });

    test('returns 304 when the router already has the current version', async () => {
      client.seed(key, config, { version: 'v1' });
      const res = await client.request(`/${organizationId}/${federatedGraphId}/routerconfigs/latest.json`, {
        method: 'POST',
        token,
        body: { version: 'v1' },
      });
      expect(res.status).toBe(304);
    });

    test('returns the config when the router version is stale', async () => {
      client.seed(key, config, { version: 'v2' });
      const res = await client.request(`/${organizationId}/${federatedGraphId}/routerconfigs/latest.json`, {
        method: 'POST',
        token,
        body: { version: 'v1' },
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(config);
    });

    test('exposes the signature header when the blob is signed', async () => {
      client.seed(key, config, { version: 'v1', 'signature-sha256': 'deadbeef' });
      const res = await client.request(`/${organizationId}/${federatedGraphId}/routerconfigs/latest.json`, {
        method: 'POST',
        token,
        body: {},
      });
      expect(res.status).toBe(200);
      expect(res.headers.get(signatureSha256Header)).toBe('deadbeef');
    });

    test('serves the versioned path for compatibility version 1', async () => {
      client.seed(`${organizationId}/${federatedGraphId}/routerconfigs/v1/latest.json`, config, { version: 'v1' });
      const res = await client.request(`/${organizationId}/${federatedGraphId}/routerconfigs/1/latest.json`, {
        method: 'POST',
        token,
        body: {},
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(config);
    });

    test('returns 404 when no config has been published', async () => {
      const res = await client.request(`/${organizationId}/${federatedGraphId}/routerconfigs/latest.json`, {
        method: 'POST',
        token,
        body: {},
      });
      expect(res.status).toBe(404);
    });
  });

  seeded('draft router config', () => {
    const key = `${organizationId}/${federatedGraphId}/routerconfigs/draft.json`;
    const draft = JSON.stringify({ draft: true });

    test('serves the draft config to an admission token', async () => {
      client.seed(key, draft);
      const res = await client.request(`/${organizationId}/${federatedGraphId}/routerconfigs/draft.json`, {
        token: admissionToken,
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(draft);
      expect(res.headers.get('cache-control')).toContain('no-cache');
    });

    test('rejects a regular router token', async () => {
      client.seed(key, draft);
      const res = await client.request(`/${organizationId}/${federatedGraphId}/routerconfigs/draft.json`, {
        token,
      });
      expect(res.status).toBe(401);
    });
  });

  seeded('persisted operations manifest', () => {
    const key = `${organizationId}/${federatedGraphId}/operations/manifest.json`;
    const manifest = JSON.stringify({ operations: { abc: 'query { hello }' } });

    test('serves the manifest with an ETag', async () => {
      client.seed(key, manifest, { version: 'v1' });
      const res = await client.request(`/${organizationId}/${federatedGraphId}/operations/manifest.json`, { token });
      expect(res.status).toBe(200);
      expect(res.headers.get('etag')).toBe('"v1"');
      expect(await res.text()).toBe(manifest);
    });

    test('returns 304 when If-None-Match matches the stored version', async () => {
      client.seed(key, manifest, { version: 'v1' });
      const res = await client.request(`/${organizationId}/${federatedGraphId}/operations/manifest.json`, {
        token,
        headers: { 'If-None-Match': '"v1"' },
      });
      expect(res.status).toBe(304);
      expect(res.headers.get('etag')).toBe('"v1"');
    });

    test('serves the manifest when If-None-Match is stale', async () => {
      client.seed(key, manifest, { version: 'v2' });
      const res = await client.request(`/${organizationId}/${federatedGraphId}/operations/manifest.json`, {
        token,
        headers: { 'If-None-Match': '"v1"' },
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(manifest);
    });
  });

  seeded('cache warmup operations', () => {
    test('serves the cache warmup operations', async () => {
      const body = JSON.stringify({ operations: [] });
      client.seed(`${organizationId}/${federatedGraphId}/cache_warmup/operations.json`, body);
      const res = await client.request(`/${organizationId}/${federatedGraphId}/cache_warmup/operations.json`, {
        token,
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(body);
    });

    test('returns 404 when cache warmup operations are absent', async () => {
      const res = await client.request(`/${organizationId}/${federatedGraphId}/cache_warmup/operations.json`, {
        token,
      });
      expect(res.status).toBe(404);
    });
  });

  seeded('subgraph checks', () => {
    test('serves a subgraph check by unique id', async () => {
      const body = JSON.stringify({ check: 'ok' });
      client.seed(`${organizationId}/subgraph_checks/check-1.json`, body);
      // Subgraph checks are organization scoped, so a graphless token suffices.
      const orgToken = await client.signToken({ organizationId });
      const res = await client.request(`/${organizationId}/subgraph_checks/check-1.json`, { token: orgToken });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(body);
    });

    test('rejects a subgraph check for another organization', async () => {
      const res = await client.request(`/other-org/subgraph_checks/check-1.json`, { token });
      expect(res.status).toBe(400);
    });
  });

  seeded('split config manifests', () => {
    const featureToken = () =>
      client.signToken({ organizationId, federatedGraphId, features: ['split-config-loading'] });

    test('serves the manifest mapper when the feature is granted', async () => {
      const body = JSON.stringify({ mapper: {} });
      client.seed(`${organizationId}/${federatedGraphId}/manifest/mapper.json`, body, { version: 'v1' });
      const res = await client.request(`/${organizationId}/${federatedGraphId}/manifest/mapper.json`, {
        method: 'POST',
        token: await featureToken(),
        body: {},
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(body);
    });

    test('returns 304 for an up-to-date manifest mapper', async () => {
      client.seed(`${organizationId}/${federatedGraphId}/manifest/mapper.json`, '{}', { version: 'v1' });
      const res = await client.request(`/${organizationId}/${federatedGraphId}/manifest/mapper.json`, {
        method: 'POST',
        token: await featureToken(),
        body: { version: 'v1' },
      });
      expect(res.status).toBe(304);
    });

    test('serves a feature flag manifest', async () => {
      const body = JSON.stringify({ flag: true });
      client.seed(`${organizationId}/${federatedGraphId}/manifest/feature-flags/my-flag.json`, body);
      const res = await client.request(`/${organizationId}/${federatedGraphId}/manifest/feature-flags/my-flag.json`, {
        method: 'POST',
        token: await featureToken(),
        body: {},
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(body);
    });
  });

  describe('health', () => {
    test('reports a healthy status', async () => {
      const res = await client.request('/health');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: 'ok' });
    });
  });
});
