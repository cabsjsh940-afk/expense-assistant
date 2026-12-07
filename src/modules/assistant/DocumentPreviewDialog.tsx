import React, { useEffect, useRef, useState } from 'react';
import {
  Download, ExternalLink, FileText, Loader2, Maximize2, Minimize2, X,
} from 'lucide-react';
import type { AssistantDocument } from '../../shared/api/assistant-api';
import { documentPreviewUrl } from '../../shared/api/assistant-api';
import { formatBytes, formatMoney } from './constants';

interface DocumentPreviewDialogProps {
  document: AssistantDocument | null;
  /** 是否刚生成（用于提示语区分「刚生成」与「历史文件」） */
  fresh: boolean;
  downloading: boolean;
  onClose: () => void;
  onConfirmDownload: (document: AssistantDocument) => void;
}

/**
 * 导出前的 PDF 预览：iframe 走 /documents/:id?inline=1 由浏览器内嵌阅读器渲染，
 * 逐页翻看确认无误后再点下载，避免生成完直接落盘、发现错了还要重来。
 */
export function DocumentPreviewDialog({
  document, fresh, downloading, onClose, onConfirmDownload,
}: DocumentPreviewDialogProps) {
  const [loading, setLoading] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  // 每次换文件都重置加载态，否则第二次预览会一直显示转圈
  useEffect(() => {
    if (!document) { return; }
    setLoading(true);
  }, [document?.id]);

  useEffect(() => {
    if (!document) { return; }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { onClose(); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [document, onClose]);

  if (!document) { return null; }

  const previewUrl = documentPreviewUrl(document.id);

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-6">
      <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm" onClick={onClose} />

      <div
        className={`relative z-[80] flex w-full flex-col overflow-hidden rounded-[22px] border border-slate-200 bg-white shadow-[0_24px_80px_rgba(15,23,42,0.22)] transition-all ${
          fullscreen ? 'h-[96dvh] max-w-[1400px]' : 'h-[92dvh] max-w-[1080px] sm:h-[88vh]'
        }`}
      >
        {/* 头部：文件信息 + 关闭 */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
              <FileText size={18} />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-sm font-semibold text-slate-800" title={document.fileName}>
                  {document.fileName}
                </h3>
                {fresh && (
                  <span className="shrink-0 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 ring-1 ring-emerald-200">
                    刚生成
                  </span>
                )}
              </div>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                <span>{document.pageCount} 页</span>
                <span className="text-slate-300">·</span>
                <span>{document.invoiceCount} 张发票</span>
                <span className="text-slate-300">·</span>
                <span className="tabular-nums">合计 {formatMoney(document.totalAmount)}</span>
                <span className="text-slate-300">·</span>
                <span>{formatBytes(document.byteSize)}</span>
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <a
              href={previewUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
              title="在新标签页打开"
            >
              <ExternalLink size={16} />
            </a>
            <button
              type="button"
              onClick={() => setFullscreen((prev) => !prev)}
              className="hidden rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 sm:block"
              title={fullscreen ? '还原窗口' : '放大'}
            >
              {fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
              title="关闭预览"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* 预览区 */}
        <div className="relative min-h-0 flex-1 bg-slate-100">
          <iframe
            ref={iframeRef}
            src={previewUrl}
            title="报销文件预览"
            className="h-full w-full border-0"
            onLoad={() => setLoading(false)}
          />
          {loading && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-100/90 text-slate-500">
              <Loader2 size={22} className="animate-spin text-blue-500" />
              <p className="text-xs">正在载入 PDF…</p>
            </div>
          )}
        </div>

        {/* 底部操作 */}
        <div className="flex flex-col gap-2 border-t border-slate-100 px-4 py-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3 sm:px-5">
          <p className="line-clamp-2 text-[11px] leading-5 text-slate-500 sm:line-clamp-none">
            首页按本次实际发生的费用类别现生成（类别、张数、金额、占比都随单据变化），其后按「票据明细与编号索引」的顺序排列，水单/行程单紧跟对应发票，未匹配到发票的附件排在最后。
            {fresh ? '确认无误后再下载；如需调整，关闭窗口修改后重新生成。' : ''}
          </p>
          <div className="flex w-full items-center gap-2 sm:w-auto sm:shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 rounded-xl border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-600 transition hover:bg-slate-50 sm:flex-none"
            >
              关闭
            </button>
            <button
              type="button"
              onClick={() => onConfirmDownload(document)}
              disabled={downloading || loading}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none"
            >
              {downloading ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              {downloading ? '正在下载…' : '确认无误，下载 PDF'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default DocumentPreviewDialog;
