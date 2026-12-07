import express from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { loadServerEnv } from './bootstrap/loadEnv.js';
import { createLogger } from './common/logger.js';
import { createRequireAuth, createRequirePermission } from './bootstrap/authMiddleware.js';
import { attachAuthUser } from './routes/authRoutes.js';
import createAuthRoutes from './routes/authRoutes.js';
import { healthRoutes } from './routes/healthRoutes.js';
import createAssistantRoutes from './routes/assistantRoutes.js';
import { asyncHandler, errorHandler, notFoundHandler } from './services/errorResponse.js';
import { cleanupExpiredSessions, ensureDefaultAdmin, hasPermission } from './services/authService.js';
import { checkPlatformDb, closePlatformDb } from './services/platformDb.js';
import { runMigrations } from './migrations/runner.js';

loadServerEnv();

const log = createLogger('server');
const PORT = Number(process.env.PORT || 3000);
const requireAuth = createRequireAuth();
const requirePermission = createRequirePermission(hasPermission);

const app = express();
app.set('trust proxy', 1);

const allowedOrigins = String(process.env.CORS_ORIGINS || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
app.use(cors({ origin: allowedOrigins.length ? allowedOrigins : true, credentials: true }));
app.use(express.json({ limit: '2mb' }));

// 健康检查不依赖登录态
app.use('/health', healthRoutes);

// 每个 /api 请求解析一次会话
app.use('/api', asyncHandler(attachAuthUser));

const loginLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too_many_requests', message: '登录尝试过于频繁，请稍后再试' },
});

app.use('/api/auth', createAuthRoutes({ loginLimiter }));
app.use('/api/assistant', createAssistantRoutes({ requireAuth, requirePermission }));

app.use('/api', notFoundHandler);
app.use(errorHandler);

async function waitForDatabase(retries = 15, delayMs = 2000) {
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      await checkPlatformDb();
      log.info('数据库连接正常');
      return;
    } catch (error) {
      log.warn(`数据库未就绪（${attempt}/${retries}）：${error.message}`);
      if (attempt === retries) { throw error; }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

async function bootstrap() {
  await waitForDatabase();
  await runMigrations({ logger: log });
  await ensureDefaultAdmin();
  await cleanupExpiredSessions();

  const server = app.listen(PORT, '0.0.0.0', () => {
    log.info(`服务已启动：http://0.0.0.0:${PORT}`);
  });

  const shutdown = (signal) => {
    log.info(`收到 ${signal}，开始优雅退出`);
    server.close(async () => {
      await closePlatformDb().catch(() => {});
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch((error) => {
  log.error('启动失败', error);
  process.exit(1);
});
