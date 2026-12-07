import crypto from 'node:crypto';
import { getPlatformDbPool } from './platformDb.js';
import { createLogger } from '../common/logger.js';

const log = createLogger('auth');
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {return false;}
  const [, salt, expected] = parts;
  const actual = crypto.scryptSync(password, salt, 64).toString('hex');
  const a = Buffer.from(actual, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length) {return false;}
  return crypto.timingSafeEqual(a, b);
}

function mapUser(row) {
  return {
    id: Number(row.id),
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    status: row.status || 'active',
    isSuperAdmin: row.role === 'admin',
    permissionKeys: Array.isArray(row.permission_keys) ? row.permission_keys : [],
  };
}

export async function ensureDefaultAdmin() {
  const username = String(process.env.SUPER_ADMIN_USERNAME || '').trim();
  const password = String(process.env.SUPER_ADMIN_PASSWORD || '').trim();
  if (!username || !password) {
    log.warn('未配置 SUPER_ADMIN_USERNAME / SUPER_ADMIN_PASSWORD，跳过默认管理员初始化');
    return;
  }

  const db = getPlatformDbPool();
  const { rows } = await db.query('SELECT id FROM sys.app_user WHERE username = $1', [username]);
  if (rows.length > 0) {return;}

  await db.query(
    `INSERT INTO sys.app_user (username, display_name, password_hash, role, permission_keys)
     VALUES ($1, $2, $3, 'admin', $4)`,
    [username, username, hashPassword(password), []],
  );
  log.info(`已创建默认管理员：${username}`);
}

export async function authenticate(username, password) {
  const db = getPlatformDbPool();
  const { rows } = await db.query(
    `SELECT id, username, display_name, password_hash, role, status, permission_keys
       FROM sys.app_user WHERE username = $1 AND status = 'active'`,
    [username],
  );
  const row = rows[0];
  if (!row) {return null;}
  if (!verifyPassword(password, row.password_hash)) {return null;}
  await db.query('UPDATE sys.app_user SET last_login_at = NOW() WHERE id = $1', [row.id]);
  return mapUser(row);
}

export async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await getPlatformDbPool().query(
    'INSERT INTO sys.session (token, user_id, expires_at) VALUES ($1, $2, $3)',
    [token, userId, expiresAt],
  );
  return { token, expiresAt };
}

export async function getUserBySessionToken(token) {
  if (!token) {return null;}
  const db = getPlatformDbPool();
  const { rows } = await db.query(
    `SELECT u.id, u.username, u.display_name, u.role, u.status, u.permission_keys, s.expires_at
       FROM sys.session s
       JOIN sys.app_user u ON u.id = s.user_id
      WHERE s.token = $1 AND u.status = 'active'`,
    [token],
  );
  const row = rows[0];
  if (!row) {return null;}
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await db.query('DELETE FROM sys.session WHERE token = $1', [token]);
    return null;
  }
  return mapUser(row);
}

export async function deleteSession(token) {
  if (!token) {return;}
  await getPlatformDbPool().query('DELETE FROM sys.session WHERE token = $1', [token]);
}

export async function cleanupExpiredSessions() {
  await getPlatformDbPool().query('DELETE FROM sys.session WHERE expires_at <= NOW()');
}

export function hasPermission(user, permissionKey) {
  if (!user) {return false;}
  if (user.isSuperAdmin) {return true;}
  return (user.permissionKeys || []).includes(permissionKey);
}

export const SESSION_MAX_AGE_MS = SESSION_TTL_MS;
