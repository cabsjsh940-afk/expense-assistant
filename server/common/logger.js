function timestamp() {
  return new Date().toISOString();
}

/**
 * 结构化日志：统一带时间、级别与模块名。
 * 业务代码禁止裸 console.log，避免日志无法检索。
 */
export function createLogger(scope) {
  const write = (level, args) => {
    const prefix = `[${timestamp()}] [${level.toUpperCase()}] [${scope}]`;
    if (level === 'error') {
      console.error(prefix, ...args);
      return;
    }
    if (level === 'warn') {
      console.warn(prefix, ...args);
      return;
    }
    console.log(prefix, ...args);
  };

  return {
    info: (...args) => write('info', args),
    warn: (...args) => write('warn', args),
    error: (...args) => write('error', args),
    debug: (...args) => {
      if (process.env.NODE_ENV !== 'production') {write('debug', args);}
    },
  };
}
