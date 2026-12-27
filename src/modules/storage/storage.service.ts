import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  NotFound,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';

const UPLOAD_SECONDS = 300;
const DOWNLOAD_SECONDS = 60;
const HOUR_MS = 3_600_000;

/** The private bucket. Bytes go straight between the browser and storage on short-lived URLs. */
@Injectable()
export class StorageService implements OnModuleInit {
  private readonly logger = new Logger(StorageService.name);
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly createsBucket: boolean;

  constructor(config: ConfigService<Env, true>) {
    const mode = config.get('NODE_ENV', { infer: true });
    this.createsBucket = mode !== 'production';
    // Outside production, unset values mean the local service in docker-compose.yml.
    const endpoint =
      config.get('S3_ENDPOINT', { infer: true }) ??
      (mode !== 'production' ? 'http://localhost:9000' : undefined);
    this.bucket = config.get('S3_BUCKET', { infer: true }) ?? 'shiply';
    this.client = new S3Client({
      region: config.get('S3_REGION', { infer: true }),
      endpoint,
      forcePathStyle: !!endpoint,
      credentials: {
        accessKeyId: config.get('S3_ACCESS_KEY_ID', { infer: true }) ?? 'shiply-dev',
        secretAccessKey: config.get('S3_SECRET_ACCESS_KEY', { infer: true }) ?? 'shiply-dev-secret',
      },
      // The SDK would otherwise sign a checksum the browser cannot send.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  /** Only the local service needs this; a production bucket is made once by hand. */
  async onModuleInit(): Promise<void> {
    if (this.createsBucket) await this.ensureBucket();
  }

  /** Throws when the bucket cannot be reached. */
  async ping(abortSignal: AbortSignal): Promise<void> {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }), { abortSignal });
  }

  /** The URL only accepts this exact type and size. */
  uploadUrl(key: string, contentType: string, size: number): Promise<string> {
    return getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
        ContentLength: size,
      }),
      { expiresIn: UPLOAD_SECONDS, signableHeaders: new Set(['content-type', 'content-length']) },
    );
  }

  /** For showing a file in place. */
  downloadUrl(key: string, fileName: string, seconds = DOWNLOAD_SECONDS): Promise<string> {
    return this.signedGet(key, fileName, 'inline', seconds);
  }

  /** For downloading: the browser saves the file instead of showing it. */
  saveUrl(key: string, fileName: string): Promise<string> {
    return this.signedGet(key, fileName, 'attachment', DOWNLOAD_SECONDS);
  }

  /**
   * For small pictures shown again and again: the same link for a whole hour, so the browser keeps
   * its copy, and good for at least one more.
   */
  steadyUrl(key: string): Promise<string> {
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      expiresIn: 7200,
      signingDate: new Date(Math.floor(Date.now() / HOUR_MS) * HOUR_MS),
    });
  }

  private signedGet(
    key: string,
    fileName: string,
    disposition: 'inline' | 'attachment',
    seconds: number,
  ): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition: `${disposition}; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      }),
      { expiresIn: seconds },
    );
  }

  /** Size of the stored object, or null when nothing was uploaded. */
  async sizeOf(key: string): Promise<number | null> {
    try {
      const head = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return head.ContentLength ?? null;
    } catch (err) {
      if (err instanceof NotFound) return null;
      throw err;
    }
  }

  /** Deletes the object for good. One that is already gone counts as deleted. */
  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  /** For a file nothing points at any more: the caller's change stands even if this fails. */
  async discard(key: string): Promise<void> {
    try {
      await this.delete(key);
    } catch (err) {
      this.logger.error(`stored file ${key} was replaced but not deleted: ${String(err)}`);
    }
  }

  private async ensureBucket(): Promise<void> {
    try {
      await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
    } catch (err) {
      const { name, message } = err as Error;
      if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists')
        this.logger.warn(`file storage is not reachable: ${message || name}`);
    }
  }
}
