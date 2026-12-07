import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { isChunkLoadFailure } from '../src/app/lazyWithRetry';

interface Props {
  children: React.ReactNode;
  fallback?: React.ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: React.ErrorInfo | null;
}

/**
 * 前端发布后，旧页面内存中的动态 import 仍会请求已被替换的 hash 文件。
 * 此类错误刷新一次即可加载最新入口；其他渲染错误仍保留原有错误页，避免无限刷新。
 */
export function isDynamicImportLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || '');
  return /Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError/i.test(message);
}

/** 分包失败自动刷新的时间窗口与次数上限：窗口内最多 3 次，避免发布抖动时无限刷新 */
const CHUNK_RELOAD_HISTORY_KEY = '__boyuan_chunk_reload_history';
const CHUNK_RELOAD_WINDOW_MS = 60_000;
const CHUNK_RELOAD_MAX_TIMES = 3;

function scheduleChunkReload(): boolean {
  if (typeof window === 'undefined') {return false;}
  try {
    const now = Date.now();
    const history: number[] = JSON.parse(sessionStorage.getItem(CHUNK_RELOAD_HISTORY_KEY) || '[]');
    const recent = history.filter((at) => Number.isFinite(at) && now - at < CHUNK_RELOAD_WINDOW_MS);
    if (recent.length >= CHUNK_RELOAD_MAX_TIMES) {return false;}
    recent.push(now);
    sessionStorage.setItem(CHUNK_RELOAD_HISTORY_KEY, JSON.stringify(recent));
    // 发布切换通常需要数秒，延迟刷新可跨过上游未就绪的窗口
    window.setTimeout(() => window.location.reload(), 1200);
    return true;
  } catch {
    return false;
  }
}

class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null, errorInfo: null };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    this.setState({ errorInfo });
    console.error('[ErrorBoundary] component crashed:', error, errorInfo);
    if (isDynamicImportLoadError(error) && typeof window !== 'undefined') {
      // 发布/弱网导致的 chunk 失败：窗口内允许自动刷新若干次，
      // 之前只在整个会话内自动刷新一次，第二次失败后会一直停留在错误页。
      if (scheduleChunkReload()) {return;}
    }
    // TODO: 接入错误监控服务（如 Sentry、DataDog）
    //   errorMonitor.captureException(error, { extra: { componentStack: errorInfo.componentStack } });
  }

  handleReset = () => {
    this.setState({ hasError: false, error: null, errorInfo: null });
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {return this.props.fallback;}

      const chunkFailed = isChunkLoadFailure(this.state.error);

      return (
        <div className="flex items-center justify-center h-screen bg-gradient-to-br from-slate-50 via-white to-blue-50/30">
          <div className="text-center max-w-md p-8">
            <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-6">
              <AlertTriangle className="w-8 h-8 text-red-500" />
            </div>
            <h2 className="text-xl font-bold text-slate-800 mb-2">
              {chunkFailed ? '页面资源加载失败' : '页面加载异常'}
            </h2>
            <p className="text-sm text-slate-500 mb-6">
              {chunkFailed
                ? '网络连接不稳定或资源加载超时，请重新加载页面后重试。'
                : '很抱歉，页面渲染过程中出现了错误，请尝试刷新页面。'}
            </p>
            <button
              onClick={chunkFailed ? () => window.location.reload() : this.handleReset}
              className="inline-flex items-center gap-2 px-6 py-3 bg-blue-600 text-white rounded-xl hover:bg-blue-700 transition-colors font-medium shadow-lg shadow-blue-200"
            >
              <RefreshCw size={18} />
              {chunkFailed ? '重新加载页面' : '重试'}
            </button>
            {this.state.error && (
              <details className="mt-4 text-left">
                <summary className="text-xs text-slate-400 cursor-pointer hover:text-slate-600">查看错误详情</summary>
                <pre className="mt-2 p-3 bg-slate-100 rounded-lg text-xs text-red-600 overflow-auto max-h-32">
                  {this.state.error.message}
                </pre>
                {this.state.errorInfo?.componentStack && (
                  <>
                    <summary className="text-xs text-slate-400 cursor-pointer hover:text-slate-600 mt-2">组件堆栈</summary>
                    <pre className="mt-1 p-2 bg-slate-50 rounded text-[10px] text-slate-500 overflow-auto max-h-24">
                      {this.state.errorInfo.componentStack}
                    </pre>
                  </>
                )}
              </details>
            )}
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
