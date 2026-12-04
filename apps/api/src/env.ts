import { config } from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
config({ path: path.join(ROOT_DIR, '.env') });

const isProd = process.env.NODE_ENV === 'production';

function required(name: string, devDefault: string): string {
  const v = process.env[name];
  if (v) return v;
  if (isProd) throw new Error(`Missing required environment variable ${name}`);
  return devDefault;
}

export const env = {
  isProd,
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: required('DATABASE_URL', 'postgresql://postgres:postgres@localhost:54329/ways'),
  appUrl: process.env.APP_URL ?? 'http://localhost:5173',
  sessionSecret: required('SESSION_SECRET', 'dev-secret-change-me'),
  storageDriver: (process.env.STORAGE_DRIVER ?? 'local') as 'local' | 's3',
  storageLocalDir: path.resolve(ROOT_DIR, process.env.STORAGE_LOCAL_DIR ?? '.data/assets'),
  s3: {
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION ?? 'us-east-1',
    bucket: process.env.S3_BUCKET ?? '',
    accessKeyId: process.env.S3_ACCESS_KEY_ID ?? '',
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
  },
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB ?? 50) * 1024 * 1024,
  /** Sign-in attempts allowed per minute per client. */
  loginRateLimit: Number(process.env.LOGIN_RATE_LIMIT ?? 10),
  smtp: {
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT ?? 587),
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    from: process.env.SMTP_FROM ?? 'Ways <no-reply@localhost>',
  },
  webDistDir: path.join(ROOT_DIR, 'apps', 'web', 'dist'),
};

process.env.DATABASE_URL = env.databaseUrl;
