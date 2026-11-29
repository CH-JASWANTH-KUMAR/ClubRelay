import mongoose from 'mongoose';
import { pathToFileURL } from 'url';
import { connectDB, disconnectDB } from '../config/db.js';
import { bootstrapPlatformAdmin } from '../services/bootstrapService.js';

function parseArgValue(flag) {
  const prefix = `${flag}=`;
  const hit = process.argv.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : '';
}

async function runCli() {
  const email = parseArgValue('--email');
  const campusSlug = parseArgValue('--campus') || null;
  const providedSecret = process.env.PLATFORM_ADMIN_BOOTSTRAP_SECRET_INPUT || parseArgValue('--secret');

  if (!email) {
    console.error('Usage: node src/scripts/bootstrapPlatformAdmin.js --email=<verified-email> [--campus=<slug>]');
    process.exit(1);
  }

  await connectDB();
  try {
    const promoted = await bootstrapPlatformAdmin({
      email,
      campusSlug,
      providedSecret,
    });
    console.log(`[Bootstrap] Promoted verified user ${promoted._id} to PLATFORM_ADMIN.`);
  } finally {
    await disconnectDB();
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    console.error('[Bootstrap Error]:', err.code || 'BOOTSTRAP_FAILED', err.message);
    process.exit(1);
  });
}

