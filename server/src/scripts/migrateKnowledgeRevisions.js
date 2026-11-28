import mongoose from 'mongoose';
import { connectDB, disconnectDB, redactConnectionString } from '../config/db.js';
import { env } from '../config/env.js';
import { migrateKnowledgeRevisions } from '../services/knowledgeRevisionMigrationService.js';

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const clubArg = args.find((a) => a.startsWith('--clubId='));
  const clubId = clubArg ? clubArg.split('=')[1] : null;

  await connectDB();
  try {
    const dbUri = mongoose.connection.client?.s?.url || env.MONGODB_URI || 'unknown';
    console.log(`[KnowledgeRevision Migration] DB: ${redactConnectionString(dbUri)} | mode=${apply ? 'APPLY' : 'DRY_RUN'}`);
    const report = await migrateKnowledgeRevisions({
      dryRun: !apply,
      apply,
      clubId,
    });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await disconnectDB();
  }
}

if (process.argv[1] && process.argv[1].endsWith('migrateKnowledgeRevisions.js')) {
  main().catch((err) => {
    console.error('[KnowledgeRevision Migration Error]:', err);
    process.exit(1);
  });
}

