import React from 'react';
import { Archive, Loader2, RotateCcw } from 'lucide-react';
import type { AssistantSession } from '../../shared/api/assistant-api';

interface ArchivedSessionBannerProps {
  session: AssistantSession;
  canEdit: boolean;
  busy: boolean;
  onRestore: () => void;
  onCreate: () => void;
}

function stampLabel(value: string | null): string {
  if (!value) { return ''; }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) { return ''; }
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/**
 * 归档会话的提示条。
 * 归档容易被误解成「只读」或「已删除」，所以这里必须把三件事写清楚：
 * 数据还在、可以继续改、怎么放回进行中。
 */
export function ArchivedSessionBanner({
  session, canEdit, busy, onRestore, onCreate,
}: ArchivedSessionBannerProps) {
  const stamp = stampLabel(session.archivedAt);

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2.5">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-slate-200/70 text-slate-500">
        <Archive size={13} />
      </span>
      <p className="min-w-0 flex-1 text-[12px] leading-5 text-slate-600">
        <span className="font-semibold text-slate-800">本单已归档{stamp ? `（${stamp}）` : ''}</span>
        <span className="mx-1.5 text-slate-300">|</span>
        发票、原件和已生成的 PDF 都保留着，仍可继续上传和修改；需要重新计入「进行中」时点右侧按钮。
      </p>
      {canEdit && (
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:shrink-0">
          <button
            type="button"
            onClick={onRestore}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-600 shadow-sm transition hover:bg-slate-100 disabled:opacity-50"
          >
            {busy ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
            恢复为进行中
          </button>
          <button
            type="button"
            onClick={onCreate}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-600 shadow-sm transition hover:bg-slate-100"
          >
            开启新的报销整理
          </button>
        </div>
      )}
    </div>
  );
}

export default ArchivedSessionBanner;
