import dotenv from 'dotenv';
import { serve } from '@hono/node-server';
import { buildApp } from './app';
import { createS3BlobStorage } from './s3';

dotenv.config();

if (!process.env.S3_STORAGE_URL) {
  throw new Error('S3_STORAGE_URL is required');
}

const blobStorage = createS3BlobStorage(process.env.S3_STORAGE_URL);

const { app, setExiting } = buildApp({
  blobStorage,
  authJwtSecret: process.env.AUTH_JWT_SECRET!,
  authAdmissionJwtSecret: process.env.AUTH_ADMISSION_JWT_SECRET!,
});

const port = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : 8787;
const server = serve({ fetch: app.fetch, port });

console.log(`Listening on port ${port}`);

const exit = () => {
  console.log('Exiting gracefully...');
  setExiting(true);
  server.close((err) => {
    console.log('Server closed');
    if (err) {
      console.error(err);
      // eslint-disable-next-line unicorn/no-process-exit
      process.exit(1);
    }
    // eslint-disable-next-line unicorn/no-process-exit
    process.exit(0);
  });
};

process.on('SIGTERM', exit);
process.on('SIGINT', exit);
