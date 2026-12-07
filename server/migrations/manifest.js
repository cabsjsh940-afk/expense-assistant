/**
 * 迁移清单
 *
 * 新增迁移：
 * 1. 在 server/migrations/ 下按 `NNN_name.sql` 命名；
 * 2. SQL 必须幂等（IF NOT EXISTS / ON CONFLICT / WHERE NOT EXISTS）；
 * 3. 在 PG_MIGRATIONS 中登记。
 */
export const PG_MIGRATIONS = [
  { version: '001_init', file: '001_init.sql' },
  { version: '002_assistant', file: '002_assistant.sql' },
];
