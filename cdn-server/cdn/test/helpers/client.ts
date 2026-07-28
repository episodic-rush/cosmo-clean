import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { cdn } from '../../src';
import { InMemoryBlobStorage } from './blob-storage';

export const DEFAULT_JWT_SECRET = 'hunter2';
export const DEFAULT_ADMISSION_JWT_SECRET = 'hunter3';

export interface TestResponse {
  status: number;
  headers: Headers;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  /** Serialized as a JSON body with the appropriate content-type. */
  body?: unknown;
  /** Attaches `Authorization: Bearer <token>` when provided. */
  token?: string;
}

export interface TokenClaims {
  organizationId: string;
  federatedGraphId?: string;
  features?: string[];
  /** Unix seconds. Use a past value to mint an already-expired token. */
  expiresAt?: number;
  /** Sign with the admission secret instead of the regular one. */
  admission?: boolean;
}

/**
 * The contract both the in-process and over-the-wire implementations honour so
 * a single suite can run against either target.
 */
export interface TestClient {
  /** Human readable mode, used in test output and for capability gating. */
  readonly mode: 'local' | 'remote';
  /**
   * Whether blobs can be seeded directly. Only the local (in-process) target
   * owns its storage; a deployed CDN reads from real object storage.
   */
  readonly supportsSeeding: boolean;
  request(path: string, options?: RequestOptions): Promise<TestResponse>;
  signToken(claims: TokenClaims): Promise<string>;
  /** Seeds an object into the backing storage. Throws unless `supportsSeeding`. */
  seed(key: string, body: string, metadata?: Record<string, string>): void;
  /** Removes all seeded objects. No-op when seeding is unsupported. */
  reset(): void;
}

const signToken = async (claims: TokenClaims, secret: string, admissionSecret: string): Promise<string> => {
  const payload: Record<string, unknown> = {
    organization_id: claims.organizationId,
  };
  if (claims.federatedGraphId !== undefined) {
    payload.federated_graph_id = claims.federatedGraphId;
  }
  if (claims.features !== undefined) {
    payload.features = claims.features;
  }
  if (claims.expiresAt !== undefined) {
    payload.exp = claims.expiresAt;
  }
  const key = new TextEncoder().encode(claims.admission ? admissionSecret : secret);
  return await new SignJWT(payload).setProtectedHeader({ alg: 'HS256' }).sign(key);
};

const buildRequestInit = (options: RequestOptions = {}): RequestInit => {
  const headers: Record<string, string> = { ...options.headers };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const init: RequestInit = {
    method: options.method ?? 'GET',
    headers,
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = headers['Content-Type'] ?? 'application/json';
    init.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  }
  return init;
};

/**
 * Runs the CDN Hono app in-process via `app.request`, backed by in-memory
 * storage. No network, no S3, no ports.
 */
class LocalClient implements TestClient {
  readonly mode = 'local' as const;
  readonly supportsSeeding = true;

  private readonly app: Hono;
  private readonly storage = new InMemoryBlobStorage();

  constructor(
    private readonly secret: string,
    private readonly admissionSecret: string,
  ) {
    this.app = new Hono();
    cdn(this.app, {
      authJwtSecret: this.secret,
      authAdmissionJwtSecret: this.admissionSecret,
      blobStorage: this.storage,
    });
    // Mirrors the health endpoint the deployed cdn-server exposes so both
    // targets answer the same probes.
    this.app.get('/health', (c) => c.json({ status: 'ok' }));
  }

  async request(path: string, options: RequestOptions = {}): Promise<TestResponse> {
    return await this.app.request(path, buildRequestInit(options));
  }

  async signToken(claims: TokenClaims): Promise<string> {
    return await signToken(claims, this.secret, this.admissionSecret);
  }

  seed(key: string, body: string, metadata?: Record<string, string>) {
    this.storage.put(key, body, metadata);
  }

  reset() {
    this.storage.clear();
  }
}

/**
 * Talks to an already-running CDN over HTTP. Enabled by setting
 * `TEST_BASE_URL` (or `TEST_TARGET_URL`) so the same assertions can be used as
 * a smoke test against a real deployment.
 */
class RemoteClient implements TestClient {
  readonly mode = 'remote' as const;
  readonly supportsSeeding = false;

  constructor(
    private readonly baseUrl: string,
    private readonly secret: string,
    private readonly admissionSecret: string,
  ) {}

  async request(path: string, options: RequestOptions = {}): Promise<TestResponse> {
    const url = new URL(path, this.baseUrl).toString();
    return await fetch(url, buildRequestInit(options));
  }

  async signToken(claims: TokenClaims): Promise<string> {
    return await signToken(claims, this.secret, this.admissionSecret);
  }

  seed() {
    throw new Error('Seeding blobs is not supported against a remote CDN target.');
  }

  reset() {
    // Nothing to clean up: the remote target owns its storage.
  }
}

/**
 * Chooses the target from the environment. Defaults to the in-process app so
 * the suite is hermetic; set TEST_BASE_URL to point at a deployed CDN.
 */
export const createClient = (env: NodeJS.ProcessEnv = process.env): TestClient => {
  const secret = env.TEST_AUTH_JWT_SECRET || DEFAULT_JWT_SECRET;
  const admissionSecret = env.TEST_AUTH_ADMISSION_JWT_SECRET || DEFAULT_ADMISSION_JWT_SECRET;
  const baseUrl = env.TEST_BASE_URL || env.TEST_TARGET_URL;

  if (baseUrl) {
    return new RemoteClient(baseUrl, secret, admissionSecret);
  }
  return new LocalClient(secret, admissionSecret);
};
