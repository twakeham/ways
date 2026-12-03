import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { env } from '../env';

export interface Storage {
  put(key: string, body: Readable | Buffer, mimeType: string): Promise<void>;
  get(key: string): Promise<Readable>;
  delete(key: string): Promise<void>;
}

class LocalStorage implements Storage {
  constructor(private dir: string) {}
  private file(key: string) {
    const p = path.resolve(this.dir, key);
    if (!p.startsWith(path.resolve(this.dir) + path.sep)) throw new Error('Invalid storage key');
    return p;
  }
  async put(key: string, body: Readable | Buffer) {
    const p = this.file(key);
    await mkdir(path.dirname(p), { recursive: true });
    await pipeline(Buffer.isBuffer(body) ? Readable.from([body]) : body, createWriteStream(p));
  }
  async get(key: string) {
    const p = this.file(key);
    await stat(p);
    return createReadStream(p);
  }
  async delete(key: string) {
    await rm(this.file(key), { force: true });
  }
}

class S3Storage implements Storage {
  private client = new S3Client({
    endpoint: env.s3.endpoint,
    region: env.s3.region,
    forcePathStyle: !!env.s3.endpoint,
    credentials: { accessKeyId: env.s3.accessKeyId, secretAccessKey: env.s3.secretAccessKey },
  });
  async put(key: string, body: Readable | Buffer, mimeType: string) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.concat(await body.toArray());
    await this.client.send(new PutObjectCommand({ Bucket: env.s3.bucket, Key: key, Body: buf, ContentType: mimeType }));
  }
  async get(key: string) {
    const r = await this.client.send(new GetObjectCommand({ Bucket: env.s3.bucket, Key: key }));
    return r.Body as Readable;
  }
  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: env.s3.bucket, Key: key }));
  }
}

export const storage: Storage = env.storageDriver === 's3' ? new S3Storage() : new LocalStorage(env.storageLocalDir);
