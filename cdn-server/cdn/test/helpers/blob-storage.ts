import { Context } from 'hono';
import { BlobNotFoundError, BlobObject, BlobStorage } from '../../src';

export interface StoredBlob {
  buffer: Buffer;
  metadata?: BlobObject['metadata'];
}

/**
 * An in-memory {@link BlobStorage} used to exercise the CDN handlers without
 * talking to S3. It mirrors the semantics the S3 implementation relies on:
 * a missing key raises {@link BlobNotFoundError} and `headObject` reports
 * whether the stored object differs from the version the caller already has.
 */
export class InMemoryBlobStorage implements BlobStorage {
  objects: Map<string, StoredBlob> = new Map();

  put(key: string, body: string, metadata?: BlobObject['metadata']) {
    this.objects.set(key, { buffer: Buffer.from(body), metadata });
  }

  clear() {
    this.objects.clear();
  }

  getObject({ key }: { context: Context; key: string; cacheControl?: string }): Promise<BlobObject> {
    const obj = this.objects.get(key);
    if (!obj) {
      return Promise.reject(new BlobNotFoundError(`Object with key ${key} not found`));
    }
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(obj.buffer);
        controller.close();
      },
    });
    return Promise.resolve({ stream, metadata: obj.metadata });
  }

  headObject({ key, version }: { context: Context; key: string; version: string }): Promise<boolean> {
    const obj = this.objects.get(key);
    if (!obj) {
      return Promise.reject(new BlobNotFoundError(`Object with key ${key} not found`));
    }
    // `false` means "not modified", i.e. the caller already has the latest version.
    return Promise.resolve(obj.metadata?.version !== version);
  }
}
