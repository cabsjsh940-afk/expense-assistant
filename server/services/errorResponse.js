import { createLogger } from '../common/logger.js';

const log = createLogger('http');

/** 包裹 async 路由，异常统一交给 errorHandler */
export function asyncHandler(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

export function sendError(res, status, code, message) {
  return res.status(status).json({ error: code, message });
}

export function notFoundHandler(req, res) {
  return res.status(404).json({ error: 'not_found', message: `接口不存在：${req.method} ${req.originalUrl}` });
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(error, req, res, next) {
  if (res.headersSent) {return;}
  const status = Number(error?.status) || 500;
  const code = error?.code || (status >= 500 ? 'internal_error' : 'bad_request');
  const message = status >= 500 ? '服务暂时不可用，请稍后重试' : (error?.message || '请求处理失败');
  if (status >= 500) {
    log.error(`${req.method} ${req.originalUrl}`, error);
  }
  res.status(status).json({ error: code, message });
}
