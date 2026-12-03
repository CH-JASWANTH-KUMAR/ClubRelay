import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const DEFAULT_ALLOWED_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/plain',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
].join(',');

const devFallbackJwtSecret =
  process.env.NODE_ENV === 'production'
    ? undefined
    : 'clubrelay_dev_test_secret_key_32_chars_min_length!';

const devFallbackCsrfSecret =
  process.env.NODE_ENV === 'production'
    ? undefined
    : 'clubrelay_dev_test_csrf_secret_key_32_chars_min!';

const devFallbackOutboxKey =
  process.env.NODE_ENV === 'production'
    ? undefined
    : 'clubrelay_dev_test_outbox_aes_key_32_chars_min!';

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().default(5000),
    JWT_SECRET: z
      .string()
      .min(16, 'JWT_SECRET must be at least 16 characters in development/test and 32 in production'),
    CSRF_SECRET: z.string().optional().default(''),
    MONGODB_URI: z.string().optional(),
    DB_SERVER_SELECTION_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
    CLUBRELAY_USE_MEMORY_DB: z.string().optional().default('false'),
    CLIENT_ORIGIN: z.string().optional(),
    ALLOW_SEED_IN_PROD: z.string().optional().default('false'),
    TRUST_PROXY: z.string().optional(),
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    GOOGLE_CALLBACK_URL: z.string().optional(),
    GITHUB_CLIENT_ID: z.string().optional(),
    GITHUB_CLIENT_SECRET: z.string().optional(),
    GITHUB_CALLBACK_URL: z.string().optional(),
    EMAIL_ENABLED: z.enum(['true', 'false']).transform((v) => v === 'true'),
    EMAIL_PROVIDER: z.enum(['mock', 'resend', 'disabled']).default('mock'),
    EMAIL_FROM: z.string().trim().optional().default(''),
    EMAIL_REPLY_TO: z.string().trim().optional().default(''),
    RESEND_API_KEY: z.string().optional().default(''),
    EMAIL_OUTBOX_ENCRYPTION_KEY: z.string().optional().default(''),
    EMAIL_WORKER_SECRET: z.string().optional().default(''),
    PLATFORM_ADMIN_BOOTSTRAP_ENABLED: z.string().optional().default('false'),
    PLATFORM_ADMIN_BOOTSTRAP_SECRET: z.string().optional().default(''),
    // Feature Flags
    ATTACHMENTS_ENABLED: z.enum(['true', 'false']).transform((v) => v === 'true'),
    // Object Storage Configuration
    STORAGE_PROVIDER: z.enum(['mock', 's3', 'r2']).default('mock'),
    STORAGE_BUCKET: z.string().trim().optional().default(''),
    STORAGE_REGION: z.string().trim().optional().default('us-east-1'),
    STORAGE_ENDPOINT: z.string().trim().optional().default(''),
    STORAGE_ACCESS_KEY_ID: z.string().optional().default(''),
    STORAGE_SECRET_ACCESS_KEY: z.string().optional().default(''),
    STORAGE_MAX_FILE_SIZE_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .max(50 * 1024 * 1024)
      .default(10 * 1024 * 1024),
    STORAGE_ALLOWED_MIME_TYPES: z.string().trim().optional().default(DEFAULT_ALLOWED_MIME_TYPES),
    STORAGE_REQUIRE_SCAN: z.string().optional().default('false'),
    STORAGE_SCAN_PROVIDER: z.enum(['none', 'mock', 'webhook']).default('none'),
    STORAGE_SCAN_WEBHOOK_URL: z.string().trim().optional().default(''),
    STORAGE_PRESIGNED_UPLOAD_TTL_SECONDS: z.coerce.number().int().min(30).max(900).default(300),
    STORAGE_PRESIGNED_DOWNLOAD_TTL_SECONDS: z.coerce.number().int().min(30).max(600).default(120),
  })
  .refine(
    (data) => {
      if (data.NODE_ENV === 'production') {
        return !!data.MONGODB_URI && data.MONGODB_URI.trim().length > 0;
      }
      return true;
    },
    {
      message:
        'MONGODB_URI is strictly required when NODE_ENV is "production". In-memory MongoDB is forbidden in production.',
      path: ['MONGODB_URI'],
    }
  )
  .refine(
    (data) => {
      if (data.NODE_ENV === 'production') {
        return !!data.JWT_SECRET && data.JWT_SECRET.length >= 32;
      }
      return true;
    },
    {
      message: 'JWT_SECRET must be at least 32 characters long in production.',
      path: ['JWT_SECRET'],
    }
  )
  .refine(
    (data) => {
      if (data.NODE_ENV === 'production') {
        return !!data.CSRF_SECRET && data.CSRF_SECRET.length >= 32 && data.CSRF_SECRET !== data.JWT_SECRET;
      }
      return true;
    },
    {
      message: 'CSRF_SECRET must be at least 32 characters long and distinct from JWT_SECRET in production.',
      path: ['CSRF_SECRET'],
    }
  )
  .refine(
    (data) => {
      if (data.NODE_ENV === 'production' && data.EMAIL_ENABLED) {
        return (
          !!data.EMAIL_OUTBOX_ENCRYPTION_KEY &&
          data.EMAIL_OUTBOX_ENCRYPTION_KEY.length >= 32 &&
          data.EMAIL_OUTBOX_ENCRYPTION_KEY !== data.JWT_SECRET
        );
      }
      return true;
    },
    {
      message:
        'EMAIL_OUTBOX_ENCRYPTION_KEY must be at least 32 characters and distinct from JWT_SECRET in production.',
      path: ['EMAIL_OUTBOX_ENCRYPTION_KEY'],
    }
  )
  .refine(
    (data) => {
      if (data.NODE_ENV === 'test' && data.EMAIL_ENABLED && data.EMAIL_PROVIDER !== 'mock') {
        return false;
      }
      return true;
    },
    {
      message: 'Production email providers are forbidden when NODE_ENV is "test".',
      path: ['EMAIL_PROVIDER'],
    }
  )
  .refine(
    (data) => {
      if (data.NODE_ENV === 'production') {
        if (!data.EMAIL_ENABLED) return true;
        if (!data.EMAIL_PROVIDER || data.EMAIL_PROVIDER !== 'resend') return false;
        if (!data.EMAIL_FROM || data.EMAIL_FROM.length < 3 || data.EMAIL_FROM.includes('localhost')) return false;
        if (!data.RESEND_API_KEY || data.RESEND_API_KEY.trim().length < 10) {
          return false;
        }
      } else if (data.EMAIL_ENABLED && (!data.EMAIL_FROM || data.EMAIL_FROM.length < 3)) {
        return false;
      }
      return true;
    },
    {
      message:
        'Production email delivery requires a non-mock EMAIL_PROVIDER, non-localhost EMAIL_FROM, and valid provider credentials (e.g. RESEND_API_KEY).',
      path: ['EMAIL_PROVIDER'],
    }
  )
  .refine(
    (data) => {
      if (data.NODE_ENV === 'test' && data.STORAGE_PROVIDER !== 'mock') {
        return false;
      }
      return true;
    },
    {
      message: 'Real cloud storage providers are forbidden when NODE_ENV is "test".',
      path: ['STORAGE_PROVIDER'],
    }
  )
  .refine(
    (data) => {
      if (data.NODE_ENV === 'production' && data.ATTACHMENTS_ENABLED) {
        if (!data.STORAGE_PROVIDER || data.STORAGE_PROVIDER === 'mock') return false;
        if (!data.STORAGE_BUCKET || data.STORAGE_BUCKET.trim().length < 3) return false;
        if (!data.STORAGE_REGION || data.STORAGE_REGION.trim().length < 2) return false;
        if (!data.STORAGE_ACCESS_KEY_ID || data.STORAGE_ACCESS_KEY_ID.trim().length < 8) return false;
        if (!data.STORAGE_SECRET_ACCESS_KEY || data.STORAGE_SECRET_ACCESS_KEY.trim().length < 8) return false;
        if (data.STORAGE_PROVIDER === 'r2') {
          try {
            const endpointUrl = new URL(data.STORAGE_ENDPOINT);
            if (endpointUrl.protocol !== 'https:') return false;
          } catch {
            return false;
          }
        }
        if (data.STORAGE_ENDPOINT && data.STORAGE_ENDPOINT.trim()) {
          try {
            const endpointUrl = new URL(data.STORAGE_ENDPOINT);
            if (endpointUrl.protocol !== 'https:') return false;
          } catch {
            return false;
          }
        }
      }
      return true;
    },
    {
      message:
        'Production object storage requires a non-mock STORAGE_PROVIDER (s3 or r2), valid STORAGE_BUCKET, STORAGE_REGION, credentials, and HTTPS STORAGE_ENDPOINT for R2.',
      path: ['STORAGE_PROVIDER'],
    }
  )
  .refine(
    (data) => {
      if (!data.ATTACHMENTS_ENABLED) {
        return true;
      }
      if (data.NODE_ENV === 'production' && data.STORAGE_REQUIRE_SCAN === 'true' && data.STORAGE_SCAN_PROVIDER === 'mock') {
        return false;
      }
      if (data.STORAGE_SCAN_PROVIDER === 'webhook') {
        try {
          const url = new URL(data.STORAGE_SCAN_WEBHOOK_URL);
          if (data.NODE_ENV === 'production' && url.protocol !== 'https:') return false;
        } catch {
          return false;
        }
      }
      return true;
    },
    {
      message: 'Invalid malware scanner configuration for STORAGE_SCAN_PROVIDER.',
      path: ['STORAGE_SCAN_PROVIDER'],
    }
  )
  .refine(
    (data) => {
      if (data.NODE_ENV === 'production') {
        if (!data.CLIENT_ORIGIN || data.CLIENT_ORIGIN.trim().length === 0) {
          return false;
        }
        const origins = data.CLIENT_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean);
        if (origins.length === 0) return false;
        return origins.every((o) => !o.includes('localhost') && !o.includes('127.0.0.1'));
      }
      return true;
    },
    {
      message:
        'CLIENT_ORIGIN must be explicitly configured with valid non-localhost production origins when NODE_ENV is "production". Localhost origins are restricted to development.',
      path: ['CLIENT_ORIGIN'],
    }
  )
  .refine(
    (data) => {
      if (data.NODE_ENV === 'production' && data.GOOGLE_CLIENT_ID) {
        if (!data.GOOGLE_CALLBACK_URL || data.GOOGLE_CALLBACK_URL.trim().length === 0) {
          return false;
        }
        try {
          const url = new URL(data.GOOGLE_CALLBACK_URL);
          if (url.protocol !== 'https:') return false;
          if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return false;
        } catch {
          return false;
        }
      }
      return true;
    },
    {
      message:
        'GOOGLE_CALLBACK_URL must be explicitly configured with a valid HTTPS non-localhost URL when GOOGLE_CLIENT_ID is set in production.',
      path: ['GOOGLE_CALLBACK_URL'],
    }
  )
  .refine(
    (data) => {
      if (data.NODE_ENV === 'production' && data.GITHUB_CLIENT_ID) {
        if (!data.GITHUB_CALLBACK_URL || data.GITHUB_CALLBACK_URL.trim().length === 0) {
          return false;
        }
        try {
          const url = new URL(data.GITHUB_CALLBACK_URL);
          if (url.protocol !== 'https:') return false;
          if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return false;
        } catch {
          return false;
        }
      }
      return true;
    },
    {
      message:
        'GITHUB_CALLBACK_URL must be explicitly configured with a valid HTTPS non-localhost URL when GITHUB_CLIENT_ID is set in production.',
      path: ['GITHUB_CALLBACK_URL'],
    }
  );

export function validateEnvironment(sourceEnv = process.env) {
  const nodeEnv = sourceEnv.NODE_ENV || 'development';
  const isProd = nodeEnv === 'production';

  const rawEmailEnabled =
    sourceEnv.EMAIL_ENABLED !== undefined && String(sourceEnv.EMAIL_ENABLED).trim() !== ''
      ? String(sourceEnv.EMAIL_ENABLED).trim().toLowerCase()
      : isProd
        ? 'false'
        : 'true';
  const emailEnabled = rawEmailEnabled === 'true';

  const rawAttachmentsEnabled =
    sourceEnv.ATTACHMENTS_ENABLED !== undefined && String(sourceEnv.ATTACHMENTS_ENABLED).trim() !== ''
      ? String(sourceEnv.ATTACHMENTS_ENABLED).trim().toLowerCase()
      : isProd
        ? 'false'
        : 'true';
  const attachmentsEnabled = rawAttachmentsEnabled === 'true';

  const storageProvider =
    sourceEnv.STORAGE_PROVIDER || (isProd && attachmentsEnabled ? 's3' : 'mock');

  const raw = {
    NODE_ENV: nodeEnv,
    PORT: sourceEnv.PORT || '5000',
    JWT_SECRET: sourceEnv.JWT_SECRET || (isProd ? undefined : devFallbackJwtSecret),
    CSRF_SECRET: sourceEnv.CSRF_SECRET || (isProd ? undefined : devFallbackCsrfSecret),
    MONGODB_URI: sourceEnv.MONGODB_URI,
    DB_SERVER_SELECTION_TIMEOUT_MS: sourceEnv.DB_SERVER_SELECTION_TIMEOUT_MS || 15000,
    CLUBRELAY_USE_MEMORY_DB: sourceEnv.CLUBRELAY_USE_MEMORY_DB || 'false',
    CLIENT_ORIGIN:
      sourceEnv.CLIENT_ORIGIN || (isProd ? undefined : 'http://localhost:5173'),
    ALLOW_SEED_IN_PROD: sourceEnv.ALLOW_SEED_IN_PROD || 'false',
    TRUST_PROXY: sourceEnv.TRUST_PROXY,
    GOOGLE_CLIENT_ID: sourceEnv.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: sourceEnv.GOOGLE_CLIENT_SECRET,
    GOOGLE_CALLBACK_URL: sourceEnv.GOOGLE_CALLBACK_URL,
    GITHUB_CLIENT_ID: sourceEnv.GITHUB_CLIENT_ID,
    GITHUB_CLIENT_SECRET: sourceEnv.GITHUB_CLIENT_SECRET,
    GITHUB_CALLBACK_URL: sourceEnv.GITHUB_CALLBACK_URL,
    EMAIL_ENABLED: rawEmailEnabled,
    EMAIL_PROVIDER:
      sourceEnv.EMAIL_PROVIDER || (isProd ? (emailEnabled ? 'resend' : 'disabled') : 'mock'),
    EMAIL_FROM:
      sourceEnv.EMAIL_FROM || (isProd ? '' : 'ClubRelay <noreply@localhost>'),
    EMAIL_REPLY_TO: sourceEnv.EMAIL_REPLY_TO || '',
    RESEND_API_KEY: sourceEnv.RESEND_API_KEY || '',
    EMAIL_OUTBOX_ENCRYPTION_KEY:
      sourceEnv.EMAIL_OUTBOX_ENCRYPTION_KEY || (isProd ? '' : devFallbackOutboxKey),
    EMAIL_WORKER_SECRET: sourceEnv.EMAIL_WORKER_SECRET || '',
    PLATFORM_ADMIN_BOOTSTRAP_ENABLED: sourceEnv.PLATFORM_ADMIN_BOOTSTRAP_ENABLED || 'false',
    PLATFORM_ADMIN_BOOTSTRAP_SECRET: sourceEnv.PLATFORM_ADMIN_BOOTSTRAP_SECRET || '',
    ATTACHMENTS_ENABLED: rawAttachmentsEnabled,
    STORAGE_PROVIDER: storageProvider,
    STORAGE_BUCKET:
      sourceEnv.STORAGE_BUCKET || (isProd && attachmentsEnabled ? '' : 'clubrelay-local-mock'),
    STORAGE_REGION:
      sourceEnv.STORAGE_REGION || (storageProvider === 'r2' ? 'auto' : 'us-east-1'),
    STORAGE_ENDPOINT: sourceEnv.STORAGE_ENDPOINT || '',
    STORAGE_ACCESS_KEY_ID: sourceEnv.STORAGE_ACCESS_KEY_ID || '',
    STORAGE_SECRET_ACCESS_KEY: sourceEnv.STORAGE_SECRET_ACCESS_KEY || '',
    STORAGE_MAX_FILE_SIZE_BYTES: sourceEnv.STORAGE_MAX_FILE_SIZE_BYTES || 10 * 1024 * 1024,
    STORAGE_ALLOWED_MIME_TYPES:
      sourceEnv.STORAGE_ALLOWED_MIME_TYPES || DEFAULT_ALLOWED_MIME_TYPES,
    STORAGE_REQUIRE_SCAN: sourceEnv.STORAGE_REQUIRE_SCAN || 'false',
    STORAGE_SCAN_PROVIDER:
      sourceEnv.STORAGE_SCAN_PROVIDER || (nodeEnv === 'test' ? 'mock' : 'none'),
    STORAGE_SCAN_WEBHOOK_URL: sourceEnv.STORAGE_SCAN_WEBHOOK_URL || '',
    STORAGE_PRESIGNED_UPLOAD_TTL_SECONDS:
      sourceEnv.STORAGE_PRESIGNED_UPLOAD_TTL_SECONDS || 300,
    STORAGE_PRESIGNED_DOWNLOAD_TTL_SECONDS:
      sourceEnv.STORAGE_PRESIGNED_DOWNLOAD_TTL_SECONDS || 120,
  };

  return envSchema.safeParse(raw);
}

const parsed = validateEnvironment(process.env);

if (!parsed.success) {
  const errorDetails = parsed.error.issues
    .map((issue) => `[${issue.path.join('.')}]: ${issue.message}`)
    .join('\n  ');
  console.error('[CRITICAL CONFIG ERROR] Startup environment validation failed:\n  ' + errorDetails);
  throw new Error(`Startup environment validation failed:\n  ${errorDetails}`);
}

export const env = parsed.data;
