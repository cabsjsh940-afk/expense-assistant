import pg from 'pg';
import { createLogger } from '../common/logger.js';

const { Pool } = pg;
const log = createLogger('platformDb');

let pool = null;

function readConfig() {
  return {
    host: process.env.AUTH_DB_HOST || process.env.POSTGRES_HOST || '127.0.0.1',
    port: Number(process.env.AUTH_DB_PORT || process.env.POSTGRES_PORT || 5433),
    database: process.env.AUTH_DB_DATABASE || process.env.POSTGRES_DB || 'app_starter',
    user: process.env.AUTH_DB_USER || process.env.POSTGRES_USER || 'app',
    password: process.env.AUTH_DB_PASSWORD || process.env.POSTGRES_PASSWORD || 'app',
  };
}

export function getPlatformDbPool() {
  if (!pool) {
    pool = new Pool({
      ...readConfig(),
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });
    pool.on('error', (error) => {
      log.error('[platform-db] 空闲连接异常:', error.message);
    });
  }
  return pool;
}

export async function withPlatformDb(handler) {
  const client = await getPlatformDbPool().connect();
  try {
    return await handler(client);
  } finally {
    client.release();
  }
}

export async function withPlatformDbTransaction(handler) {
  const client = await getPlatformDbPool().connect();
  try {
    await client.query('BEGIN');
    const result = await handler(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // 回滚失败不覆盖原始错误
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function checkPlatformDb() {
  await getPlatformDbPool().query('SELECT 1');
}

export async function closePlatformDb() {
  if (!pool) {return;}
  await pool.end();
  pool = null;
}
