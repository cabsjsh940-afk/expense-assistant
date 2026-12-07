import React, { Suspense } from 'react';
import { LogOut, ReceiptText } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { LoadingScreen } from '../../auth/AuthGuard';
import LoginPage from '../modules/login/LoginPage';
import ErrorBoundary from '../../components/ErrorBoundary';
import { lazyWithRetry } from './lazyWithRetry';

const AssistantPage = lazyWithRetry(
  () => import('../modules/assistant/AssistantPage'),
  { label: '报销助手' },
);

const PageFallback: React.FC = () => (
  <div className="flex flex-1 items-center justify-center">
    <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-500 border-t-transparent" />
  </div>
);

/**
 * 独立版应用外壳：登录页 + 顶栏 + 报销助手。
 * 不再保留平台侧边栏与多模块导航，让仓库聚焦在单一业务。
 */
export const AppShell: React.FC = () => {
  const { isAuthenticated, isLoading, currentUser, logout } = useAuth();

  if (isLoading) { return <LoadingScreen />; }
  if (!isAuthenticated) { return <LoginPage />; }

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-[#f8fafc] font-sans text-slate-900">
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 md:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm shadow-blue-200">
            <ReceiptText size={18} />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-black text-slate-800">报销助手</h1>
            <p className="hidden truncate text-[11px] text-slate-400 sm:block">
              发票识别 · 附件整理 · 报销单导出
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <div className="hidden text-right sm:block">
            <p className="text-xs font-bold text-slate-700">
              {currentUser?.displayName || currentUser?.username}
            </p>
            <p className="text-[11px] text-slate-400">
              {currentUser?.isSuperAdmin ? '管理员' : '成员'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            className="inline-flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-bold text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
          >
            <LogOut size={16} />
            <span className="hidden sm:inline">退出</span>
          </button>
        </div>
      </header>

      <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <ErrorBoundary>
          <Suspense fallback={<PageFallback />}>
            <AssistantPage />
          </Suspense>
        </ErrorBoundary>
      </main>
    </div>
  );
};
