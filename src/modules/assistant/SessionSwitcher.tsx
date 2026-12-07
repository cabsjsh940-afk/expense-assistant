import React, { useEffect, useRef, useState } from 'react';
import { Archive, Check, ChevronDown, Clock3, PencilLine, Plus, Trash2 } from 'lucide-react';
import type { AssistantSession } from '../../shared/api/assistant-api';
import { formatMoney } from './constants';

interface SessionSwitcherProps {
  session: AssistantSession | null;
  /** 进行中的报销整理 */
  activeSessions: AssistantSession[];
  /** 已归档的报销整理：收起但未冻结，点开仍可编辑 */
  archivedSessions: AssistantSession[];
  canEdit: boolean;
  busy: boolean;
  onSwitch: (sessionId: number) => void;
  onCreate: () => void;
  onArchive: () => void;
  /** 给某一单手动改名（默认标题只带日期，同一天多单会重名） */
  onRename: (session: AssistantSession) => void;
  /** 删除当前这次报销（整单删除，二次确认由调用方弹层负责） */
  onDelete: () => void;
}

function dayLabel(value: string | null | undefined): string {
  if (!value) { return ''; }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) { return ''; }
  return `${date.getMonth() + 1}-${String(date.getDate()).padStart(2, '0')}`;
}

function itemMeta(item: AssistantSession): string {
  const parts: string[] = [];
  if (typeof item.invoiceCount === 'number') { parts.push(`${item.invoiceCount} 张`); }
  if (item.totalAmount) { parts.push(formatMoney(item.totalAmount)); }
  const stamp = dayLabel(item.archivedAt || item.updatedAt);
  if (stamp) { parts.push(stamp); }
  return parts.join(' · ');
}

/** 当前会话的状态徽标：归档与导出是两个正交维度，归档优先展示 */
function StatusPill({ session }: { session: AssistantSession | null }) {
  if (!session) {
    return <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-400">准备中</span>;
  }
  if (session.archivedAt) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500">
        <Archive size={10} />
        已归档
      </span>
    );
  }
  if (session.status === 'exported') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
        <Check size={10} />
        已导出
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-medium text-blue-700">
      <span className="h-1.5 w-1.5 rounded-full bg-blue-500" />
      进行中
    </span>
  );
}

function SessionRow({
  item, current, archived, disabled, onSelect, onRename,
}: {
  item: AssistantSession;
  current: boolean;
  archived: boolean;
  disabled: boolean;
  onSelect: () => void;
  onRename: () => void;
}) {
  return (
    <div
      className={`group flex items-center gap-1 rounded-xl pr-1.5 transition ${
        current ? 'bg-blue-50 ring-1 ring-inset ring-blue-200' : 'hover:bg-slate-50'
      }`}
    >
      <button
        type="button"
        onClick={onSelect}
        disabled={disabled}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition disabled:opacity-60"
      >
        <span
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
            archived ? 'bg-slate-100 text-slate-400' : 'bg-blue-50 text-blue-600'
          }`}
        >
          {archived ? <Archive size={13} /> : <Clock3 size={13} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-[12px] font-semibold ${current ? 'text-blue-700' : 'text-slate-700'}`}>
            {item.title || `报销整理 ${item.id}`}
          </span>
          <span className="block truncate text-[10px] tabular-nums text-slate-400">{itemMeta(item)}</span>
        </span>
        {current && <Check size={13} className="shrink-0 text-blue-600" />}
      </button>

      {/* 改名：整行悬停才显形，避免列表里挂满小图标（当前单在顶部也有入口） */}
      <button
        type="button"
        onClick={onRename}
        disabled={disabled}
        title="重命名这一单"
        aria-label={`重命名《${item.title || item.id}》`}
        className="shrink-0 rounded-lg p-1.5 text-slate-400 opacity-0 transition hover:bg-white hover:text-slate-700 group-hover:opacity-100 focus-visible:opacity-100 disabled:opacity-40"
      >
        <PencilLine size={12} />
      </button>
    </div>
  );
}

export function SessionSwitcher({
  session, activeSessions, archivedSessions, canEdit, busy, onSwitch, onCreate, onArchive, onRename, onDelete,
}: SessionSwitcherProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) { return undefined; }
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) { setOpen(false); }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  // 切换会话后自动收起，避免遮住刚打开的表格
  useEffect(() => { setOpen(false); }, [session?.id]);

  const archivedCurrent = Boolean(session && session.archivedAt);

  return (
    <div ref={rootRef} className="relative w-full shrink-0 sm:w-auto">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-haspopup="menu"
          aria-expanded={open}
          className="inline-flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-left shadow-sm transition hover:border-slate-300 hover:bg-slate-50 sm:max-w-[280px] sm:flex-none"
          title="切换报销整理 / 查看历史归档"
        >
          <span className="min-w-0 flex-1">
            <span className="block max-w-[46vw] truncate text-[12px] font-semibold text-slate-800 sm:max-w-[150px]">
              {session ? (session.title || `报销整理 ${session.id}`) : '正在准备…'}
            </span>
            <span className="mt-0.5 flex items-center gap-1.5">
              <StatusPill session={session} />
            </span>
          </span>
          <ChevronDown size={14} className={`shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>

        {canEdit && session && (
          <button
            type="button"
            onClick={() => onRename(session)}
            disabled={busy}
            title="重命名本次报销"
            aria-label="重命名本次报销"
            className="shrink-0 rounded-xl border border-slate-200 bg-white p-2 text-slate-500 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-800 disabled:opacity-50"
          >
            <PencilLine size={15} />
          </button>
        )}

        {canEdit && (
          <button
            type="button"
            onClick={onCreate}
            disabled={busy}
            title="新建报销整理"
            aria-label="新建报销整理"
            className="shrink-0 rounded-xl border border-slate-200 bg-white p-2 text-slate-500 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-800 disabled:opacity-50"
          >
            <Plus size={15} />
          </button>
        )}

        {canEdit && !archivedCurrent && (
          <button
            type="button"
            onClick={onArchive}
            disabled={busy}
            aria-label="归档本次"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-[12px] font-medium text-slate-600 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 sm:px-3"
            title="归档本次报销并开启新的报销整理"
          >
            <Archive size={14} />
            <span className="hidden sm:inline">归档本次</span>
          </button>
        )}

        {/* 整单删除：与归档隔一条竖线，避免手滑点成归档或反之 */}
        {canEdit && session && (
          <>
            <span className="hidden h-5 w-px bg-slate-200 sm:block" aria-hidden />
            <button
              type="button"
              onClick={onDelete}
              disabled={busy}
              aria-label="删除本次"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-[12px] font-medium text-rose-600 shadow-sm transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500/40 disabled:opacity-50 disabled:hover:border-slate-200 disabled:hover:bg-white disabled:hover:text-rose-600 sm:px-3"
              title="删除本次报销（含全部发票与已生成文件）"
            >
              <Trash2 size={14} />
              <span className="hidden sm:inline">删除本次</span>
            </button>
          </>
        )}
      </div>

      {open && (
        <div
          role="menu"
          className="absolute right-0 z-[60] mt-2 w-[min(330px,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        >
          <div className="max-h-[min(420px,60vh)] overflow-y-auto px-2 py-2">
            <div className="flex items-center justify-between px-2.5 pb-1 pt-1">
              <p className="text-[10px] font-black uppercase tracking-wide text-slate-400">进行中</p>
              <span className="text-[10px] tabular-nums text-slate-400">{activeSessions.length}</span>
            </div>
            {activeSessions.length === 0 ? (
              <p className="px-2.5 py-2 text-[11px] text-slate-400">没有进行中的报销整理</p>
            ) : (
              <div className="space-y-0.5">
                {activeSessions.map((item) => (
                  <SessionRow
                    key={item.id}
                    item={item}
                    archived={false}
                    current={session?.id === item.id}
                    disabled={busy}
                    onSelect={() => onSwitch(item.id)}
                    onRename={() => onRename(item)}
                  />
                ))}
              </div>
            )}

            <div className="mt-2 flex items-center justify-between border-t border-slate-100 px-2.5 pb-1 pt-2">
              <p className="text-[10px] font-black uppercase tracking-wide text-slate-400">历史归档</p>
              <span className="text-[10px] tabular-nums text-slate-400">{archivedSessions.length}</span>
            </div>
            {archivedSessions.length === 0 ? (
              <p className="px-2.5 py-2 text-[11px] leading-5 text-slate-400">
                归档过的报销会出现在这里，打开后仍可继续编辑
              </p>
            ) : (
              <div className="space-y-0.5">
                {archivedSessions.map((item) => (
                  <SessionRow
                    key={item.id}
                    item={item}
                    archived
                    current={session?.id === item.id}
                    disabled={busy}
                    onSelect={() => onSwitch(item.id)}
                    onRename={() => onRename(item)}
                  />
                ))}
              </div>
            )}
          </div>

          {canEdit && (
            <div className="flex items-center gap-2 border-t border-slate-100 bg-slate-50/70 px-3 py-2.5">
              <button
                type="button"
                onClick={onCreate}
                disabled={busy}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[11px] font-medium text-slate-600 transition hover:bg-slate-100 disabled:opacity-50"
              >
                <Plus size={13} />
                新建报销整理
              </button>
              {!archivedCurrent && (
                <button
                  type="button"
                  onClick={onArchive}
                  disabled={busy}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3 py-2 text-[11px] font-semibold text-white transition hover:bg-blue-700 disabled:opacity-50"
                >
                  <Archive size={13} />
                  归档本次并新建
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default SessionSwitcher;
