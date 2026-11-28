import { connectDB, disconnectDB } from '../config/db.js';
import { cleanOrphanedAttachments } from '../services/attachmentCleanupService.js';

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const clubArg = args.find((a) => a.startsWith('--clubId='));
  const clubId = clubArg ? clubArg.split('=')[1] : null;

  await connectDB();
  try {
    const report = await cleanOrphanedAttachments({
      dryRun: !apply,
      apply,
      clubId,
    });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await disconnectDB();
  }
}

if (process.argv[1] && process.argv[1].endsWith('cleanOrphanedAttachments.js')) {
  main().catch((err) => {
    console.error('[Orphan Attachment Cleanup Error]:', err);
    process.exit(1);
  });
}

