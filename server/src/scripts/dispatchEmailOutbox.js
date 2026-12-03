import mongoose from 'mongoose';
import { pathToFileURL } from 'url';
import { connectDB, disconnectDB } from '../config/db.js';
import { env } from '../config/env.js';
import { dispatchOutboxBatch } from '../services/emailService.js';

function parseLimitArg() {
  const hit = process.argv.find((a) => a.startsWith('--limit='));
  const num = hit ? Number.parseInt(hit.slice('--limit='.length), 10) : 50;
  return Number.isFinite(num) && num > 0 ? Math.min(num, 200) : 50;
}

async function runWorker() {
  if (!env.EMAIL_ENABLED) {
    console.log('[EmailOutboxWorker] EMAIL_ENABLED=false; skipping outbox dispatch.');
    return;
  }

  const limit = parseLimitArg();
  await connectDB();
  try {
    const results = await dispatchOutboxBatch({ limit });
    const sent = results.filter((r) => r.status === 'SENT').length;
    const failed = results.filter((r) => r.status === 'FAILED').length;
    const retry = results.filter((r) => r.status === 'PENDING').length;
    console.log(
      `[EmailOutboxWorker] Processed ${results.length} jobs (sent=${sent}, pendingRetry=${retry}, failed=${failed}).`
    );
  } finally {
    await disconnectDB();
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runWorker().catch((err) => {
    console.error('[EmailOutboxWorker Error]:', err.message);
    process.exit(1);
  });
}

