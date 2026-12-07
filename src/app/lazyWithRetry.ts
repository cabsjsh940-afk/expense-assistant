import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

/**
 * 动态分包加载超时错误。
 * 跨境弱网下大文件可能长时间挂起，必须显式超时，避免 Suspense 永久转圈。
 */
export class ChunkLoadTimeoutError extends Error {
  readonly chunkLabel: string;

  constructor(chunkLabel: string, timeoutMs: number) {
    super(`模块加载超时（${chunkLabel}，${Math.round(timeoutMs / 1000)}s）`);
    this.name = 'ChunkLoadTimeoutError';
    this.chunkLabel = chunkLabel;
  }
}

/** 判断是否为分包加载失败/超时，用于展示可重试的明确错误而不是无限加载。 */
export function isChunkLoadFailure(error: unknown): boolean {
  if (error instanceof ChunkLoadTimeoutError) {return true;}
  const message = error instanceof Error ? error.message : String(error || '');
  return /Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk .* failed|模块加载超时/i.test(message);
}

interface LazyWithRetryOptions {
  /** 错误提示中展示的模块名称 */
  label?: string;
  /** 单次加载超时时间，默认 30s */
  timeoutMs?: number;
  /** 超时或失败后的额外重试次数，默认 2 次 */
  retries?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_RETRIES = 2;
const RETRY_DELAY_MS = 800;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ChunkLoadTimeoutError(label, timeoutMs)), timeoutMs);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 带超时与重试的 React.lazy。
 * 弱网环境下首次分包请求失败或挂起时，会自动重试；最终失败由就近的 ErrorBoundary 展示明确提示。
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
  options: LazyWithRetryOptions = {},
): LazyExoticComponent<T> {
  const {
    label = '页面模块',
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retries = DEFAULT_RETRIES,
  } = options;

  return lazy(async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        return await withTimeout(factory(), timeoutMs, label);
      } catch (error) {
        lastError = error;
        if (attempt < retries) {
          await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS * (attempt + 1)));
        }
      }
    }
    throw lastError instanceof Error ? lastError : new ChunkLoadTimeoutError(label, timeoutMs);
  });
}
