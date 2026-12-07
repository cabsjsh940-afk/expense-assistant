import React, { useEffect, useRef, useState } from 'react';
import { Loader2, PencilLine, X } from 'lucide-react';
import type { AssistantSession } from '../../shared/api/assistant-api';

interface SessionRenameDialogProps {
  /** 目标会话；为 null 时不渲染。改的是「这一单」的名字，不是功能名 */
  session: AssistantSession | null;
  onClose: () => void;
  /** 抛错时错误信息就地显示在弹窗里，不静默 toast */
  onSubmit: (title: string) => Promise<void>;
}

const MAX_LENGTH = 60;

/**
 * 单次报销的手动改名。
 *
 * 默认标题只带日期，同一天开两单就会重名（列表里两条「12月2日 报销整理」），
 * 所以给一个手动入口，让人按自己的习惯命名（如「示例出差 01.05-01.06」「Q4 部门聚餐」）。
 * 只改 title 字段，不动票据、文件名与已生成的 PDF。
 */
export function SessionRenameDialog({ session, onClose, onSubmit }: SessionRenameDialogProps) {
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  // 每次打开都回填当前名字并全选，方便直接覆盖输入
  useEffect(() => {
    if (!session) { return undefined; }
    setValue(session.title || '');
    setError('');
    setSaving(false);
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [session?.id]);

  useEffect(() => {
    if (!session) { return undefined; }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { onClose(); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [session, onClose]);

  if (!session) { return null; }

  const trimmed = value.trim();
  const unchanged = trimmed === (session.title || '').trim();
  const canSubmit = trimmed.length > 0 && !unchanged && !saving;

  const handleSubmit = async () => {
    if (!canSubmit) { return; }
    setSaving(true);
    setError('');
    try {
      await onSubmit(trimmed);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '重命名失败');
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-slate-900/45 backdrop-blur-sm" onClick={saving ? undefined : onClose} />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="重命名本次报销"
        className="relative z-[80] w-full max-w-md overflow-hidden rounded-[24px] border border-slate-200 bg-white shadow-[0_24px_80px_rgba(15,23,42,0.18)]"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:gap-4 sm:px-6 sm:py-5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-blue-50 text-blue-600">
              <PencilLine size={18} />
            </span>
            <div className="min-w-0">
              <h3 className="text-base font-black text-slate-800">重命名本次报销</h3>
              <p className="mt-0.5 text-xs text-slate-500">取个好认的名字，下次在列表里一眼就能找到它。</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="关闭"
            className="rounded-xl p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 disabled:opacity-40"
          >
            <X size={18} />
          </button>
        </div>

        <div className="space-y-3 px-4 py-5 sm:px-6">
          <label htmlFor="session-rename-input" className="block text-[11px] font-semibold text-slate-500">
            名称
          </label>
          <input
            id="session-rename-input"
            ref={inputRef}
            value={value}
            maxLength={MAX_LENGTH}
            disabled={saving}
            onChange={(event) => { setValue(event.target.value); setError(''); }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') { void handleSubmit(); }
            }}
            placeholder="例如：示例出差 01.05-01.06"
            className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-800 outline-none transition placeholder:text-slate-300 focus:border-blue-400 focus:ring-2 focus:ring-blue-500/15 disabled:bg-slate-50"
          />
          <div className="flex items-center justify-between">
            <p className="text-[11px] text-slate-400">只用于你自己在列表里辨认，不影响票据、文件名与已生成的 PDF。</p>
            <span className="shrink-0 pl-3 text-[11px] tabular-nums text-slate-300">{value.length}/{MAX_LENGTH}</span>
          </div>

          {error && (
            <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3">
              <p className="text-xs leading-5 text-rose-600">{error}</p>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-100 px-4 py-4 sm:px-6">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={!canSubmit}
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {saving && <Loader2 size={14} className="animate-spin" />}
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default SessionRenameDialog;
