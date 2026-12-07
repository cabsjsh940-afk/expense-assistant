import React, { useMemo } from 'react';
import { Download, FileStack, Loader2, PenLine, Receipt, TriangleAlert, Wallet } from 'lucide-react';
import type { AssistantDocument, AssistantInvoice, AssistantSummary } from '../../shared/api/assistant-api';
import { isAttachmentDoc } from '../../shared/api/assistant-api';
import { INVOICE_GROUPS, formatBytes, formatMoney } from './constants';

interface SummaryBarProps {
  summary: AssistantSummary;
  invoices: AssistantInvoice[];
  documents: AssistantDocument[];
  exporting: boolean;
  downloadingId: number | null;
  /** 尚未填写的抬头字段：非空时不允许出文件 */
  headerMissing: string[];
  onExport: () => void;
  /** 跳转到页面顶部的抬头表单 */
  onFillHeader: () => void;
  onPreviewDocument: (document: AssistantDocument) => void;
}

function StatCard({
  icon, title, value, hint, tone,
}: {
  icon: React.ReactNode;
  title: string;
  value: string;
  hint?: string;
  tone: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${tone}`}>{icon}</span>
      <div className="min-w-0">
        <p className="truncate text-[11px] text-slate-500">{title}</p>
        <p className="truncate text-[15px] font-semibold tabular-nums text-slate-900">{value}</p>
        {hint ? <p className="truncate text-[10px] text-slate-400">{hint}</p> : null}
      </div>
    </div>
  );
}

export function SummaryBar({
  summary, invoices, documents, exporting, downloadingId, headerMissing, onExport, onFillHeader, onPreviewDocument,
}: SummaryBarProps) {
  const latest = documents[0] || null;
  const headerReady = headerMissing.length === 0;

  /**
   * 类别小结按「交通 / 打车 / 住宿 / 餐饮」四类拆开，与下方列表分组同一口径：
   * 打车从交通里单列，附件（水单、行程单）不重复计张数与金额。
   */
  const categoryStats = useMemo(() => {
    const bills = invoices.filter((invoice) => !isAttachmentDoc(invoice.docKind));
    return INVOICE_GROUPS
      .map((group) => {
        const items = bills.filter(group.match);
        return {
          ...group,
          count: items.length,
          amount: items.reduce((sum, bill) => sum + Number(bill.amount || 0), 0),
        };
      })
      // 四类固定展示（空着也占位，顺序稳定）；「其他」有单据才出现
      .filter((group) => group.key !== 'other' || group.count > 0);
  }, [invoices]);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard
          icon={<Receipt size={17} />}
          title="发票张数"
          value={`${summary.count} 张`}
          hint={
            summary.folioCount > 0
              ? `另有 ${summary.folioCount} 张水单/行程单作附件`
              : (summary.count > 0 ? `已确认 ${summary.count - summary.needsReview} 张` : '等待上传')
          }
          tone="bg-blue-50 text-blue-600"
        />
        <StatCard
          icon={<Wallet size={17} />}
          title="合计金额"
          value={formatMoney(summary.totalAmount)}
          hint={summary.missingAmount > 0 ? `${summary.missingAmount} 张缺金额` : '金额均已识别'}
          tone="bg-emerald-50 text-emerald-600"
        />
        <StatCard
          icon={<TriangleAlert size={17} />}
          title="待确认"
          value={`${summary.needsReview} 张`}
          hint={summary.needsReview > 0 ? '需要你核对或补录' : '全部核对完毕'}
          tone={summary.needsReview > 0 ? 'bg-rose-50 text-rose-600' : 'bg-slate-100 text-slate-500'}
        />
        <StatCard
          icon={<FileStack size={17} />}
          title="超 90 天"
          value={`${summary.expired} 张`}
          hint={summary.expired > 0 ? '需特批方可报销' : '时效正常'}
          tone={summary.expired > 0 ? 'bg-amber-50 text-amber-600' : 'bg-slate-100 text-slate-500'}
        />
      </div>

      <div className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm sm:flex-row sm:flex-wrap sm:items-center">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {summary.count === 0 && (
            <span className="text-xs text-slate-400">按类别汇总会显示在这里</span>
          )}
          {categoryStats.map((group) => (
            <span
              key={group.key}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ring-1 ${group.badge}`}
              title={`${group.label}：${group.count} 张，${formatMoney(group.amount)}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${group.dot}`} />
              {group.label}
              <span className="tabular-nums">{group.count} 张</span>
              <span className="tabular-nums opacity-70">{formatMoney(group.amount)}</span>
            </span>
          ))}

          {summary.count > 0 && (
            <span
              className="ml-1 inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-3 py-1 text-[11px] font-semibold text-white shadow-sm"
              title="发票合计，不含水单/行程单附件"
            >
              合计
              <span className="tabular-nums">{summary.count} 张</span>
              <span className="tabular-nums">{formatMoney(summary.totalAmount)}</span>
            </span>
          )}
        </div>

        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:shrink-0 sm:justify-end">
          {latest && (
            <button
              type="button"
              onClick={() => onPreviewDocument(latest)}
              disabled={downloadingId === latest.id}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-60 sm:flex-none"
              title={`${latest.fileName} · ${latest.pageCount} 页 · ${formatBytes(latest.byteSize)}`}
            >
              {downloadingId === latest.id ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              <span className="sm:hidden">上次文件</span>
              <span className="hidden sm:inline">预览上次文件</span>
            </button>
          )}
          {!headerReady && (
            <button
              type="button"
              onClick={onFillHeader}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-700 transition hover:bg-amber-100 sm:flex-none"
              title={`需填写：${headerMissing.join('、')}`}
            >
              <PenLine size={14} />
              去填写抬头
            </button>
          )}
          <button
            type="button"
            onClick={onExport}
            disabled={exporting || summary.count === 0}
            title={headerReady ? '生成汇总单并合并原件' : `还需填写：${headerMissing.join('、')}`}
            className={`inline-flex w-full items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold shadow-sm transition disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto ${
              headerReady
                ? 'bg-blue-600 text-white hover:bg-blue-700'
                : 'bg-slate-300 text-slate-600 hover:bg-slate-400'
            }`}
          >
            {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
            {exporting ? '正在生成…' : (headerReady ? '生成并预览 PDF' : '填写抬头后可导出')}
          </button>
        </div>
      </div>
    </div>
  );
}

export default SummaryBar;
