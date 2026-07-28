import { Hono } from 'hono';
import { logger } from 'hono/logger';
import { compress } from 'hono/compress';
import { BlobStorage, cdn } from '@wundergraph/cosmo-cdn';

export interface BuildAppOptions {
  blobStorage: BlobStorage;
  authJwtSecret: string;
  authAdmissionJwtSecret: string;
  /**
   * Disables the request logger. Enabled by default outside of production.
   */
  enableLogger?: boolean;
}

export interface CdnApp {
  app: Hono;
  /**
   * Flips the /health endpoint to 503 so load balancers drain the instance
   * before it is torn down.
   */
  setExiting(exiting: boolean): void;
}

/**
 * Builds the CDN Hono application. The blob storage is injected so the app can be
 * booted against S3 in production and against an in-memory storage in tests.
 */
export const buildApp = (opts: BuildAppOptions): CdnApp => {
  const app = new Hono();

  if (opts.enableLogger ?? process.env.NODE_ENV !== 'production') {
    app.use('*', logger());
  }
  app.use('*', compress());

  cdn(app, {
    authJwtSecret: opts.authJwtSecret,
    authAdmissionJwtSecret: opts.authAdmissionJwtSecret,
    blobStorage: opts.blobStorage,
  });

  let exiting = false;

  app.get('/health', (c) => {
    if (exiting) {
      c.status(503);
      return c.json({ status: 'exiting' });
    }
    return c.json({ status: 'ok' });
  });

  return {
    app,
    setExiting(value: boolean) {
      exiting = value;
    },
  };
};
