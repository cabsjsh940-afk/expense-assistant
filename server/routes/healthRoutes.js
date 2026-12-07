import { Router } from 'express';
import { checkPlatformDb } from '../services/platformDb.js';

export const healthRoutes = Router();

healthRoutes.get('/live', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

healthRoutes.get('/ready', async (req, res) => {
  try {
    await checkPlatformDb();
    res.json({ status: 'ready', database: 'connected' });
  } catch (error) {
    res.status(503).json({
      status: 'not_ready',
      database: 'disconnected',
      message: error?.message || '数据库不可用',
    });
  }
});
