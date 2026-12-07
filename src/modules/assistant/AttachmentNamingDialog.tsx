import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight, FolderDown, Loader2, RefreshCw, Tags, X,
} from 'lucide-react';
import {
  applyAttachmentRename,
  downloadAttachmentPackage,
  planAttachmentRename,
  type AttachmentRenameCounts,
  type AttachmentRenameEntry,
  type AttachmentRenameStatus,
  type AttachmentRenameResponse,
} from '../../shared/api/assistant-api';
import type { NotifyFn } from './constants';

interface AttachmentNamingDialogProps {
  open: boolean;
  sessionId: number;
  canEdit: boolean;
  onClose: () => void;
  /** 改名成功后把整份会话状态交回页面，表格与合计一起刷新 */
  onApplied: (state: AttachmentRenameResponse) => void;
  notify: NotifyFn;
}

const STATUS_META: Record<AttachmentRenameStatus, { label: string; className: string }> = {
  rename: { label: '待改名', className: 'bg-blue-50 text-blue-700 ring-blue-200' },
  unchanged: { label: '已合规', className: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  blocked: { label: '缺信息', className: 'bg-amber-50 text-amber-700 ring-amber-200' },
  conflict: { label: '重名', className: 'bg-rose-50 text-rose-700 ring-rose-200' },
  skipped: { label: '保留原名', className: 'bg-slate-100 text-slate-500 ring-slate-200' },
};

function CountChip({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium ring-1 ${tone}`}>
      {label}
      <span className="tabular-nums font-semibold">{value}</span>
    </span>
  );
}

/**
 * 报销整理第 1 步：附件重命名。
 *
 * 打开即向后端要一份方案（dry run），逐条展示「当前名 → 规范名」与理由；
 * 用户核对后点「应用重命名」，只改展示名与下载名，不动原件、序号与配对关系，
 * 所以后面的核对与生成 PDF 完全不受影响。
 */
export function AttachmentNamingDialog({
  open, sessionId, canEdit, onClose, onApplied, notify,
}: AttachmentNamingDialogProps) {
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [zipping, setZipping] = useState(false);
  const [city, setCity] = useState('');
  /** 当前方案用的是哪个城市：城市改了但没重新生成时，不允许直接应用，避免「看到的」和「改成的」不一致 */
  const [planCity, setPlanCity] = useState('');
  const [results, setResults] = useState<AttachmentRenameEntry[]>([]);
  const [counts, setCounts] = useState<AttachmentRenameCounts | null>(null);
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async (nextCity: string) => {
    if (!sessionId) { return; }
    setLoading(true);
    setLoadError('');
    try {
      const plan = await planAttachmentRename(sessionId, nextCity);
      setResults(plan.results);
      setCounts(plan.counts);
      setPlanCity(nextCity.trim());
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '方案生成失败');
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  // 每次打开都重新算一遍：这中间可能补传了票、改了金额或类别
  useEffect(() => {
    if (!open) { return; }
    setCity('');
    setPlanCity('');
    void load('');
  }, [open, load]);

  useEffect(() => {
    if (!open) { return; }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !applying && !zipping) { onClose(); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [applying, onClose, open, zipping]);

  const handleApply = useCallback(async () => {
    if (!canEdit || !sessionId) { return; }
    setApplying(true);
    try {
      const response = await applyAttachmentRename(sessionId, planCity);
      onApplied(response);
      notify(
        'success',
        response.renamed > 0 ? `已重命名 ${response.renamed} 个附件` : '没有需要改名的附件',
      );
      // 改完再算一次方案：让列表立刻反映「已合规」，也顺带暴露新的重名/缺信息
      await load(planCity);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '重命名失败');
    } finally {
      setApplying(false);
    }
  }, [canEdit, load, notify, onApplied, planCity, sessionId]);

  const handleZip = useCallback(async () => {
    if (!sessionId) { return; }
    setZipping(true);
    try {
      await downloadAttachmentPackage(sessionId);
      notify('success', '已开始打包下载，ZIP 内文件名与页面一致');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '打包下载失败');
    } finally {
      setZipping(false);
    }
  }, [notify, sessionId]);

  if (!open) { return null; }

  const total = counts?.total ?? 0;
  const pending = counts?.rename ?? 0;
  /** 城市改过但方案没重算：此时应用会改出与表格不一致的名字，先拦住 */
  const cityDirty = city.trim() !== planCity;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-6">
      <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm" onClick={() => { if (!applying && !zipping) { onClose(); } }} />

      <div className="relative z-[80] flex h-[92dvh] w-full max-w-[1080px] flex-col overflow-hidden rounded-[22px] border border-slate-200 bg-white shadow-[0_24px_80px_rgba(15,23,42,0.22)] sm:h-[86vh]">
        {/* 头部 */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <Tags size={18} />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-800">附件重命名</h3>
                <span className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                  第 1 步
                </span>
              </div>
              <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-500 sm:line-clamp-none">
                按发票命名规范统一发票、水单与行程单的文件名；命名完成后再进入报销整理，改的只是文件名，不动原件。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={applying || zipping}
            className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 disabled:opacity-40"
            title="关闭"
          >
            <X size={18} />
          </button>
        </div>

        {/* 工具条：本批城市 + 统计 + 重新生成 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-2.5 sm:px-5">
          <label className="flex w-full items-center gap-1.5 text-[11px] text-slate-600 sm:w-auto">
            本批城市
            <input
              value={city}
              onChange={(event) => setCity(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') { void load(city.trim()); }
              }}
              placeholder="如：北京（票面没写城市时用它补）"
              maxLength={12}
              className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 sm:w-48 sm:flex-none"
            />
          </label>
          <button
            type="button"
            onClick={() => void load(city.trim())}
            disabled={loading || applying}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition disabled:opacity-50 ${
              cityDirty
                ? 'border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
            title="按当前城市重新生成方案"
          >
            {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            重新生成
          </button>
          {cityDirty && (
            <span className="text-[10px] text-amber-600">城市已改动，重新生成后才能应用</span>
          )}

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {counts && (
              <>
                <CountChip label="共" value={counts.total} tone="bg-white text-slate-600 ring-slate-200" />
                <CountChip label="待改名" value={counts.rename} tone="bg-blue-50 text-blue-700 ring-blue-200" />
                <CountChip label="已合规" value={counts.unchanged} tone="bg-emerald-50 text-emerald-700 ring-emerald-200" />
                {counts.blocked > 0 && (
                  <CountChip label="缺信息" value={counts.blocked} tone="bg-amber-50 text-amber-700 ring-amber-200" />
                )}
                {counts.conflict > 0 && (
                  <CountChip label="重名" value={counts.conflict} tone="bg-rose-50 text-rose-700 ring-rose-200" />
                )}
                {counts.skipped > 0 && (
                  <CountChip label="保留原名" value={counts.skipped} tone="bg-slate-100 text-slate-500 ring-slate-200" />
                )}
              </>
            )}
          </div>
        </div>

        {/* 方案列表 */}
        <div className="min-h-0 flex-1 overflow-auto">
          {loading ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-slate-400">
              <Loader2 size={22} className="animate-spin text-blue-500" />
              <p className="text-xs">正在按票面信息生成命名方案…</p>
            </div>
          ) : loadError ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
              <p className="text-xs text-rose-600">{loadError}</p>
              <button
                type="button"
                onClick={() => void load(city.trim())}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-[11px] text-slate-600 hover:bg-slate-50"
              >
                重试
              </button>
            </div>
          ) : results.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-1 text-slate-400">
              <Tags size={22} />
              <p className="text-xs">还没有可重命名的附件，请先上传发票</p>
            </div>
          ) : (
            <table className="w-full min-w-[720px] border-separate border-spacing-0 text-[11px]">
              <thead className="sticky top-0 z-10 bg-white/95 backdrop-blur">
                <tr className="text-left text-[10px] uppercase tracking-wide text-slate-400">
                  <th className="border-b border-slate-100 px-4 py-2 font-medium">#</th>
                  <th className="border-b border-slate-100 px-2 py-2 font-medium">票据</th>
                  <th className="border-b border-slate-100 px-2 py-2 font-medium">当前文件名</th>
                  <th className="border-b border-slate-100 px-2 py-2 font-medium">规范文件名</th>
                  <th className="border-b border-slate-100 px-2 py-2 font-medium">状态</th>
                </tr>
              </thead>
              <tbody>
                {results.map((entry) => {
                  const meta = STATUS_META[entry.status];
                  return (
                    <tr key={entry.id} className="align-top transition hover:bg-slate-50/70">
                      <td className="border-b border-slate-50 px-4 py-2.5 tabular-nums text-slate-400">{entry.seqNo}</td>
                      <td className="border-b border-slate-50 px-2 py-2.5">
                        <span className="whitespace-nowrap text-slate-700">
                          {entry.status === 'skipped' ? '汇总/合并件' : entry.label}
                        </span>
                      </td>
                      <td className="max-w-[220px] break-all border-b border-slate-50 px-2 py-2.5 text-slate-400" title={entry.fileName}>
                        {entry.fileName || '—'}
                      </td>
                      <td className="max-w-[360px] break-all border-b border-slate-50 px-2 py-2.5">
                        {entry.newName && entry.status !== 'unchanged' ? (
                          <span className="inline-flex items-start gap-1">
                            <ArrowRight size={11} className="mt-0.5 shrink-0 text-blue-400" />
                            <span className="font-medium text-slate-800">{entry.newName}</span>
                          </span>
                        ) : entry.newName ? (
                          <span className="text-slate-600">{entry.newName}</span>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                        {entry.reason && (
                          <span className="mt-0.5 block text-[10px] leading-4 text-slate-400">{entry.reason}</span>
                        )}
                      </td>
                      <td className="border-b border-slate-50 px-2 py-2.5">
                        <span className={`inline-flex whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10px] font-medium ring-1 ${meta.className}`}>
                          {meta.label}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* 底部操作 */}
        <div className="flex flex-col gap-3 border-t border-slate-100 px-4 py-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-5">
          <p className="max-w-[520px] text-[11px] leading-5 text-slate-500">
            {total === 0
              ? '上传附件后，这里会列出每个文件的规范名。'
              : pending > 0
                ? `共 ${total} 个附件，${pending} 个待改名。应用后表格里的文件名、打包下载的 ZIP 内文件名都会同步更新。`
                : `共 ${total} 个附件，均已符合命名规范，可以直接打包下载或进入报销整理。`}
          </p>
          <div className="flex w-full items-center gap-2 sm:w-auto sm:shrink-0">
            <button
              type="button"
              onClick={() => void handleZip()}
              disabled={zipping || total === 0}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none sm:px-3.5"
              title="把发票、水单、行程单按当前文件名打包成 ZIP 下载到本地"
            >
              {zipping ? <Loader2 size={14} className="animate-spin" /> : <FolderDown size={14} />}
              {zipping ? '打包中…' : '打包下载全部'}
            </button>
            <button
              type="button"
              onClick={() => void handleApply()}
              disabled={!canEdit || applying || zipping || pending === 0 || cityDirty || loading}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none sm:px-3.5"
              title={
                !canEdit
                  ? '当前账号没有编辑权限'
                  : cityDirty
                    ? '城市已改动，请先点「重新生成」'
                    : '按方案改名，只改文件名不动原件'
              }
            >
              {applying ? <Loader2 size={14} className="animate-spin" /> : <Tags size={14} />}
              {applying ? '正在改名…' : (pending > 0 ? `应用重命名（${pending}）` : '已全部合规')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default AttachmentNamingDialog;
