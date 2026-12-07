import type {
  AssistantCategory,
  AssistantInvoice,
  AssistantInvoiceStatus,
} from '../../shared/api/assistant-api';

export type NotifyFn = (type: 'success' | 'error' | 'info', message: string) => void;

export const CATEGORY_META: Record<AssistantCategory, { label: string; badge: string; dot: string }> = {
  transport: { label: '交通', badge: 'bg-sky-50 text-sky-700 ring-sky-200', dot: 'bg-sky-500' },
  hotel: { label: '住宿', badge: 'bg-violet-50 text-violet-700 ring-violet-200', dot: 'bg-violet-500' },
  meal: { label: '餐饮', badge: 'bg-amber-50 text-amber-700 ring-amber-200', dot: 'bg-amber-500' },
  other: { label: '其他', badge: 'bg-slate-100 text-slate-600 ring-slate-200', dot: 'bg-slate-400' },
};

/**
 * 报销单的四类分组：交通 → 打车 → 住宿 → 餐饮，其他兜底。
 * 打车本是交通的子类，但报销单里通常单独列一节，方便逐张核对行程。
 * 列表分组与顶部类别汇总共用这一份定义，避免两处口径不一致。
 */
export interface InvoiceGroupMeta {
  key: string;
  label: string;
  dot: string;
  badge: string;
  match: (invoice: AssistantInvoice) => boolean;
}

export const INVOICE_GROUPS: InvoiceGroupMeta[] = [
  {
    key: 'transport',
    label: '交通',
    dot: 'bg-sky-500',
    badge: 'bg-sky-50 text-sky-700 ring-sky-200',
    match: (invoice) => invoice.category === 'transport' && invoice.subCategory !== 'taxi',
  },
  {
    key: 'taxi',
    label: '打车',
    dot: 'bg-cyan-500',
    badge: 'bg-cyan-50 text-cyan-700 ring-cyan-200',
    match: (invoice) => invoice.category === 'transport' && invoice.subCategory === 'taxi',
  },
  {
    key: 'hotel',
    label: '住宿',
    dot: 'bg-violet-500',
    badge: 'bg-violet-50 text-violet-700 ring-violet-200',
    match: (invoice) => invoice.category === 'hotel',
  },
  {
    key: 'meal',
    label: '餐饮',
    dot: 'bg-amber-500',
    badge: 'bg-amber-50 text-amber-700 ring-amber-200',
    match: (invoice) => invoice.category === 'meal',
  },
  {
    key: 'other',
    label: '其他',
    dot: 'bg-slate-400',
    badge: 'bg-slate-100 text-slate-600 ring-slate-200',
    match: (invoice) => invoice.category === 'other',
  },
];

/** 前四类是固定分组（空也占位，保证顺序稳定）；「其他」只在有单据时出现 */
export const ALWAYS_SHOWN_GROUP_KEYS = ['transport', 'taxi', 'hotel', 'meal'];

export const CATEGORY_ORDER: AssistantCategory[] = ['transport', 'hotel', 'meal', 'other'];

export const SUB_CATEGORY_LABELS: Record<string, string> = {
  flight: '机票',
  train: '火车',
  ship: '轮船',
  taxi: '打车',
  hotel: '住宿',
  meal: '餐饮',
  other: '其他',
};

export const STATUS_META: Record<AssistantInvoiceStatus, { label: string; className: string }> = {
  parsed: { label: '已识别', className: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  needs_review: { label: '待确认', className: 'bg-rose-50 text-rose-700 ring-rose-200' },
  confirmed: { label: '已确认', className: 'bg-slate-100 text-slate-600 ring-slate-200' },
};

export const QUICK_COMMANDS = [
  { label: '总共多少钱', text: '总共多少钱' },
  { label: '待确认清单', text: '还有哪些待确认' },
  { label: '确认全部', text: '确认' },
];

export function formatMoney(value: string | number | null | undefined): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) { return '¥0.00'; }
  return `¥${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) { return '—'; }
  if (bytes < 1024) { return `${bytes} B`; }
  if (bytes < 1024 * 1024) { return `${(bytes / 1024).toFixed(0)} KB`; }
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatClock(value: string | null | undefined): string {
  const text = String(value || '');
  if (!text) { return ''; }
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) { return ''; }
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}
