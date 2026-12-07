import React, { useMemo } from 'react';
import { AlertTriangle, Check, Eye, FileText, Trash2, UploadCloud } from 'lucide-react';
import type {
  AssistantCategory,
  AssistantInvoice,
  InvoicePatch,
} from '../../shared/api/assistant-api';
import { isAttachmentDoc } from '../../shared/api/assistant-api';
import {
  CATEGORY_META,
  CATEGORY_ORDER,
  INVOICE_GROUPS,
  STATUS_META,
  SUB_CATEGORY_LABELS,
  formatMoney,
} from './constants';

interface InvoiceTableProps {
  invoices: AssistantInvoice[];
  busyInvoiceId: number | null;
  /** 只读账号不渲染删除/确认，也不放行类别下拉，避免点了才 403 */
  canEdit: boolean;
  onPatch: (invoice: AssistantInvoice, patch: InvoicePatch) => Promise<void>;
  onDelete: (invoice: AssistantInvoice) => void;
  onPreview: (invoice: AssistantInvoice) => void;
}

/**
 * 列表分组：交通 → 打车 → 住宿 → 餐饮，其他兜底。
 * 定义在 constants 里，与顶部类别汇总共用同一套口径。
 */

const ATTACHMENT_KIND_LABEL: Record<string, string> = {
  folio: '水单',
  itinerary: '行程单',
};

interface TableRow {
  invoice: AssistantInvoice;
  /** invoice 本体 / 附件 */
  isAttachment: boolean;
  /** 附件没找到宿主发票 */
  orphan: boolean;
}

interface Section {
  key: string;
  label: string;
  dot: string;
  badge: string;
  count: number;
  amount: number;
  attachmentCount: number;
  rows: TableRow[];
}

const cellSelect = 'w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 '
  + 'outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:opacity-60';

export function InvoiceTable({
  invoices, busyInvoiceId, canEdit, onPatch, onDelete, onPreview,
}: InvoiceTableProps) {
  /** 发票按分组顺序排；水单/行程单紧跟在它的宿主发票下面，未配对的挂到本组末尾 */
  const sections = useMemo<Section[]>(() => {
    const bills = invoices.filter((invoice) => !isAttachmentDoc(invoice.docKind));
    const attachments = invoices.filter((invoice) => isAttachmentDoc(invoice.docKind));

    const byParent = new Map<number, AssistantInvoice[]>();
    for (const attachment of attachments) {
      if (attachment.parentId === null) { continue; }
      if (!byParent.has(attachment.parentId)) { byParent.set(attachment.parentId, []); }
      byParent.get(attachment.parentId)!.push(attachment);
    }
    const orphans = attachments.filter((attachment) => attachment.parentId === null);

    return INVOICE_GROUPS.map((group) => {
      const groupBills = bills
        .filter(group.match)
        .sort((a, b) => a.seqNo - b.seqNo);

      const rows: TableRow[] = [];
      let attachmentCount = 0;
      for (const bill of groupBills) {
        rows.push({ invoice: bill, isAttachment: false, orphan: false });
        for (const child of byParent.get(bill.id) || []) {
          rows.push({ invoice: child, isAttachment: true, orphan: false });
          attachmentCount += 1;
        }
      }
      for (const orphan of orphans.filter(group.match)) {
        rows.push({ invoice: orphan, isAttachment: true, orphan: true });
        attachmentCount += 1;
      }

      return {
        key: group.key,
        label: group.label,
        dot: group.dot,
        badge: group.badge,
        count: groupBills.length,
        amount: groupBills.reduce((sum, bill) => sum + Number(bill.amount || 0), 0),
        attachmentCount,
        rows,
      };
    }).filter((section) => section.key !== 'other' || section.rows.length > 0);
  }, [invoices]);

  /** 每张发票挂了几个附件，按类型分开数，好在商家名后面标出来 */
  const childCountByParent = useMemo(() => {
    const map = new Map<number, { folio: number; itinerary: number }>();
    for (const invoice of invoices) {
      if (!isAttachmentDoc(invoice.docKind) || invoice.parentId === null) { continue; }
      if (!map.has(invoice.parentId)) { map.set(invoice.parentId, { folio: 0, itinerary: 0 }); }
      const bucket = map.get(invoice.parentId)!;
      if (invoice.docKind === 'folio') { bucket.folio += 1; } else { bucket.itinerary += 1; }
    }
    return map;
  }, [invoices]);

  if (invoices.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-white/60 px-6 py-16 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-500">
          <UploadCloud size={22} />
        </div>
        <p className="text-sm font-medium text-slate-700">还没有发票</p>
        <p className="mt-1 max-w-sm text-xs leading-5 text-slate-500">
          把这次出差的发票（PDF 或 Word）拖进来，也可以直接拖入整个文件夹，或在右侧对话框里发给我。我会逐张识别金额、日期、商家与费用类别，
          酒店水单、打车行程单会自动挂到对应的发票下面，不单独计入合计。
        </p>
      </div>
    );
  }

  const renderAttachmentRow = ({ invoice, orphan }: TableRow) => {
    const busy = busyInvoiceId === invoice.id;
    const kind = invoice.docKind === 'itinerary' ? 'itinerary' : 'folio';
    // 水单/行程单不含发票号码，开票日期往往是空的，用斜杠占位
    const dateText = invoice.invoiceDate || '/';
    const stay = invoice.stayFrom && invoice.stayTo
      ? `${invoice.stayFrom.slice(5)} ~ ${invoice.stayTo.slice(5)}${invoice.nights ? ` · ${invoice.nights} 晚` : ''}`
      : (invoice.nights ? `${invoice.nights} 晚` : '');
    const hostLabel = kind === 'folio' ? '住宿发票' : '打车发票';

    return (
      <tr key={`attachment-${invoice.id}`} className="border-t border-slate-100 bg-slate-50/70 align-middle">
        <td className="px-3 py-2 text-center text-slate-300">
          <span aria-hidden>└</span>
        </td>
        <td className="px-3 py-2">
          <div className="flex items-center gap-2 pl-4">
            <FileText size={13} className="shrink-0 text-slate-400" />
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 truncate text-[12px] text-slate-600" title={invoice.fileName}>
                {/* 水单/行程单没有「销售方」概念，标题一律用文件名，免得抽到的英文地址行冒充商家名 */}
                <span className="truncate">{invoice.fileName.replace(/\.[a-z0-9]{1,5}$/i, '')}</span>
                <span className="shrink-0 rounded bg-slate-200/70 px-1 py-0.5 text-[10px] text-slate-600">
                  {ATTACHMENT_KIND_LABEL[kind]}
                </span>
              </p>
              <p className="truncate text-[11px] text-slate-400">
                {orphan ? (
                  <span className="text-rose-600">未匹配到对应的{hostLabel}，请确认归属</span>
                ) : (
                  `作为${hostLabel}的附件，不单独计入合计${stay ? ` · ${stay}` : ''}`
                )}
              </p>
            </div>
          </div>
        </td>
        <td className="whitespace-nowrap px-2 py-2 text-xs tabular-nums text-slate-400">{dateText}</td>
        <td className="px-2 py-2 text-xs text-slate-400">
          {kind === 'folio' ? '住宿水单' : '打车行程单'}
        </td>
        <td className="whitespace-nowrap px-2 py-2 text-right text-xs tabular-nums text-slate-400">
          {invoice.amount === null ? '—' : formatMoney(invoice.amount)}
        </td>
        <td className="whitespace-nowrap px-1.5 py-2">
          <span className={`inline-flex items-center whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium ring-1 ${
            orphan ? 'bg-rose-50 text-rose-700 ring-rose-200' : 'bg-slate-100 text-slate-600 ring-slate-200'
          }`}>
            {orphan ? '待配对' : '已配对'}
          </span>
        </td>
        <td className="px-3 py-2">
          <div className="flex items-center justify-end gap-1">
            <button
              type="button"
              title={`预览${ATTACHMENT_KIND_LABEL[kind]}`}
              onClick={() => onPreview(invoice)}
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
            >
              <Eye size={15} />
            </button>
            <button
              type="button"
              title={canEdit ? `删除${ATTACHMENT_KIND_LABEL[kind]}` : '当前账号无编辑权限'}
              disabled={busy || !canEdit}
              onClick={() => onDelete(invoice)}
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
            >
              <Trash2 size={15} />
            </button>
          </div>
        </td>
      </tr>
    );
  };

  const renderInvoiceRow = ({ invoice }: TableRow) => {
    const category = CATEGORY_META[invoice.category];
    const status = STATUS_META[invoice.status];
    const busy = busyInvoiceId === invoice.id;
    const issues = invoice.issues || [];
    const subLabel = SUB_CATEGORY_LABELS[invoice.subCategory];
    const children = childCountByParent.get(invoice.id);

    return (
      <tr key={invoice.id} className="border-t border-slate-100 align-middle hover:bg-slate-50/60">
        <td className="px-2.5 py-2.5 text-center text-xs font-medium tabular-nums text-slate-500">
          {invoice.seqNo}
        </td>

        <td className="px-2.5 py-2.5">
          <div className="flex items-center gap-2">
            <div className={`h-1.5 w-1.5 shrink-0 rounded-full ${category.dot}`} aria-hidden />
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 truncate text-[13px] font-medium text-slate-800" title={invoice.seller || invoice.fileName}>
                <span className="truncate">{invoice.seller || invoice.fileName}</span>
                {children && children.folio > 0 && (
                  <span className="shrink-0 rounded bg-slate-100 px-1 py-0.5 text-[10px] font-normal text-slate-500">
                    附水单 {children.folio}
                  </span>
                )}
                {children && children.itinerary > 0 && (
                  <span className="shrink-0 rounded bg-slate-100 px-1 py-0.5 text-[10px] font-normal text-slate-500">
                    附行程单 {children.itinerary}
                  </span>
                )}
              </p>
              <p className="truncate text-[11px] text-slate-400" title={invoice.itemName || invoice.fileName}>
                {invoice.itemName ? invoice.itemName.replace(/\*/g, ' ') : invoice.fileName}
                {invoice.invoiceNo ? ` · ${invoice.invoiceNo}` : ''}
              </p>
              {issues.length > 0 && (
                <p className="mt-0.5 flex items-start gap-1 text-[11px] leading-4 text-rose-600" title={issues.map((issue) => issue.label).join('；')}>
                  <AlertTriangle size={11} className="mt-0.5 shrink-0" />
                  <span className="line-clamp-2">{issues.map((issue) => issue.label).join('；')}</span>
                </p>
              )}
            </div>
          </div>
        </td>

        <td className="whitespace-nowrap px-2.5 py-2.5 text-xs tabular-nums text-slate-600">
          {invoice.invoiceDate || <span className="text-rose-500">缺失</span>}
          {invoice.isExpired && (
            <span className="ml-1 rounded bg-rose-50 px-1 py-0.5 text-[10px] text-rose-600">超期</span>
          )}
        </td>

        <td className="px-2.5 py-2.5">
          <select
            className={`${cellSelect} ${category.badge.split(' ').slice(0, 2).join(' ')}`}
            value={invoice.category}
            disabled={busy || !canEdit}
            onChange={(event) => {
              void onPatch(invoice, { category: event.target.value as AssistantCategory });
            }}
          >
            {CATEGORY_ORDER.map((key) => (
              <option key={key} value={key}>{CATEGORY_META[key].label}</option>
            ))}
          </select>
          {subLabel && subLabel !== category.label && (
            <p className="mt-0.5 text-center text-[10px] text-slate-400">{subLabel}</p>
          )}
        </td>

        <td className="whitespace-nowrap px-2.5 py-2.5 text-right text-[13px] font-medium tabular-nums text-slate-800">
          {invoice.amount === null
            ? <span className="text-rose-500">待补</span>
            : formatMoney(invoice.amount)}
        </td>

        <td className="whitespace-nowrap px-2.5 py-2.5">
          <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ${status.className}`}>
            {status.label}
          </span>
        </td>

        <td className="px-2.5 py-2.5">
          <div className="flex items-center justify-end gap-1">
            {canEdit && invoice.status !== 'confirmed' && (
              <button
                type="button"
                title="确认无误"
                disabled={busy}
                onClick={() => { void onPatch(invoice, { confirm: true }); }}
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-emerald-50 hover:text-emerald-600 disabled:opacity-50"
              >
                <Check size={15} />
              </button>
            )}
            <button
              type="button"
              title="预览原件"
              onClick={() => onPreview(invoice)}
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
            >
              <Eye size={15} />
            </button>
            {canEdit && (
              <button
                type="button"
                title="删除"
                disabled={busy}
                onClick={() => onDelete(invoice)}
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
              >
                <Trash2 size={15} />
              </button>
            )}
          </div>
        </td>
      </tr>
    );
  };

  /** 移动端卡片里的类别下拉：不带 w-full，按内容宽度排，避免撑破一行 */
  const mobileSelect = 'rounded-lg border px-1.5 py-1 text-[11px] outline-none transition focus:ring-2 focus:ring-blue-100 disabled:opacity-60';

  const renderInvoiceCard = ({ invoice }: TableRow) => {
    const category = CATEGORY_META[invoice.category];
    const status = STATUS_META[invoice.status];
    const busy = busyInvoiceId === invoice.id;
    const issues = invoice.issues || [];
    const subLabel = SUB_CATEGORY_LABELS[invoice.subCategory];
    const children = childCountByParent.get(invoice.id);

    return (
      <div key={invoice.id} className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
        <div className="flex items-start gap-2">
          <span className="mt-0.5 flex h-6 min-w-[26px] shrink-0 items-center justify-center rounded-lg bg-slate-100 px-1 text-[11px] font-semibold tabular-nums text-slate-600">
            {invoice.seqNo}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold text-slate-800" title={invoice.seller || invoice.fileName}>
              {invoice.seller || invoice.fileName}
            </p>
            <p className="mt-0.5 line-clamp-2 break-all text-[11px] leading-4 text-slate-400">
              {invoice.itemName ? invoice.itemName.replace(/\*/g, ' ') : invoice.fileName}
              {invoice.invoiceNo ? ` · ${invoice.invoiceNo}` : ''}
            </p>
          </div>
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 ${status.className}`}>
            {status.label}
          </span>
        </div>

        {children && (children.folio > 0 || children.itinerary > 0) && (
          <div className="mt-1.5 flex flex-wrap gap-1 pl-8">
            {children.folio > 0 && (
              <span className="rounded bg-slate-100 px-1 py-0.5 text-[10px] text-slate-500">附水单 {children.folio}</span>
            )}
            {children.itinerary > 0 && (
              <span className="rounded bg-slate-100 px-1 py-0.5 text-[10px] text-slate-500">附行程单 {children.itinerary}</span>
            )}
          </div>
        )}

        {issues.length > 0 && (
          <p className="mt-2 flex items-start gap-1 rounded-xl bg-rose-50 px-2 py-1.5 text-[11px] leading-4 text-rose-600">
            <AlertTriangle size={11} className="mt-0.5 shrink-0" />
            <span>{issues.map((issue) => issue.label).join('；')}</span>
          </p>
        )}

        <div className="mt-2.5 flex items-end justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
            <span className="inline-flex items-center rounded-md bg-slate-50 px-1.5 py-0.5 tabular-nums">
              {invoice.invoiceDate || <span className="text-rose-500">日期缺失</span>}
            </span>
            {invoice.isExpired && (
              <span className="rounded bg-rose-50 px-1 py-0.5 text-[10px] text-rose-600">超期</span>
            )}
            <select
              aria-label="费用类别"
              className={`${mobileSelect} ${category.badge}`}
              value={invoice.category}
              disabled={busy || !canEdit}
              onChange={(event) => {
                void onPatch(invoice, { category: event.target.value as AssistantCategory });
              }}
            >
              {CATEGORY_ORDER.map((key) => (
                <option key={key} value={key}>{CATEGORY_META[key].label}</option>
              ))}
            </select>
            {subLabel && subLabel !== category.label && (
              <span className="text-[10px] text-slate-400">{subLabel}</span>
            )}
          </div>
          <span className="shrink-0 text-[15px] font-semibold tabular-nums text-slate-900">
            {invoice.amount === null
              ? <span className="text-[11px] font-medium text-rose-500">金额待补</span>
              : formatMoney(invoice.amount)}
          </span>
        </div>

        <div className="mt-2 flex items-center justify-end gap-1 border-t border-slate-100 pt-2">
          {canEdit && invoice.status !== 'confirmed' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => { void onPatch(invoice, { confirm: true }); }}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-emerald-700 transition active:bg-emerald-50 disabled:opacity-50"
            >
              <Check size={13} />
              确认
            </button>
          )}
          <button
            type="button"
            onClick={() => onPreview(invoice)}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-slate-600 transition active:bg-slate-100"
          >
            <Eye size={13} />
            预览
          </button>
          {canEdit && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onDelete(invoice)}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-rose-600 transition active:bg-rose-50 disabled:opacity-50"
            >
              <Trash2 size={13} />
              删除
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderAttachmentCard = ({ invoice, orphan }: TableRow) => {
    const busy = busyInvoiceId === invoice.id;
    const kind = invoice.docKind === 'itinerary' ? 'itinerary' : 'folio';
    const dateText = invoice.invoiceDate || '/';
    const stay = invoice.stayFrom && invoice.stayTo
      ? `${invoice.stayFrom.slice(5)} ~ ${invoice.stayTo.slice(5)}${invoice.nights ? ` · ${invoice.nights} 晚` : ''}`
      : (invoice.nights ? `${invoice.nights} 晚` : '');
    const hostLabel = kind === 'folio' ? '住宿发票' : '打车发票';

    return (
      <div key={`attachment-${invoice.id}`} className="ml-3 rounded-2xl border border-slate-200 bg-slate-50/80 p-2.5">
        <div className="flex items-start gap-2">
          <FileText size={13} className="mt-0.5 shrink-0 text-slate-400" />
          <div className="min-w-0 flex-1">
            <p className="break-all text-[12px] leading-5 text-slate-600">
              {invoice.fileName.replace(/\.[a-z0-9]{1,5}$/i, '')}
              <span className="ml-1.5 inline-block rounded bg-slate-200/70 px-1 py-0.5 align-middle text-[10px] text-slate-600">
                {ATTACHMENT_KIND_LABEL[kind]}
              </span>
            </p>
            <p className="mt-0.5 text-[11px] leading-4 text-slate-400">
              {orphan ? (
                <span className="text-rose-600">未匹配到对应的{hostLabel}，请确认归属</span>
              ) : (
                `作为${hostLabel}的附件，不单独计入合计${stay ? ` · ${stay}` : ''}`
              )}
            </p>
          </div>
        </div>

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
            <span className="tabular-nums">{dateText}</span>
            <span>·</span>
            <span>{kind === 'folio' ? '住宿水单' : '打车行程单'}</span>
            <span className="tabular-nums text-slate-500">
              {invoice.amount === null ? '—' : formatMoney(invoice.amount)}
            </span>
            <span className={`inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium ring-1 ${
              orphan ? 'bg-rose-50 text-rose-700 ring-rose-200' : 'bg-slate-100 text-slate-600 ring-slate-200'
            }`}>
              {orphan ? '待配对' : '已配对'}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onPreview(invoice)}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-slate-600 transition active:bg-slate-100"
            >
              <Eye size={13} />
              预览
            </button>
            <button
              type="button"
              disabled={busy || !canEdit}
              onClick={() => onDelete(invoice)}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-slate-500 transition active:bg-rose-50 disabled:opacity-40"
            >
              <Trash2 size={13} />
              删除
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-0 lg:flex lg:flex-1 lg:flex-col lg:overflow-hidden lg:rounded-2xl lg:border lg:border-slate-200 lg:bg-white lg:shadow-sm">
      {/* 窄屏：每张票据一张卡片，避免表格横向滚出屏幕 */}
      <div className="space-y-2 lg:hidden">
        {sections.map((section) => (
          <section key={section.key}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 pb-1.5 pt-1">
              <span className={`h-1.5 w-1.5 rounded-full ${section.dot}`} aria-hidden />
              <span className="text-[12px] font-semibold text-slate-700">{section.label}</span>
              <span className="text-[11px] tabular-nums text-slate-400">
                {section.count} 张 · {formatMoney(section.amount)}
              </span>
              {section.attachmentCount > 0 && (
                <span className="text-[11px] text-slate-400">含 {section.attachmentCount} 张附件</span>
              )}
              {section.count === 0 && section.attachmentCount === 0 && (
                <span className="text-[11px] text-slate-400">暂无单据</span>
              )}
            </div>
            <div className="space-y-2">
              {section.rows.map((row) => (
                row.isAttachment ? renderAttachmentCard(row) : renderInvoiceCard(row)
              ))}
            </div>
          </section>
        ))}
      </div>

      <div className="hidden lg:block lg:flex-1 lg:overflow-auto">
        <table className="w-full min-w-[680px] table-fixed border-collapse text-sm">
          <thead className="sticky top-0 z-10 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500 [&_th]:whitespace-nowrap">
            <tr>
              <th className="w-[40px] px-1.5 py-2.5 text-center font-medium">序号</th>
              <th className="px-2.5 py-2.5 text-left font-medium">发票 / 商家</th>
              <th className="w-[92px] px-2 py-2.5 text-left font-medium">开票日期</th>
              <th className="w-[92px] px-2 py-2.5 text-left font-medium">费用类别</th>
              <th className="w-[74px] px-2 py-2.5 text-right font-medium">金额</th>
              <th className="w-[72px] px-1.5 py-2.5 text-left font-medium">状态</th>
              <th className="w-[104px] px-1 py-2.5 text-right font-medium">操作</th>
            </tr>
          </thead>
          {sections.map((section) => (
            <tbody key={section.key} className="border-t border-slate-200">
              <tr className="bg-slate-50/80">
                <td colSpan={7} className="px-2.5 py-2">
                  <div className="flex items-center gap-2">
                    <span className={`h-1.5 w-1.5 rounded-full ${section.dot}`} aria-hidden />
                    <span className="text-[12px] font-semibold text-slate-700">{section.label}</span>
                    <span className="text-[11px] tabular-nums text-slate-400">
                      {section.count} 张 · {formatMoney(section.amount)}
                    </span>
                    {section.attachmentCount > 0 && (
                      <span className="text-[11px] text-slate-400">含 {section.attachmentCount} 张附件</span>
                    )}
                    {section.count === 0 && section.attachmentCount === 0 && (
                      <span className="text-[11px] text-slate-400">暂无单据</span>
                    )}
                  </div>
                </td>
              </tr>
              {section.rows.map((row) => (
                row.isAttachment ? renderAttachmentRow(row) : renderInvoiceRow(row)
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </div>
  );
}

export default InvoiceTable;
