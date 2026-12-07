import { loadServerEnv } from '../bootstrap/loadEnv.js';
import { createLogger } from '../common/logger.js';

loadServerEnv();

const log = createLogger('migrate');
const { runMigrations, getMigrationStatus } = await import('../migrations/runner.js');
const { closePlatformDb } = await import('../services/platformDb.js');

const statusOnly = process.argv.includes('--status');

try {
  if (statusOnly) {
    const status = await getMigrationStatus();
    console.log(JSON.stringify(status, null, 2));
  } else {
    const result = await runMigrations({ logger: log });
    console.log(`已执行迁移：${result.executed.length ? result.executed.join(', ') : '无'}`);
    console.log(JSON.stringify(result.status, null, 2));
  }
} catch (error) {
  log.error(error.message);
  process.exitCode = 1;
} finally {
  await closePlatformDb();
}
