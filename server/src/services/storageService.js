import crypto from 'crypto';
import path from 'path';
import { fileTypeFromBuffer } from 'file-type';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '../config/env.js';

export const CLUBRELAY_KEY_PREFIX = 'clubs/';

export const DEFAULT_ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/plain',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

export const MIME_EXTENSION_ALLOWLIST = {
  'application/pdf': new Set(['.pdf']),
  'image/jpeg': new Set(['.jpg', '.jpeg']),
  'image/png': new Set(['.png']),
  'image/webp': new Set(['.webp']),
  'text/plain': new Set(['.txt', '.log', '.md']),
  'text/csv': new Set(['.csv']),
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': new Set(['.docx']),
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': new Set(['.xlsx']),
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': new Set(['.pptx']),
};

export const BLOCKED_EXTENSION_REGEX =
  /\.(html?|xhtml|svg|js|mjs|cjs|jsx|ts|tsx|exe|dll|so|dylib|bin|app|msi|bat|cmd|sh|bash|zsh|ps1|vbs|php|py|rb|pl|cgi|jar|war|ear|zip|rar|7z|tar|gz|iso|dmg)$/i;

const EICAR_SIGNATURE = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

// In-memory mock object store & deterministic test hooks (never used in production)
const mockBucketObjects = new Map();
let mockFailureHooks = {
  failPut: false,
  failHead: false,
  failDelete: false,
  failGet: false,
};
let mockScannerHook = null;
let s3ClientSingleton = null;

export function getAllowedMimeTypes() {
  const raw = env.STORAGE_ALLOWED_MIME_TYPES || '';
  const items = raw
    .split(',')
    .map((m) => m.trim().toLowerCase())
    .filter((m) => DEFAULT_ALLOWED_MIME_TYPES.has(m));
  return items.length > 0 ? new Set(items) : new Set(DEFAULT_ALLOWED_MIME_TYPES);
}

export function getMaxFileSizeBytes() {
  return Math.min(Number(env.STORAGE_MAX_FILE_SIZE_BYTES) || 10 * 1024 * 1024, 50 * 1024 * 1024);
}

export function sanitizeFileName(rawName) {
  const baseName = path.basename(String(rawName || 'attachment')).replace(/[\r\n\t\0]/g, '').trim();
  const safe = baseName
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+/, '')
    .replace(/_+/g, '_')
    .slice(0, 120);
  return {
    originalName: baseName.slice(0, 200) || 'attachment',
    safeFileName: safe || 'attachment',
    extension: path.extname(baseName).toLowerCase(),
  };
}

export function validateUploadPolicy({ originalName, mimeType, sizeBytes }) {
  const { originalName: cleanOriginal, safeFileName, extension } = sanitizeFileName(originalName);
  const normalizedMime = String(mimeType || '').trim().toLowerCase().split(';')[0];

  if (!cleanOriginal || cleanOriginal === '.' || cleanOriginal === '..') {
    const err = new Error('A valid file name is required.');
    err.statusCode = 400;
    err.code = 'INVALID_FILE_NAME';
    throw err;
  }

  if (BLOCKED_EXTENSION_REGEX.test(cleanOriginal)) {
    const err = new Error('This file extension is blocked by ClubRelay security policy.');
    err.statusCode = 400;
    err.code = 'UNSUPPORTED_FILE_TYPE';
    throw err;
  }

  const allowedMimes = getAllowedMimeTypes();
  if (!allowedMimes.has(normalizedMime)) {
    const err = new Error(`MIME type "${normalizedMime || 'unknown'}" is not permitted.`);
    err.statusCode = 400;
    err.code = 'UNSUPPORTED_MIME_TYPE';
    throw err;
  }

  const allowedExts = MIME_EXTENSION_ALLOWLIST[normalizedMime];
  if (allowedExts && (!extension || !allowedExts.has(extension))) {
    const err = new Error(`File extension "${extension || 'none'}" does not match declared type ${normalizedMime}.`);
    err.statusCode = 400;
    err.code = 'FILE_EXTENSION_MISMATCH';
    throw err;
  }

  const maxBytes = getMaxFileSizeBytes();
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > maxBytes) {
    const err = new Error(`File size must be between 1 byte and ${maxBytes} bytes.`);
    err.statusCode = 400;
    err.code = 'FILE_TOO_LARGE';
    throw err;
  }

  return {
    originalName: cleanOriginal,
    safeFileName,
    extension,
    mimeType: normalizedMime,
    sizeBytes,
  };
}

export function buildServerObjectKey({ clubId, parentType, parentId, safeFileName }) {
  const randomId = crypto.randomUUID();
  const safeParent = String(parentType || 'unknown').toLowerCase().replace(/[^a-z_]/g, '');
  return `${CLUBRELAY_KEY_PREFIX}${String(clubId)}/${safeParent}/${String(parentId)}/${randomId}-${safeFileName}`;
}

export function isScopedClubRelayObjectKey(objectKey) {
  return (
    typeof objectKey === 'string' &&
    objectKey.startsWith(CLUBRELAY_KEY_PREFIX) &&
    !objectKey.includes('..') &&
    !objectKey.startsWith('/')
  );
}

function hasRiskySignature(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  if (buffer.length >= 4 && buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) {
    return 'application/x-elf-executable';
  }
  if (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) {
    return 'application/x-msdownload';
  }
  if (buffer.length >= 2 && buffer[0] === 0x23 && buffer[1] === 0x21) {
    return 'text/x-shellscript';
  }
  const headText = buffer.subarray(0, 2048).toString('utf8').trimStart().toLowerCase();
  if (
    headText.startsWith('<!doctype html') ||
    headText.startsWith('<html') ||
    headText.includes('<script') ||
    headText.startsWith('<svg') ||
    (headText.startsWith('<?xml') && headText.includes('<svg'))
  ) {
    return 'text/html-or-svg-active-content';
  }
  return null;
}

/**
 * Inspect uploaded object head bytes against declared MIME & dangerous active signatures.
 * Limitation: Partial-range reads (first 8 KB) detect binary magic headers, OOXML headers,
 * executables, scripts, HTML, and SVG prefixes without buffering huge payloads in serverless RAM;
 * they do not parse arbitrarily deep trailing bytes unless full AV scanning is configured.
 */
export async function inspectUploadedBytes({ buffer, declaredMimeType }) {
  const declared = String(declaredMimeType || '').trim().toLowerCase();

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return {
      valid: false,
      detectedMimeType: '',
      reason: 'Uploaded object is empty.',
    };
  }

  const risky = hasRiskySignature(buffer);
  if (risky) {
    return {
      valid: false,
      detectedMimeType: risky,
      reason: `Detected risky executable or active content signature (${risky}).`,
    };
  }

  const detected = await fileTypeFromBuffer(buffer);

  if (declared === 'text/plain' || declared === 'text/csv') {
    if (detected) {
      return {
        valid: false,
        detectedMimeType: detected.mime,
        reason: `Text file unexpectedly matched binary signature ${detected.mime}.`,
      };
    }
    if (buffer.includes(0x00)) {
      return {
        valid: false,
        detectedMimeType: 'application/octet-stream',
        reason: 'Null bytes are not valid inside plain-text or CSV attachments.',
      };
    }
    return { valid: true, detectedMimeType: declared, reason: '' };
  }

  const isOoxml =
    declared === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    declared === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    declared === 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

  if (isOoxml) {
    // file-type returns exact OOXML mime when full zip directory is available, or 'application/zip' on partial head read
    if (detected && (detected.mime === declared || detected.mime === 'application/zip')) {
      return { valid: true, detectedMimeType: detected.mime, reason: '' };
    }
    return {
      valid: false,
      detectedMimeType: detected?.mime || 'unknown',
      reason: `OOXML container signature mismatch (detected ${detected?.mime || 'unknown'}).`,
    };
  }

  if (!detected || detected.mime !== declared) {
    return {
      valid: false,
      detectedMimeType: detected?.mime || 'unknown',
      reason: `Binary file signature (${detected?.mime || 'unknown'}) does not match declared MIME (${declared}).`,
    };
  }

  return { valid: true, detectedMimeType: detected.mime, reason: '' };
}

function getS3Client() {
  if (s3ClientSingleton) return s3ClientSingleton;
  const isR2 = env.STORAGE_PROVIDER === 'r2';
  const config = {
    region: env.STORAGE_REGION || (isR2 ? 'auto' : 'us-east-1'),
    credentials: {
      accessKeyId: env.STORAGE_ACCESS_KEY_ID,
      secretAccessKey: env.STORAGE_SECRET_ACCESS_KEY,
    },
  };
  if (env.STORAGE_ENDPOINT && env.STORAGE_ENDPOINT.trim()) {
    config.endpoint = env.STORAGE_ENDPOINT.trim();
    config.forcePathStyle = true;
  }
  s3ClientSingleton = new S3Client(config);
  return s3ClientSingleton;
}

class MockStorageProvider {
  constructor() {
    this.name = 'mock';
  }

  get bucket() {
    return env.STORAGE_BUCKET || 'clubrelay-local-mock';
  }

  _mapKey(objectKey) {
    return `${this.bucket}/${objectKey}`;
  }

  async createPresignedUploadUrl({ objectKey, mimeType, sizeBytes, expiresInSeconds }) {
    const exp = Date.now() + expiresInSeconds * 1000;
    const params = new URLSearchParams({
      provider: 'mock',
      bucket: this.bucket,
      key: objectKey,
      contentType: mimeType,
      contentLength: String(sizeBytes),
      exp: String(exp),
    });
    return {
      uploadUrl: `https://mock-storage.clubrelay.invalid/upload?${params.toString()}`,
      method: 'PUT',
      headers: {
        'Content-Type': mimeType,
      },
      expiresAt: new Date(exp).toISOString(),
    };
  }

  async createPresignedDownloadUrl({ objectKey, safeFileName, mimeType, expiresInSeconds }) {
    if (mockFailureHooks.failGet) {
      throw new Error('Mock storage download signing failure');
    }
    const exp = Date.now() + expiresInSeconds * 1000;
    const params = new URLSearchParams({
      provider: 'mock',
      bucket: this.bucket,
      key: objectKey,
      disposition: `attachment; filename="${safeFileName}"`,
      responseContentType: mimeType,
      exp: String(exp),
    });
    return {
      downloadUrl: `https://mock-storage.clubrelay.invalid/download?${params.toString()}`,
      expiresAt: new Date(exp).toISOString(),
    };
  }

  async headObject(objectKey) {
    if (mockFailureHooks.failHead) {
      throw new Error('Mock storage headObject failure');
    }
    const obj = mockBucketObjects.get(this._mapKey(objectKey));
    if (!obj) {
      return { exists: false };
    }
    return {
      exists: true,
      contentLength: obj.sizeBytes,
      contentType: obj.contentType,
      etag: obj.etag,
      checksumSha256: obj.checksumSha256,
    };
  }

  async readObjectHeadBytes(objectKey, maxBytes = 8192) {
    const obj = mockBucketObjects.get(this._mapKey(objectKey));
    if (!obj || !Buffer.isBuffer(obj.body)) return null;
    return obj.body.subarray(0, maxBytes);
  }

  async deleteObject(objectKey) {
    if (mockFailureHooks.failDelete) {
      const err = new Error('Simulated storage deletion failure');
      err.code = 'MOCK_DELETE_FAILURE';
      throw err;
    }
    const deleted = mockBucketObjects.delete(this._mapKey(objectKey));
    return { deleted };
  }

  async listObjects({ prefix = CLUBRELAY_KEY_PREFIX, maxKeys = 200 } = {}) {
    const results = [];
    for (const [mapKey, obj] of mockBucketObjects.entries()) {
      if (!mapKey.startsWith(`${this.bucket}/`)) continue;
      const key = mapKey.slice(this.bucket.length + 1);
      if (prefix && !key.startsWith(prefix)) continue;
      results.push({
        key,
        size: obj.sizeBytes,
        lastModified: obj.updatedAt,
      });
      if (results.length >= maxKeys) break;
    }
    return { items: results, isTruncated: false };
  }
}

class S3CompatibleStorageProvider {
  constructor() {
    this.name = env.STORAGE_PROVIDER;
  }

  get bucket() {
    return env.STORAGE_BUCKET;
  }

  async createPresignedUploadUrl({ objectKey, mimeType, sizeBytes, expiresInSeconds }) {
    const client = getS3Client();
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: objectKey,
      ContentType: mimeType,
      ContentLength: sizeBytes,
    });
    const uploadUrl = await getSignedUrl(client, command, {
      expiresIn: expiresInSeconds,
    });
    const exp = Date.now() + expiresInSeconds * 1000;
    return {
      uploadUrl,
      method: 'PUT',
      headers: {
        'Content-Type': mimeType,
      },
      expiresAt: new Date(exp).toISOString(),
    };
  }

  async createPresignedDownloadUrl({ objectKey, safeFileName, mimeType, expiresInSeconds }) {
    const client = getS3Client();
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: objectKey,
      ResponseContentDisposition: `attachment; filename="${safeFileName}"`,
      ResponseContentType: mimeType,
    });
    const downloadUrl = await getSignedUrl(client, command, {
      expiresIn: expiresInSeconds,
    });
    const exp = Date.now() + expiresInSeconds * 1000;
    return {
      downloadUrl,
      expiresAt: new Date(exp).toISOString(),
    };
  }

  async headObject(objectKey) {
    const client = getS3Client();
    try {
      const head = await client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
        })
      );
      return {
        exists: true,
        contentLength: Number(head.ContentLength || 0),
        contentType: String(head.ContentType || '').toLowerCase().split(';')[0],
        etag: String(head.ETag || '').replace(/"/g, ''),
        checksumSha256: head.ChecksumSHA256 || '',
      };
    } catch (err) {
      if (err?.$metadata?.httpStatusCode === 404 || err?.name === 'NotFound') {
        return { exists: false };
      }
      throw err;
    }
  }

  async readObjectHeadBytes(objectKey, maxBytes = 8192) {
    const client = getS3Client();
    try {
      const res = await client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
          Range: `bytes=0-${maxBytes - 1}`,
        })
      );
      if (!res?.Body) return null;
      const chunks = [];
      for await (const chunk of res.Body) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    } catch (err) {
      if (err?.$metadata?.httpStatusCode === 404 || err?.name === 'NoSuchKey') {
        return null;
      }
      throw err;
    }
  }

  async deleteObject(objectKey) {
    const client = getS3Client();
    await client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: objectKey,
      })
    );
    return { deleted: true };
  }

  async listObjects({ prefix = CLUBRELAY_KEY_PREFIX, continuationToken = undefined, maxKeys = 200 } = {}) {
    const client = getS3Client();
    const res = await client.send(
      new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
        MaxKeys: Math.min(maxKeys, 1000),
      })
    );
    return {
      items: (res.Contents || []).map((item) => ({
        key: item.Key,
        size: Number(item.Size || 0),
        lastModified: item.LastModified,
      })),
      isTruncated: Boolean(res.IsTruncated),
      nextContinuationToken: res.NextContinuationToken,
    };
  }
}

export function getStorageProvider() {
  if (env.NODE_ENV === 'test' || env.STORAGE_PROVIDER === 'mock') {
    return new MockStorageProvider();
  }
  return new S3CompatibleStorageProvider();
}

export function resetS3ClientCache() {
  s3ClientSingleton = null;
}

/**
 * Scanner interface decoupling AV verdicts from upload/download controllers.
 */
export async function scanObjectContent({ attachment, buffer }) {
  const requireScan = env.STORAGE_REQUIRE_SCAN === 'true';
  const scanProvider = env.STORAGE_SCAN_PROVIDER || 'none';

  if (scanProvider === 'mock') {
    if (typeof mockScannerHook === 'function') {
      return mockScannerHook({ attachment, buffer });
    }
    if (Buffer.isBuffer(buffer) && buffer.toString('utf8').includes(EICAR_SIGNATURE)) {
      return {
        scanStatus: 'INFECTED',
        details: 'Mock scanner detected EICAR test signature.',
      };
    }
    return {
      scanStatus: 'CLEAN',
      details: 'Verified clean by mock malware scanner.',
    };
  }

  if (scanProvider === 'webhook' && env.STORAGE_SCAN_WEBHOOK_URL) {
    try {
      const response = await fetch(env.STORAGE_SCAN_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attachmentId: attachment._id?.toString(),
          bucket: attachment.bucket,
          objectKey: attachment.objectKey,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
        }),
      });
      if (!response.ok) {
        return { scanStatus: 'PENDING', details: `Scanner HTTP ${response.status}` };
      }
      const result = await response.json();
      const verdict = String(result?.status || '').toUpperCase();
      if (verdict === 'CLEAN' || verdict === 'INFECTED' || verdict === 'FAILED') {
        return { scanStatus: verdict, details: result?.details || '' };
      }
      return { scanStatus: 'PENDING', details: 'Awaiting asynchronous scanner webhook.' };
    } catch (err) {
      return { scanStatus: 'PENDING', details: err.message || 'Scanner webhook unreachable.' };
    }
  }

  if (requireScan) {
    return {
      scanStatus: 'UNSCANNED_QUARANTINED',
      details: 'STORAGE_REQUIRE_SCAN=true without an active scanner provider; file remains quarantined.',
    };
  }

  return {
    scanStatus: 'NOT_REQUIRED',
    details: 'Signature validation passed; live AV scanner not configured.',
  };
}

// ==============================================================================
// Test Helpers for Mock Storage & Scanner (guarded to non-production)
// ==============================================================================
export function putMockObject(
  objectKey,
  content,
  { contentType = 'application/pdf', bucket = env.STORAGE_BUCKET || 'clubrelay-local-mock' } = {}
) {
  if (env.NODE_ENV === 'production') {
    throw new Error('putMockObject is forbidden in production.');
  }
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content));
  const checksumSha256 = crypto.createHash('sha256').update(buffer).digest('base64');
  const etag = crypto.createHash('md5').update(buffer).digest('hex');
  mockBucketObjects.set(`${bucket}/${objectKey}`, {
    body: buffer,
    sizeBytes: buffer.length,
    contentType: String(contentType).toLowerCase(),
    checksumSha256,
    etag,
    updatedAt: new Date(),
  });
  return { sizeBytes: buffer.length, checksumSha256, etag };
}

export function getMockObject(objectKey, bucket = env.STORAGE_BUCKET || 'clubrelay-local-mock') {
  return mockBucketObjects.get(`${bucket}/${objectKey}`) || null;
}

export function clearMockStorage() {
  mockBucketObjects.clear();
  mockFailureHooks = {
    failPut: false,
    failHead: false,
    failDelete: false,
    failGet: false,
  };
  mockScannerHook = null;
}

export function setMockStorageFailureHooks(hooks = {}) {
  mockFailureHooks = {
    ...mockFailureHooks,
    ...hooks,
  };
}

export function setMockScannerHook(fn) {
  mockScannerHook = typeof fn === 'function' ? fn : null;
}

