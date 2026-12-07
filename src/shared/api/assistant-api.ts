import { apiRequest, apiRequestResponse } from './api-client';

export type AssistantCategory = 'transport' | 'hotel' | 'meal' | 'other';
export type AssistantInvoiceStatus = 'parsed' | 'needs_review' | 'confirmed';
/** invoice 正常发票参与合计；folio 是酒店结账单（水单）、itinerary 是打车行程单，都挂在发票后面作附件 */
export type AssistantDocKind = 'invoice' | 'folio' | 'itinerary';

/** 附件类单据：不含发票号码，不算一笔费用，紧跟在宿主发票后面展示 */
export function isAttachmentDoc(docKind: AssistantDocKind): boolean {
  return docKind === 'folio' || docKind === 'itinerary';
}

export interface InvoiceIssue {
  code: string;
  field: string;
  label: string;
}

export interface AssistantInvoice {
  id: number;
  sessionId: number;
  seqNo: number;
  fileName: string;
  mimeType: string;
  byteSize: number;
  pageCount: number;
  invoiceNo: string;
  invoiceDate: string | null;
  amount: string | null;
  taxAmount: string | null;
  seller: string;
  buyer: string;
  itemName: string;
  category: AssistantCategory;
  subCategory: string;
  travelId: number | null;
  confidence: number;
  status: AssistantInvoiceStatus;
  issues: InvoiceIssue[];
  note: string;
  isExpired: boolean;
  createdAt: string | null;
  docKind: AssistantDocKind;
  /** 水单所属的住宿发票 id */
  parentId: number | null;
  nights: number | null;
  stayFrom: string | null;
  stayTo: string | null;
  routeFrom: string;
  routeTo: string;
  /** 行程段：打车票/行程单的起点终点，首页摘要按它拼「起点-终点」 */
  tripLegs: Array<{ from: string; to: string }>;
}

export interface AssistantTravel {
  id: number;
  destinationCity: string;
  departAt: string;
  returnAt: string;
  departDate: string;
  returnDate: string;
  status: string;
  purpose: string;
  label: string;
}

export interface CategoryGroup {
  /** 汇总分组键：taxi 是交通下单独统计的打车 */
  category: AssistantCategory | 'taxi';
  label: string;
  count: number;
  amount: string;
}

export interface TravelGroup {
  travelId: number | null;
  label: string;
  count: number;
  amount: string;
}

export interface AssistantSummary {
  count: number;
  totalAmount: string;
  /** 上传的文件总数（发票 + 水单/行程单） */
  documentCount: number;
  /** 附件张数（水单 + 行程单） */
  folioCount: number;
  attachmentCount?: number;
  unpairedFolio: number;
  unpairedAttachment?: number;
  needsReview: number;
  missingAmount: number;
  expired: number;
  byCategory: CategoryGroup[];
  byTravel: TravelGroup[];
}

export interface AssistantMessage {
  id: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
  payload: Record<string, unknown> | null;
  createdAt: string | null;
}

export interface AssistantSession {
  id: number;
  title: string;
  status: string;
  applicantName: string;
  department: string;
  oaNo: string;
  /** 归档时间；非空即已归档。归档不影响编辑，只是从「进行中」列表收起 */
  archivedAt: string | null;
  ownerId?: number;
  invoiceCount?: number;
  totalAmount?: string;
  createdAt: string | null;
  updatedAt: string | null;
}

/** 会话列表范围：进行中 / 历史归档 / 全部 */
export type SessionScope = 'active' | 'archived' | 'all';

/** 单据抬头：模板首页要求三栏齐全才允许导出 */
export interface SessionHeader {
  applicantName?: string;
  department?: string;
  oaNo?: string;
}

export interface AssistantDocument {
  id: number;
  fileName: string;
  byteSize: number;
  pageCount: number;
  invoiceCount: number;
  totalAmount: string;
  createdAt: string | null;
}

export interface UploadResult {
  invoiceId?: number;
  seqNo?: number;
  fileName: string;
  status?: AssistantInvoiceStatus;
  issues?: InvoiceIssue[];
  invoiceDate?: string | null;
  amount?: string | null;
  seller?: string;
  categoryLabel?: string;
  travelLabel?: string;
  /** folio / itinerary 属于附件，不计入发票张数 */
  docKind?: 'invoice' | 'folio' | 'itinerary';
  /** 附件挂到了第几张发票；null 表示没配上 */
  attachedToSeq?: number | null;
  nights?: number | null;
  duplicate?: { id: number; seqNo: number };
  failed?: string;
}

export interface AssistantState {
  session: AssistantSession;
  messages: AssistantMessage[];
  invoices: AssistantInvoice[];
  travels: AssistantTravel[];
  documents: AssistantDocument[];
  summary: AssistantSummary;
}

/** 附件重命名的处理状态：改 / 已合规 / 缺信息 / 重名 / 汇总件保留原名 */
export type AttachmentRenameStatus = 'rename' | 'unchanged' | 'blocked' | 'conflict' | 'skipped';

export interface AttachmentRenameEntry {
  id: number;
  seqNo: number;
  docKind: AssistantDocKind;
  /** 当前展示名 */
  fileName: string;
  /** 按规范生成的新名；blocked / conflict 时为空 */
  newName: string;
  status: AttachmentRenameStatus;
  /** 改名理由或未改原因，直接展示给用户核对 */
  reason: string;
  /** 「打车发票」「住宿水单」这类可读标签 */
  label: string;
  kind: string;
  date: string;
  place: string;
  amount: number | null;
}

export interface AttachmentRenameCounts {
  total: number;
  rename: number;
  unchanged: number;
  blocked: number;
  conflict: number;
  skipped: number;
}

export interface AttachmentRenamePlan {
  /** true 表示只是预览，库里还没改 */
  dryRun: boolean;
  results: AttachmentRenameEntry[];
  counts: AttachmentRenameCounts;
  /** 这次用的「本批城市」，回填输入框 */
  city: string;
}

export interface AttachmentRenameResponse extends AssistantState, AttachmentRenamePlan {
  renamed: number;
}

export interface UploadResponse extends AssistantState {
  message: AssistantMessage;
  results: UploadResult[];
}

export interface MessageResponse extends AssistantState {
  userMessage: AssistantMessage;
  assistantMessage: AssistantMessage;
}

export interface ExportResponse extends AssistantState {
  document: AssistantDocument;
  message: AssistantMessage;
  unmerged: string[];
}

export interface ArchiveResponse {
  /** 已归档的会话 */
  archived: AssistantSession;
  /** 归档时一并开启的新会话；未开启则为 null */
  state: AssistantState | null;
}

export async function listSessions(scope: SessionScope = 'active'): Promise<AssistantSession[]> {
  const data = await apiRequest<{ items: AssistantSession[] }>(
    `/api/assistant/sessions?scope=${encodeURIComponent(scope)}`,
  );
  return data.items;
}

export async function createSession(title: string, inheritFrom?: number): Promise<AssistantState> {
  return apiRequest<AssistantState>('/api/assistant/sessions', {
    method: 'POST',
    body: JSON.stringify(inheritFrom ? { title, inheritFrom } : { title }),
  });
}

/**
 * 归档本次报销，可同时开启新的报销整理。
 * 归档只是收纳：之后仍可打开继续编辑，也可 restoreSession 放回进行中。
 */
export async function archiveSession(
  sessionId: number,
  options: { openNew?: boolean; title?: string } = {},
): Promise<ArchiveResponse> {
  return apiRequest<ArchiveResponse>(`/api/assistant/sessions/${sessionId}/archive`, {
    method: 'POST',
    body: JSON.stringify({ openNew: options.openNew !== false, title: options.title }),
  });
}

export async function restoreSession(sessionId: number): Promise<AssistantState> {
  return apiRequest<AssistantState>(`/api/assistant/sessions/${sessionId}/restore`, {
    method: 'POST',
  });
}

export async function fetchSession(sessionId: number): Promise<AssistantState> {
  return apiRequest<AssistantState>(`/api/assistant/sessions/${sessionId}`);
}

export async function renameSession(sessionId: number, title: string): Promise<AssistantSession> {
  return apiRequest<AssistantSession>(`/api/assistant/sessions/${sessionId}`, {
    method: 'PATCH',
    body: JSON.stringify({ title }),
  });
}

export async function removeSession(sessionId: number): Promise<void> {
  await apiRequest<void>(`/api/assistant/sessions/${sessionId}`, { method: 'DELETE' });
}

export async function updateSessionHeader(
  sessionId: number,
  header: SessionHeader,
): Promise<AssistantSession> {
  return apiRequest<AssistantSession>(`/api/assistant/sessions/${sessionId}/header`, {
    method: 'PATCH',
    body: JSON.stringify(header),
  });
}

export async function uploadInvoices(sessionId: number, files: File[]): Promise<UploadResponse> {
  const form = new FormData();
  for (const file of files) { form.append('files', file); }
  return apiRequest<UploadResponse>(`/api/assistant/sessions/${sessionId}/invoices`, {
    method: 'POST',
    body: form,
  });
}

export async function sendMessage(sessionId: number, content: string): Promise<MessageResponse> {
  return apiRequest<MessageResponse>(`/api/assistant/sessions/${sessionId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ content }),
  });
}

export interface InvoicePatch {
  category?: AssistantCategory;
  subCategory?: string;
  travelId?: number | null;
  amount?: string | null;
  invoiceDate?: string | null;
  invoiceNo?: string;
  seller?: string;
  note?: string;
  confirm?: boolean;
}

export interface InvoicePatchResponse {
  invoice: AssistantInvoice;
  invoices: AssistantInvoice[];
  summary: AssistantSummary;
}

export async function patchInvoice(
  sessionId: number,
  invoiceId: number,
  patch: InvoicePatch,
): Promise<InvoicePatchResponse> {
  return apiRequest<InvoicePatchResponse>(`/api/assistant/sessions/${sessionId}/invoices/${invoiceId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteInvoice(sessionId: number, invoiceId: number): Promise<void> {
  await apiRequest<void>(`/api/assistant/sessions/${sessionId}/invoices/${invoiceId}`, {
    method: 'DELETE',
  });
}

export async function exportPackage(sessionId: number): Promise<ExportResponse> {
  return apiRequest<ExportResponse>(`/api/assistant/sessions/${sessionId}/export`, {
    method: 'POST',
  });
}

/**
 * 生成附件重命名方案（dry run）。
 * city 是可选的「本批城市」兜底：打车票、部分餐饮票票面没写城市时用它补。
 */
export async function planAttachmentRename(
  sessionId: number,
  city = '',
): Promise<AttachmentRenamePlan> {
  return apiRequest<AttachmentRenamePlan>(`/api/assistant/sessions/${sessionId}/attachments/rename`, {
    method: 'POST',
    body: JSON.stringify({ apply: false, city }),
  });
}

/** 应用重命名：只改展示名，返回改名后的整份会话状态 */
export async function applyAttachmentRename(
  sessionId: number,
  city = '',
): Promise<AttachmentRenameResponse> {
  return apiRequest<AttachmentRenameResponse>(`/api/assistant/sessions/${sessionId}/attachments/rename`, {
    method: 'POST',
    body: JSON.stringify({ apply: true, city }),
  });
}

/** 一键打包下载全部附件原件，ZIP 内文件名与页面展示一致 */
export async function downloadAttachmentPackage(
  sessionId: number,
  fallbackName = '票据原件.zip',
): Promise<void> {
  const response = await apiRequestResponse(`/api/assistant/sessions/${sessionId}/attachments/package`);
  if (!response.ok) {
    const data = await response.json().catch(() => ({} as { message?: string }));
    throw new Error(data?.message || `打包下载失败（HTTP ${response.status}）`);
  }
  const blob = await response.blob();
  const filename = parseContentDisposition(response.headers.get('Content-Disposition')) || fallbackName;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function parseContentDisposition(header: string | null): string | null {
  if (!header) { return null; }
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf8) {
    try { return decodeURIComponent(utf8[1]); } catch { return utf8[1]; }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain ? plain[1] : null;
}

export async function downloadDocument(documentId: number, fallbackName: string): Promise<void> {
  const response = await apiRequestResponse(`/api/assistant/documents/${documentId}`);
  if (!response.ok) {
    const data = await response.json().catch(() => ({} as { message?: string }));
    throw new Error(data?.message || `下载失败（HTTP ${response.status}）`);
  }
  const blob = await response.blob();
  const filename = parseContentDisposition(response.headers.get('Content-Disposition')) || fallbackName;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 原件在浏览器新标签里预览（PDF 内联打开） */
export function invoiceFileUrl(sessionId: number, invoiceId: number): string {
  return `/api/assistant/sessions/${sessionId}/invoices/${invoiceId}/file`;
}

/** 汇总文件的内联预览地址：preview 页用 iframe 直接渲染，不触发下载 */
export function documentPreviewUrl(documentId: number): string {
  return `/api/assistant/documents/${documentId}?inline=1`;
}
