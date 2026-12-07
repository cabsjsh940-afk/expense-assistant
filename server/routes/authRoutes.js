import { Router } from 'express';
import { asyncHandler } from '../services/errorResponse.js';
import {
  authenticate,
  createSession,
  deleteSession,
  getUserBySessionToken,
  SESSION_MAX_AGE_MS,
} from '../services/authService.js';

function getCookieName() {
  return process.env.SESSION_COOKIE_NAME || 'app_starter_session';
}

function parseCookies(header) {
  const cookies = {};
  String(header || '').split(';').forEach((part) => {
    const trimmed = part.trim();
    if (!trimmed) {return;}
    const index = trimmed.indexOf('=');
    if (index <= 0) {return;}
    const key = trimmed.slice(0, index);
    const value = trimmed.slice(index + 1);
    try {
      cookies[decodeURIComponent(key)] = decodeURIComponent(value);
    } catch {
      cookies[key] = value;
    }
  });
  return cookies;
}

export function getSessionToken(req) {
  return parseCookies(req.headers.cookie)[getCookieName()] || '';
}

function isSecureRequest(req) {
  if (req.secure) {return true;}
  return String(req.headers['x-forwarded-proto'] || '').includes('https');
}

function cookieOptions(req) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(req),
    path: '/',
    maxAge: SESSION_MAX_AGE_MS,
  };
}

/** 每个 /api 请求解析一次登录态，失败不阻断（后续中间件自行判断） */
export async function attachAuthUser(req, res, next) {
  try {
    req.authUser = await getUserBySessionToken(getSessionToken(req));
  } catch {
    req.authUser = null;
  }
  next();
}

export default function createAuthRoutes({ loginLimiter } = {}) {
  const router = Router();

  router.post(
    '/login',
    ...(loginLimiter ? [loginLimiter] : []),
    asyncHandler(async (req, res) => {
      const username = String(req.body?.username || '').trim();
      const password = String(req.body?.password || '');
      if (!username || !password) {
        return res.status(400).json({ error: 'invalid_params', message: '请输入账号和密码' });
      }

      const user = await authenticate(username, password);
      if (!user) {
        return res.status(401).json({ error: 'invalid_credentials', message: '账号或密码错误' });
      }

      const { token } = await createSession(user.id);
      res.cookie(getCookieName(), token, cookieOptions(req));
      return res.json({ user });
    }),
  );

  router.post(
    '/logout',
    asyncHandler(async (req, res) => {
      await deleteSession(getSessionToken(req));
      res.clearCookie(getCookieName(), { path: '/' });
      res.status(204).end();
    }),
  );

  router.get('/me', (req, res) => {
    if (!req.authUser) {
      return res.status(401).json({ error: 'unauthorized', message: '未登录' });
    }
    return res.json({ user: req.authUser });
  });

  return router;
}
