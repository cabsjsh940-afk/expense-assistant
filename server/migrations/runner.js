/**
 * 数据库迁移执行器
 *
 * - 以 sys.schema_migrations 记录已执行版本与文件校验和；
 * - 每条迁移在独立事务中执行，失败即回滚并中止后续迁移；
 * - 已执行迁移的文件内容变化时报告 drift：应新增迁移，而不是修改历史文件。
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPlatformDbPool } from '../services/platformDb.js';
import { PG_MIGRATIONS } from './manifest.js';

const MIGRATIONS_DIR = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_TABLE = 'sys.schema_migrations';

function checksumOf(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

async function readMigrationFile(file) {
  const content = await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
  return { content, checksum: checksumOf(content) };
}

export async function ensureMigrationTable(db = getPlatformDbPool()) {
  await db.query('CREATE SCHEMA IF NOT EXISTS sys');
  await db.query(`
    CREATE TABLE IF NOT EXISTS ${MIGRATION_TABLE} (
      version     TEXT PRIMARY KEY,
      checksum    TEXT NOT NULL,
      applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      duration_ms INTEGER NOT NULL DEFAULT 0
    )
  `);
}

export async function getMigrationStatus() {
  const db = getPlatformDbPool();
  await ensureMigrationTable(db);
  const { rows } = await db.query(`SELECT version, checksum, applied_at FROM ${MIGRATION_TABLE}`);
  const appliedByVersion = new Map(rows.map((row) => [row.version, row]));

  const applied = [];
  const pending = [];
  const drift = [];

  for (const migration of PG_MIGRATIONS) {
    const { checksum } = await readMigrationFile(migration.file);
    const record = appliedByVersion.get(migration.version);
    if (!record) {
      pending.push(migration);
    } else if (record.checksum !== checksum) {
      drift.push({ ...migration, expected: record.checksum, actual: checksum });
      applied.push({ ...migration, applied_at: record.applied_at });
    } else {
      applied.push({ ...migration, applied_at: record.applied_at });
    }
  }

  return { applied, pending, drift };
}

export async function runMigrations({ logger } = {}) {
  const pool = getPlatformDbPool();
  await ensureMigrationTable(pool);

  const { rows } = await pool.query(`SELECT version, checksum FROM ${MIGRATION_TABLE}`);
  const applied = new Map(rows.map((row) => [row.version, row.checksum]));
  const executed = [];

  for (const migration of PG_MIGRATIONS) {
    const { content, checksum } = await readMigrationFile(migration.file);
    if (applied.has(migration.version)) {
      if (applied.get(migration.version) !== checksum) {
        logger?.warn?.(`迁移 ${migration.version} 的文件内容已变化（drift），请新增迁移而不是修改历史文件`);
      }
      continue;
    }

    const startedAt = Date.now();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(content);
      await client.query(
        `INSERT INTO ${MIGRATION_TABLE} (version, checksum, duration_ms) VALUES ($1, $2, $3)`,
        [migration.version, checksum, Date.now() - startedAt],
      );
      await client.query('COMMIT');
      executed.push(migration.version);
      logger?.info?.(`迁移已执行：${migration.version}（${Date.now() - startedAt}ms）`);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw new Error(`迁移 ${migration.version} 执行失败：${error.message}`);
    } finally {
      client.release();
    }
  }

  return { executed, status: await getMigrationStatus() };
}
