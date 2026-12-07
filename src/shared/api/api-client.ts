type AuthFailureCallback = () => void;

let onAuthFailure: AuthFailureCallback | null = null;

export interface ApiRequestError extends Error {
  status?: number;
  code?: string;
  loginRequired?: boolean;
}

export function setApiAuthFailureCallback(callback: AuthFailureCallback | null): void {
  onAuthFailure = callback;
}

/** 获取当前引擎 App ID（从 sessionStorage 读取） */
export function getCurrentEngineAppId(): string {
  return (typeof window !== 'undefined' && window.sessionStorage.getItem('engine_app_id')) || '';
}

function isNetworkError(error: unknown): boolean {
  const err = error as { name?: string; message?: string };
  const message = String(err?.message || '').toLowerCase();
  return err?.name === 'TypeError' || message.includes('failed to fetch') || message.includes('networkerror');
}

function isAbortError(error: unknown): boolean {
  return (error as { name?: string })?.name === 'AbortError';
}

/** 网关/后端瞬时不可用（发布重启、上游连接被拒）时可安全重试的状态码 */
function isRetryableStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

function buildHeaders(options?: RequestInit): HeadersInit {
  const isFormData = typeof FormData !== 'undefined' && options?.body instanceof FormData;
  return {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(options?.headers || {}),
  };
}

const AUTH_401_EXCLUDE = ['/api/auth/login', '/api/auth/me', '/api/auth/logout'];

export interface ApiRequestOptions extends RequestInit {
  timeoutMs?: number;
  /** 网络错误重试次数（默认 1，即最多 2 次尝试） */
  retries?: number;
  /** 网络错误重试的基础间隔（毫秒），按指数退避 base * 2^attempt */
  retryBaseDelayMs?: number;
}

function withTimeout(signal: AbortSignal | null | undefined, timeoutMs: number): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const abortHandler = () => {
    controller.abort();
    clearTimeout(timer);
  };

  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener('abort', abortHandler, { once: true });
    }
  }

  return {
    signal: controller.signal,
    clear: () => {
      clearTimeout(timer);
      if (signal) {signal.removeEventListener('abort', abortHandler);}
    },
  };
}

export async function apiRequest<T>(url: string, options?: ApiRequestOptions, retries = 1): Promise<T> {
  const timeoutMs = options?.timeoutMs ?? 60000;
  const maxRetries = options?.retries ?? retries;
  const retryBaseDelayMs = options?.retryBaseDelayMs ?? 600;
  let lastNetworkError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const { signal: effectiveSignal, clear: clearTimeout } = withTimeout(options?.signal, timeoutMs);

    try {
      const response = await fetch(url, {
        credentials: 'include',
        ...options,
        signal: effectiveSignal,
        headers: buildHeaders(options),
      });
      clearTimeout();

      if (!response.ok) {
        if (response.status === 401 && onAuthFailure && !AUTH_401_EXCLUDE.some(p => url.endsWith(p))) {
          onAuthFailure();
        }
        // 发布切换瞬间网关会短暂返回 502/503/504：仅对幂等读请求退避重试，
        // 避免主题面板直接落到「加载失败」；写请求不重试，防止重复提交。
        const method = String(options?.method || 'GET').toUpperCase();
        const methodRetryable = method === 'GET' || method === 'HEAD';
        if (methodRetryable && isRetryableStatus(response.status) && attempt < maxRetries) {
          await new Promise((resolve) => setTimeout(resolve, retryBaseDelayMs * (2 ** attempt)));
          continue;
        }
        const text = await response.text().catch(() => '');
        let message = text || `HTTP ${response.status}`;
        let parsed: { message?: string; msg?: string; error?: string; loginRequired?: boolean } | null = null;
        try {
          parsed = text ? JSON.parse(text) : null;
          message = parsed?.message || parsed?.msg || parsed?.error || message;
        } catch {
          // 网关返回 HTML 错误页（如 502 Bad Gateway）时，不要把整段 HTML 透给用户
          message = response.status >= 500
            ? `服务暂时不可用（HTTP ${response.status}），请稍后重试`
            : `HTTP ${response.status}`;
        }
        const error = new Error(message) as ApiRequestError;
        error.status = response.status;
        error.code = parsed?.error;
        error.loginRequired = parsed?.loginRequired === true;
        throw error;
      }

      if (response.status === 204) {
        return undefined as T;
      }

      const json = await response.json();
      if (typeof json !== 'object' || json === null) {
        throw new Error('服务返回了非预期的数据类型');
      }
      return json as T;
    } catch(error: unknown) {
      clearTimeout();
      if (isAbortError(error)) {
        throw new Error('请求超时或被取消');
      }
      if (isNetworkError(error)) {
        lastNetworkError = error;
        if (attempt < maxRetries) {
          const delay = retryBaseDelayMs * (2 ** attempt);
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }
        const message = (error as { message?: string })?.message || 'Failed to fetch';
        throw new Error(`网络请求失败，服务可能暂时不可用，请稍后重试 (${message})`);
      }
      throw error;
    }
  }
  throw lastNetworkError || new Error('网络请求失败，服务可能暂时不可用，请稍后重试');
}

/**
 * 发起请求并返回原始 Response（用于文件下载 / 上传 / SSE 等非 JSON 场景）。
 * 不做超时与自动重试，调用方可通过 options.signal 自行控制。
 */
export async function apiRequestResponse(url: string, options?: RequestInit): Promise<Response> {
  const response = await fetch(url, {
    credentials: 'include',
    ...options,
    headers: buildHeaders(options),
  });
  if (response.status === 401 && onAuthFailure && !AUTH_401_EXCLUDE.some(p => url.endsWith(p))) {
    onAuthFailure();
  }
  return response;
}
