import crypto from 'crypto';
import { env } from '../config/env.js';
import { EmailOutbox } from '../models/index.js';
import { renderEmailTemplate } from './emailTemplates.js';

const MOCK_SENT_MESSAGES = [];
let mockFailureHook = null;

function deriveOutboxKey() {
  return crypto
    .createHash('sha256')
    .update(String(env.EMAIL_OUTBOX_ENCRYPTION_KEY))
    .digest();
}

export function encryptEmailPayload(payload) {
  const key = deriveOutboxKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const serialized = JSON.stringify(payload || {});
  const ciphertext = Buffer.concat([cipher.update(serialized, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    iv: iv.toString('hex'),
    authTag: authTag.toString('hex'),
    ciphertext: ciphertext.toString('hex'),
  };
}

export function decryptEmailPayload(encryptedPayload) {
  const key = deriveOutboxKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(encryptedPayload.iv, 'hex')
  );
  decipher.setAuthTag(Buffer.from(encryptedPayload.authTag, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encryptedPayload.ciphertext, 'hex')),
    decipher.final(),
  ]).toString('utf8');
  return JSON.parse(decrypted);
}

/**
 * Email Delivery Providers
 */
class MockEmailProvider {
  constructor() {
    this.name = 'mock';
  }

  async send({ to, from, replyTo, subject, html, text, template }) {
    if (typeof mockFailureHook === 'function') {
      await mockFailureHook({ to, template, subject });
    }
    const messageId = `mock_${crypto.randomBytes(10).toString('hex')}`;
    MOCK_SENT_MESSAGES.push({
      messageId,
      to,
      from,
      replyTo,
      subject,
      html,
      text,
      template,
      sentAt: new Date(),
    });
    return { messageId };
  }
}

class ResendEmailProvider {
  constructor({ apiKey }) {
    if (!apiKey || apiKey.trim().length < 10) {
      const err = new Error('RESEND_API_KEY is missing or invalid.');
      err.code = 'EMAIL_PROVIDER_MISCONFIGURED';
      throw err;
    }
    this.apiKey = apiKey;
    this.name = 'resend';
  }

  async send({ to, from, replyTo, subject, html, text }) {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [to],
        ...(replyTo ? { reply_to: replyTo } : {}),
        subject,
        html,
        text,
      }),
    });

    if (!response.ok) {
      const err = new Error(`Resend API error (${response.status})`);
      err.code = `RESEND_HTTP_${response.status}`;
      throw err;
    }

    const data = await response.json();
    return { messageId: data?.id || '' };
  }
}

export function getActiveEmailProvider() {
  if (!env.EMAIL_ENABLED) {
    const err = new Error('Email delivery is temporarily unavailable.');
    err.code = 'EMAIL_DISABLED';
    err.statusCode = 503;
    throw err;
  }

  if (env.NODE_ENV === 'test' || env.EMAIL_PROVIDER === 'mock') {
    if (env.NODE_ENV === 'production') {
      const err = new Error('Mock email provider cannot be used in production.');
      err.code = 'EMAIL_PROVIDER_INVALID_IN_PROD';
      throw err;
    }
    return new MockEmailProvider();
  }

  if (env.EMAIL_PROVIDER === 'resend') {
    return new ResendEmailProvider({ apiKey: env.RESEND_API_KEY });
  }

  const err = new Error(`Unsupported email provider: ${env.EMAIL_PROVIDER}`);
  err.code = 'EMAIL_PROVIDER_UNSUPPORTED';
  throw err;
}

export function getSentMockEmails() {
  return [...MOCK_SENT_MESSAGES];
}

export function clearSentMockEmails() {
  MOCK_SENT_MESSAGES.length = 0;
}

export function setMockEmailFailureHook(hook) {
  mockFailureHook = typeof hook === 'function' ? hook : null;
}

function computeNextRetryDate(attempts, baseDelayMs = 30000, maxDelayMs = 3600000) {
  const exponential = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempts - 1));
  const jitter = Math.floor(Math.random() * Math.min(10000, exponential * 0.25));
  return new Date(Date.now() + exponential + jitter);
}

/**
 * Enqueue a transactional email in the durable outbox with encrypted token payload.
 */
export async function enqueueEmail({
  recipient,
  template,
  payload = {},
  campusId = null,
  clubId = null,
  userId = null,
  maxAttempts = 5,
  nextAttemptAt = new Date(),
  dedupeKey = undefined,
  session = null,
}) {
  if (!env.EMAIL_ENABLED) {
    return {
      skipped: true,
      disabled: true,
      status: 'EMAIL_DISABLED',
      code: 'EMAIL_DISABLED',
    };
  }

  const normalizedRecipient = String(recipient || '').trim().toLowerCase();
  if (!normalizedRecipient) {
    throw new Error('Email recipient is required.');
  }

  if (dedupeKey) {
    const existingQuery = EmailOutbox.findOne({ dedupeKey });
    if (session) existingQuery.session(session);
    const existing = await existingQuery.lean();
    if (existing) return existing;
  }

  const renderedMeta = renderEmailTemplate(template, payload);
  const encryptedPayload = encryptEmailPayload(payload);

  const doc = {
    campusId,
    clubId,
    userId,
    recipient: normalizedRecipient,
    template,
    ...(dedupeKey ? { dedupeKey } : {}),
    subject: renderedMeta.subject,
    encryptedPayload,
    status: 'PENDING',
    attempts: 0,
    maxAttempts,
    nextAttemptAt,
  };

  try {
    if (session) {
      const [created] = await EmailOutbox.create([doc], { session });
      return created;
    }
    return await EmailOutbox.create(doc);
  } catch (err) {
    if (dedupeKey && err?.code === 11000) {
      return EmailOutbox.findOne({ dedupeKey });
    }
    throw err;
  }
}

/**
 * Atomically claim and dispatch one outbox item.
 */
export async function processNextOutboxJob({ staleLockMs = 5 * 60 * 1000 } = {}) {
  if (!env.EMAIL_ENABLED) {
    return null;
  }

  const now = new Date();
  const staleCutoff = new Date(now.getTime() - staleLockMs);

  const claimed = await EmailOutbox.findOneAndUpdate(
    {
      nextAttemptAt: { $lte: now },
      $or: [
        { status: 'PENDING' },
        { status: 'PROCESSING', processingLockedAt: { $lte: staleCutoff } },
      ],
    },
    {
      $set: {
        status: 'PROCESSING',
        processingLockedAt: now,
        lastAttemptAt: now,
      },
      $inc: { attempts: 1 },
    },
    {
      sort: { nextAttemptAt: 1, _id: 1 },
      new: true,
    }
  );

  if (!claimed) {
    return null;
  }

  try {
    const provider = getActiveEmailProvider();
    const payload = decryptEmailPayload(claimed.encryptedPayload);
    const { subject, html, text } = renderEmailTemplate(claimed.template, payload);

    const delivery = await provider.send({
      to: claimed.recipient,
      from: env.EMAIL_FROM,
      replyTo: env.EMAIL_REPLY_TO || undefined,
      subject,
      html,
      text,
      template: claimed.template,
    });

    const updated = await EmailOutbox.findOneAndUpdate(
      { _id: claimed._id, status: 'PROCESSING' },
      {
        $set: {
          status: 'SENT',
          sentAt: new Date(),
          processingLockedAt: null,
          provider: provider.name,
          providerMessageId: delivery?.messageId || '',
          lastErrorCode: '',
          lastErrorMessage: '',
        },
      },
      { new: true }
    );

    return updated;
  } catch (err) {
    const exhausted = claimed.attempts >= (claimed.maxAttempts || 5);
    const errorCode = String(err?.code || 'EMAIL_DELIVERY_FAILED').slice(0, 64);
    const safeErrorMessage = `Delivery failed (${errorCode})`;

    const updated = await EmailOutbox.findOneAndUpdate(
      { _id: claimed._id, status: 'PROCESSING' },
      {
        $set: {
          status: exhausted ? 'FAILED' : 'PENDING',
          processingLockedAt: null,
          nextAttemptAt: exhausted ? null : computeNextRetryDate(claimed.attempts),
          lastErrorCode: errorCode,
          lastErrorMessage: safeErrorMessage,
        },
      },
      { new: true }
    );

    return updated;
  }
}

/**
 * Drain up to `limit` due outbox messages synchronously (used by CLI worker, endpoint, or tests).
 */
export async function dispatchOutboxBatch({ limit = 25 } = {}) {
  if (!env.EMAIL_ENABLED) {
    return [];
  }

  const results = [];
  for (let i = 0; i < limit; i += 1) {
    const job = await processNextOutboxJob();
    if (!job) break;
    results.push({
      id: job._id.toString(),
      status: job.status,
      template: job.template,
      attempts: job.attempts,
    });
  }
  return results;
}

/**
 * Enqueue a job and trigger immediate best-effort delivery without holding any caller transaction open.
 */
export async function enqueueAndAttemptDelivery(options) {
  if (!env.EMAIL_ENABLED) {
    return { outbox: null, deliveryStatus: 'EMAIL_DISABLED', disabled: true };
  }

  const outboxDoc = await enqueueEmail(options);
  let deliveryStatus = 'QUEUED';

  if (!options?.session) {
    const processed = await dispatchOutboxBatch({ limit: 1 });
    const match = processed.find((r) => r.id === outboxDoc._id.toString());
    if (match?.status === 'SENT') deliveryStatus = 'SENT';
    else if (match?.status === 'FAILED') deliveryStatus = 'FAILED';
  }

  return { outbox: outboxDoc, deliveryStatus };
}

