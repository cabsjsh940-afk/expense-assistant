/**
 * 报销助手路由
 *
 * 约定与其他模块一致：列表返回 { items }，创建返回 201 + 对象，删除 204，
 * 错误统一 { error, message }。
 *
 * 这里的「对话」不依赖大模型：每条用户消息都由 assistantChat 解析成确定动作，
 * 服务端执行后把结构化结果与自然语言回复一起写回消息表，前端据此渲染。
 */
import path from 'node:path';
import { Router } from 'express';
import AdmZip from 'adm-zip';
import { asyncHandler } from '../services/errorResponse.js';
import { assistantUpload } from '../bootstrap/assistantUpload.js';
import * as store from '../services/assistantStore.js';
import { extractDocumentText, extractFailureMessage } from '../services/documentText.js';
import { parseInvoice, CATEGORY_LABELS } from '../services/invoiceParse.js';
import { planAttachmentNames } from '../services/attachmentNaming.js';
import {
  interpretMessage,
  buildUploadReply,
  buildUpdateReply,
  buildDeleteReply,
  buildConfirmReply,
  buildSummaryReply,
  buildFocusReply,
  buildExportReply,
  buildEmptyExportReply,
  buildArchiveReply,
  buildRestoreReply,
  greetingText,
  helpText,
} from '../services/assistantChat.js';
import { buildReimbursementPackage, buildPackageFilename } from '../services/assistantReportPdf.js';

const { httpError } = store;

const CATEGORIES = ['transport', 'hotel', 'meal', 'other'];
const STATUSES = ['parsed', 'needs_review', 'confirmed'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseId(value, label) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) { throw httpError(400, 'invalid_params', `${label}不合法`); }
  return num;
}

function optionalString(value, label, maxLength) {
  if (value === null || value === undefined) { return ''; }
  const text = String(value).trim();
  if (text.length > maxLength) { throw httpError(400, 'invalid_params', `${label}不能超过 ${maxLength} 字`); }
  return text;
}

function optionalDate(value, label) {
  if (value === null || value === undefined || value === '') { return null; }
  const text = String(value).trim();
  if (!DATE_RE.test(text)) { throw httpError(400, 'invalid_params', `${label}格式应为 YYYY-MM-DD`); }
  return text;
}

function optionalMoney(value, label) {
  if (value === null || value === undefined || value === '') { return null; }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 99999999) {
    throw httpError(400, 'invalid_params', `${label}不合法`);
  }
  return num.toFixed(2);
}

function optionalEnum(value, allowed, label) {
  if (value === null || value === undefined || value === '') { return null; }
  const text = String(value);
  if (!allowed.includes(text)) { throw httpError(400, 'invalid_params', `${label}不合法`); }
  return text;
}

/** 归档后新建时的默认标题：带日期，便于在历史列表里一眼区分是哪一单 */
function defaultSessionTitle() {
  const now = new Date();
  return `${now.getMonth() + 1}月${now.getDate()}日 报销整理`;
}

/** 重命名结果的自然语言回执：写进对话流，方便事后追溯改过哪些文件 */
function buildRenameReply(counts, renamed) {
  if (renamed === 0) {
    if (counts.blocked > 0 || counts.conflict > 0) {
      const parts = [];
      if (counts.blocked > 0) { parts.push(`${counts.blocked} 个缺关键信息`); }
      if (counts.conflict > 0) { parts.push(`${counts.conflict} 个重名`); }
      return `这次没有改名：${parts.join('、')}。补全后可以再点一次「应用重命名」。`;
    }
    return '所有文件名都已符合命名规范，无需改名，可以直接打包下载。';
  }
  const parts = [`已按命名规范重命名 ${renamed} 个文件`];
  if (counts.unchanged > 0) { parts.push(`${counts.unchanged} 个原本就合规`); }
  if (counts.blocked > 0) { parts.push(`${counts.blocked} 个缺信息暂未改`); }
  if (counts.conflict > 0) { parts.push(`${counts.conflict} 个重名暂未改`); }
  if (counts.skipped > 0) { parts.push(`${counts.skipped} 个合并件保留原名`); }
  return `${parts.join('，')}。现在可以一键打包下载原件，或继续生成报销 PDF。`;
}

/** ZIP 内同名文件加序号，直接用中文括号会违反命名规范 */
function uniqueEntryName(fileName, used) {
  const ext = path.extname(fileName);
  const base = ext ? fileName.slice(0, -ext.length) : fileName;
  let candidate = fileName;
  let index = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${base}_${index}${ext}`;
    index += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

/** 把一批文件识别入库，返回每条的处理结果（成功/重复/失败） */
async function ingestFiles({ sessionId, userId, files }) {
  const travels = await store.listUserTravels(userId);
  const results = [];

  for (const file of files) {
    const sameFile = await store.findInvoiceBySha(sessionId, file.sha256);
    if (sameFile) {
      results.push({ fileName: file.filename, duplicate: sameFile });
      continue;
    }

    let extracted;
    let parsed;
    try {
      // PDF 走 pdfjs，Word（.doc / .docx）走 documentText 里的容器解析
      extracted = await extractDocumentText(file);
      parsed = parseInvoice({
        text: extracted.text,
        lines: extracted.pages.flat(),
        // 带坐标的片段：打车票/行程单的「起点-终点」要按表格列抽，纯文本会抽到表头词
        fragmentPages: extracted.fragmentPages,
        fileName: file.filename,
        pageCount: extracted.pageCount,
      });
    } catch (error) {
      results.push({ fileName: file.filename, failed: extractFailureMessage(file, error) });
      continue;
    }

    if (parsed.invoiceNo) {
      const sameNo = await store.findInvoiceByNo(sessionId, parsed.invoiceNo);
      if (sameNo) {
        results.push({ fileName: file.filename, duplicate: sameNo });
        continue;
      }
    }

    const travel = store.matchTravel(travels, parsed.invoiceDate);
    let row;
    try {
      row = await store.insertInvoice(sessionId, {
        fileName: file.filename,
        mimeType: file.mimeType,
        byteSize: file.byteSize,
        pageCount: extracted.pageCount,
        sha256: file.sha256,
        content: file.buffer,
        invoiceNo: parsed.invoiceNo,
        invoiceDate: parsed.invoiceDate,
        amount: parsed.amount,
        taxAmount: parsed.taxAmount,
        seller: parsed.seller,
        buyer: parsed.buyer,
        itemName: parsed.itemName,
        rawText: parsed.rawText,
        category: parsed.category,
        subCategory: parsed.subCategory,
        travelId: travel ? travel.id : null,
        confidence: parsed.confidence,
        status: parsed.status,
        issues: parsed.issues,
        docKind: parsed.docKind,
        nights: parsed.nights,
        stayFrom: parsed.stayFrom,
        stayTo: parsed.stayTo,
        routeFrom: parsed.routeFrom,
        routeTo: parsed.routeTo,
        tripLegs: parsed.tripLegs,
      });
    } catch (error) {
      if (error.code === '23505') {
        results.push({ fileName: file.filename, failed: '这张发票已存在（发票号重复）' });
        continue;
      }
      throw error;
    }

    results.push({
      invoiceId: row.id,
      seqNo: row.seqNo,
      fileName: row.fileName,
      status: row.status,
      issues: row.issues,
      invoiceDate: row.invoiceDate,
      amount: row.amount,
      seller: row.seller,
      docKind: row.docKind,
      categoryLabel: row.docKind === 'folio'
        ? '住宿水单'
        : (row.docKind === 'itinerary' ? '打车行程单' : (CATEGORY_LABELS[row.category] || '其他')),
      travelLabel: travel ? travel.label : '',
    });
  }

  // 水单/行程单要挂到宿主发票上才算归位，上传后立刻重算一次配对，
  // 并把结果回填给对话文案，好让回复里能说清「挂到了第几张」
  if (results.some((item) => item.docKind === 'folio' || item.docKind === 'itinerary')) {
    const rebound = await store.rebindAttachments(sessionId).catch(() => null);
    if (rebound) {
      const byId = new Map(rebound.map((invoice) => [invoice.id, invoice]));
      const seqById = new Map(rebound.map((invoice) => [invoice.id, invoice.seqNo]));
      for (const item of results) {
        if (item.docKind !== 'folio' && item.docKind !== 'itinerary') { continue; }
        if (!item.invoiceId) { continue; }
        const row = byId.get(item.invoiceId);
        item.attachedToSeq = row && row.parentId ? (seqById.get(row.parentId) ?? null) : null;
        item.nights = row ? row.nights : null;
      }
    }
  }

  return results;
}

export default function createAssistantRoutes({ requireAuth, requirePermission }) {
  const router = Router();
  const view = requirePermission('assistant.view');
  const edit = requirePermission('assistant.edit');
  const exportPdf = requirePermission('assistant.export');

  const isAdmin = (user) => user && user.isSuperAdmin === true;

  /** 组装一次完整状态：前端每次动作后都用它刷新左右两栏 */
  async function loadState(user, sessionId, extra = {}) {
    const session = await store.getSession(user.id, sessionId, isAdmin(user));
    const [messages, invoices, travels, documents] = await Promise.all([
      store.listMessages(sessionId),
      store.listInvoices(sessionId),
      store.listUserTravels(session.ownerId || user.id),
      store.listDocuments(sessionId),
    ]);
    const summary = store.summarize(invoices, travels);
    return {
      session,
      messages,
      invoices,
      travels,
      documents,
      summary,
      ...extra,
    };
  }

  // -------------------------------------------------------------
  // 会话
  // -------------------------------------------------------------
  router.get('/sessions', requireAuth, view, asyncHandler(async (req, res) => {
    // scope=active（默认，进行中）/ archived（历史归档）/ all
    const items = await store.listSessions(req.authUser.id, {
      limit: req.query.limit,
      scope: optionalEnum(req.query.scope, ['active', 'archived', 'all'], '列表范围') || 'active',
    });
    return res.json({ items });
  }));

  router.post('/sessions', requireAuth, edit, asyncHandler(async (req, res) => {
    const title = optionalString(req.body?.title, '标题', 60) || '本次出差报销';
    // inheritFrom：沿用上一单的申请人与报销部门（OA 编号不继承）
    const inheritFrom = req.body?.inheritFrom
      ? parseId(req.body.inheritFrom, '会话 ID')
      : null;
    const session = await store.createSession(req.authUser.id, title, { inheritFrom });
    const travels = await store.listUserTravels(req.authUser.id);
    await store.addMessage(session.id, 'assistant', greetingText(travels), { kind: 'greeting' });
    const state = await loadState(req.authUser, session.id);
    return res.status(201).json(state);
  }));

  /**
   * 归档本次报销。
   * openNew（默认 true）：归档的同时开启一个新的报销整理，把上一单的
   * 申请人与报销部门带过去，省去重复填写；OA 编号必须重新申请，故意不继承。
   * 归档只是收纳：这一单之后仍可打开继续编辑，也可调用 /restore 放回进行中。
   */
  router.post('/sessions/:id/archive', requireAuth, edit, asyncHandler(async (req, res) => {
    const sessionId = parseId(req.params.id, '会话 ID');
    const openNew = req.body?.openNew !== false;
    const admin = isAdmin(req.authUser);

    const current = await store.getSession(req.authUser.id, sessionId, admin);
    const archived = await store.archiveSession(req.authUser.id, sessionId, admin);
    const invoices = await store.listInvoices(sessionId);
    const travels = await store.listUserTravels(current.ownerId || req.authUser.id);    const summary = store.summarize(invoices, travels);

    let nextState = null;
    if (openNew) {
      const title = optionalString(req.body?.title, '标题', 60) || defaultSessionTitle();
      const next = await store.createSession(req.authUser.id, title, { inheritFrom: sessionId });
      await store.addMessage(next.id, 'assistant', greetingText(travels), { kind: 'greeting' });
      nextState = await loadState(req.authUser, next.id);
    }

    const reply = buildArchiveReply(archived, summary, nextState ? nextState.session : null);
    await store.addMessage(sessionId, 'assistant', reply, {
      kind: 'archive',
      archivedAt: archived.archivedAt,
      nextSessionId: nextState ? nextState.session.id : null,
    });
    await store.touchSession(sessionId);

    return res.json({ archived, state: nextState });
  }));

  /** 恢复为进行中：清空归档时间，返回完整状态供前端直接接管 */
  router.post('/sessions/:id/restore', requireAuth, edit, asyncHandler(async (req, res) => {
    const sessionId = parseId(req.params.id, '会话 ID');
    const session = await store.restoreSession(req.authUser.id, sessionId, isAdmin(req.authUser));
    await store.addMessage(sessionId, 'assistant', buildRestoreReply(session), { kind: 'text' });
    const state = await loadState(req.authUser, sessionId);
    return res.json(state);
  }));

  router.get('/sessions/:id', requireAuth, view, asyncHandler(async (req, res) => {
    const state = await loadState(req.authUser, parseId(req.params.id, '会话 ID'));
    return res.json(state);
  }));

  router.patch('/sessions/:id', requireAuth, edit, asyncHandler(async (req, res) => {
    const title = optionalString(req.body?.title, '标题', 60);
    // 空标题会让列表里这一行变成空白，比默认标题更难认，直接挡掉
    if (!title) { throw httpError(400, 'invalid_params', '名称不能为空'); }
    const session = await store.renameSession(
      req.authUser.id,
      parseId(req.params.id, '会话 ID'),
      title,
    );
    return res.json(session);
  }));

  router.delete('/sessions/:id', requireAuth, edit, asyncHandler(async (req, res) => {
    await store.deleteSession(req.authUser.id, parseId(req.params.id, '会话 ID'));
    return res.status(204).end();
  }));

  // -------------------------------------------------------------
  // 单据抬头（申请人 / 报销部门 / OA 流程编号）
  //   模板首页要求三栏齐全，导出时强校验，这里只负责保存
  // -------------------------------------------------------------
  router.patch('/sessions/:id/header', requireAuth, edit, asyncHandler(async (req, res) => {
    const sessionId = parseId(req.params.id, '会话 ID');
    const body = req.body || {};
    const header = {};
    if (body.applicantName !== undefined) {
      header.applicantName = optionalString(body.applicantName, '申请人', 40);
    }
    if (body.department !== undefined) {
      header.department = optionalString(body.department, '报销部门', 60);
    }
    if (body.oaNo !== undefined) {
      header.oaNo = optionalString(body.oaNo, 'OA 流程编号', 40);
    }
    const session = await store.updateSessionHeader(
      req.authUser.id,
      sessionId,
      header,
      isAdmin(req.authUser),
    );
    return res.json(session);
  }));

  router.get('/help', requireAuth, view, asyncHandler(async (req, res) => {
    return res.json({ content: helpText() });
  }));

  // -------------------------------------------------------------
  // 上传发票（一次多个）
  // -------------------------------------------------------------
  router.post('/sessions/:id/invoices', requireAuth, edit, assistantUpload, asyncHandler(async (req, res) => {
    const sessionId = parseId(req.params.id, '会话 ID');
    const session = await store.getSession(req.authUser.id, sessionId, isAdmin(req.authUser));

    const results = await ingestFiles({
      sessionId,
      userId: session.ownerId || req.authUser.id,
      files: req.assistantFiles,
    });

    const travels = await store.listUserTravels(session.ownerId || req.authUser.id);
    const invoices = await store.listInvoices(sessionId);
    const summary = store.summarize(invoices, travels);
    // 文件此时已经入库，回复文案再出错也不能让整批上传变成 500：
    // 那样前端只看到「服务暂时不可用」，既不知道哪些文件失败，也会把后面的批次整批放弃
    let reply;
    try {
      reply = buildUploadReply(results, summary);
    } catch (error) {
      console.error('[assistant] 生成上传回复失败', error);
      reply = `已收到 ${results.length} 个文件，当前共 ${summary.count} 张发票，合计 ${summary.totalAmount}。逐张结果请刷新后查看右侧清单。`;
    }
    const message = await store.addMessage(sessionId, 'assistant', reply, {
      kind: 'upload',
      results,
      summary,
    });
    await store.touchSession(sessionId);

    const state = await loadState(req.authUser, sessionId);
    return res.status(201).json({ ...state, message, results });
  }));

  // -------------------------------------------------------------
  // 对话
  // -------------------------------------------------------------
  router.post('/sessions/:id/messages', requireAuth, edit, asyncHandler(async (req, res) => {
    const sessionId = parseId(req.params.id, '会话 ID');
    const session = await store.getSession(req.authUser.id, sessionId, isAdmin(req.authUser));
    const content = optionalString(req.body?.content, '消息内容', 500);
    if (!content) { throw httpError(400, 'invalid_params', '消息内容不能为空'); }

    const ownerId = session.ownerId || req.authUser.id;
    const travels = await store.listUserTravels(ownerId);
    let invoices = await store.listInvoices(sessionId);

    const userMessage = await store.addMessage(sessionId, 'user', content, null);
    const decision = interpretMessage(content, { invoices, travels });

    let replyText = decision.reply || '';
    let payload = { kind: 'text', intent: decision.intent };

    if (decision.intent === 'update') {
      const updated = [];
      for (const target of decision.targets) {
        const patch = {};
        if (decision.changes.category) {
          patch.category = decision.changes.category;
          patch.subCategory = decision.changes.subCategory || 'other';
          // 类别由用户明确指定后，「无法判断类别」这条待确认原因自动消解
          const remaining = (target.issues || []).filter((issue) => issue.code !== 'unknown_category');
          patch.issues = remaining;
          if (remaining.length === 0 && target.status === 'needs_review') { patch.status = 'parsed'; }
        }
        if ('travelId' in decision.changes) { patch.travelId = decision.changes.travelId; }
        if (decision.changes.amount) { patch.amount = decision.changes.amount; }
        if (decision.changes.invoiceDate) { patch.invoiceDate = decision.changes.invoiceDate; }
        if (decision.changes.note) { patch.note = decision.changes.note; }

        if (decision.changes.amount) {
          const remaining = (patch.issues || target.issues || []).filter((issue) => issue.code !== 'missing_amount');
          patch.issues = remaining;
          if (remaining.length === 0 && (patch.status || target.status) === 'needs_review') { patch.status = 'parsed'; }
        }
        if (decision.changes.invoiceDate) {
          const remaining = (patch.issues || target.issues || []).filter((issue) => issue.code !== 'missing_date');
          patch.issues = remaining;
          if (remaining.length === 0 && (patch.status || target.status) === 'needs_review') { patch.status = 'parsed'; }
        }

        updated.push(await store.updateInvoice(sessionId, target.id, patch));
      }
      invoices = await store.listInvoices(sessionId);
      replyText = buildUpdateReply(updated, decision.changes);
      payload = { kind: 'update', intent: 'update', changes: decision.changes, updatedIds: updated.map((item) => item.id) };
    } else if (decision.intent === 'delete') {
      const deleted = decision.targets;
      for (const target of deleted) {
        await store.deleteInvoice(sessionId, target.id);
      }
      invoices = await store.listInvoices(sessionId);
      replyText = buildDeleteReply(deleted, invoices);
      payload = { kind: 'delete', intent: 'delete', deletedSeqs: deleted.map((item) => item.seqNo) };
    } else if (decision.intent === 'confirm') {
      const confirmed = [];
      for (const target of decision.targets) {
        confirmed.push(await store.updateInvoice(sessionId, target.id, { status: 'confirmed' }));
      }
      invoices = await store.listInvoices(sessionId);
      const remaining = invoices.filter((invoice) => invoice.status === 'needs_review');
      replyText = buildConfirmReply(confirmed, remaining);
      payload = { kind: 'confirm', intent: 'confirm', confirmedIds: confirmed.map((item) => item.id) };
    } else if (decision.intent === 'query') {
      const summary = store.summarize(invoices, travels);
      replyText = buildSummaryReply(summary, invoices, decision.mode);
      payload = { kind: 'summary', intent: 'query', summary };
    } else if (decision.intent === 'focus') {
      replyText = buildFocusReply(decision.targets);
      payload = { kind: 'focus', intent: 'focus', seqNos: decision.targets.map((item) => item.seqNo) };
    } else if (decision.intent === 'help') {
      payload = { kind: 'help', intent: 'help' };
    }

    // 改类别或删票都可能让水单失去宿主（例如把住宿改成餐费），重算一次归属
    if (decision.intent === 'update' || decision.intent === 'delete') {
      invoices = await store.rebindAttachments(sessionId);
    }

    const assistantMessage = await store.addMessage(sessionId, 'assistant', replyText, payload);
    await store.touchSession(sessionId);

    const state = await loadState(req.authUser, sessionId);
    return res.json({ ...state, messages: [...state.messages], userMessage, assistantMessage });
  }));

  // -------------------------------------------------------------
  // 发票维护（右侧表格的就地编辑）
  // -------------------------------------------------------------
  router.patch('/sessions/:id/invoices/:invoiceId', requireAuth, edit, asyncHandler(async (req, res) => {
    const sessionId = parseId(req.params.id, '会话 ID');
    const invoiceId = parseId(req.params.invoiceId, '发票 ID');
    const session = await store.getSession(req.authUser.id, sessionId, isAdmin(req.authUser));
    const current = await store.getInvoice(sessionId, invoiceId);
    const body = req.body || {};
    const patch = {};

    if (body.category !== undefined) { patch.category = optionalEnum(body.category, CATEGORIES, '费用类别'); }
    if (body.subCategory !== undefined) { patch.subCategory = optionalString(body.subCategory, '子类', 20) || 'other'; }
    // 只改大类时子类跟随，避免出现「住宿/其他」这种自相矛盾的组合
    else if (body.category !== undefined) {
      patch.subCategory = body.category === 'transport' ? 'taxi' : body.category;
    }
    if (body.travelId !== undefined) {
      patch.travelId = body.travelId === null || body.travelId === ''
        ? null
        : parseId(body.travelId, '出差单');
    }
    if (body.amount !== undefined) { patch.amount = optionalMoney(body.amount, '金额'); }
    if (body.invoiceDate !== undefined) { patch.invoiceDate = optionalDate(body.invoiceDate, '开票日期'); }
    if (body.invoiceNo !== undefined) { patch.invoiceNo = optionalString(body.invoiceNo, '发票号码', 40); }
    if (body.seller !== undefined) { patch.seller = optionalString(body.seller, '销售方', 120); }
    if (body.note !== undefined) { patch.note = optionalString(body.note, '备注', 200); }
    if (body.status !== undefined) { patch.status = optionalEnum(body.status, STATUSES, '状态'); }
    if (body.confirm === true) { patch.status = 'confirmed'; }

    // 关键信息补全后，把对应的待确认原因摘掉
    const issues = (current.issues || []).filter((issue) => {
      if (issue.code === 'missing_amount' && 'amount' in patch) { return false; }
      if (issue.code === 'missing_date' && 'invoiceDate' in patch) { return false; }
      if (issue.code === 'missing_invoice_no' && 'invoiceNo' in patch) { return false; }
      if (issue.code === 'missing_seller' && 'seller' in patch) { return false; }
      if (issue.code === 'unknown_category' && 'category' in patch) { return false; }
      return true;
    });
    patch.issues = issues;
    if (patch.status === undefined && current.status === 'needs_review' && issues.length === 0) {
      patch.status = 'parsed';
    }

    const invoice = await store.updateInvoice(sessionId, invoiceId, patch);
    // 改类别或金额会让水单的归属失效，重算后再返回，避免前端看到过期的配对
    let invoices = await store.listInvoices(sessionId);
    if ('category' in patch || 'amount' in patch) {
      invoices = await store.rebindAttachments(sessionId);
    }
    const travels = await store.listUserTravels(session.ownerId || req.authUser.id);
    return res.json({ invoice, invoices, summary: store.summarize(invoices, travels) });
  }));

  router.delete('/sessions/:id/invoices/:invoiceId', requireAuth, edit, asyncHandler(async (req, res) => {
    const sessionId = parseId(req.params.id, '会话 ID');
    await store.getSession(req.authUser.id, sessionId, isAdmin(req.authUser));
    await store.deleteInvoice(sessionId, parseId(req.params.invoiceId, '发票 ID'));
    // 删掉宿主发票后，其水单会被置空 parent_id，需要重新找归属
    await store.rebindAttachments(sessionId);
    return res.status(204).end();
  }));

  router.get('/sessions/:id/invoices/:invoiceId/file', requireAuth, view, asyncHandler(async (req, res) => {
    const sessionId = parseId(req.params.id, '会话 ID');
    await store.getSession(req.authUser.id, sessionId, isAdmin(req.authUser));
    const binary = await store.getInvoiceBinary(sessionId, parseId(req.params.invoiceId, '发票 ID'));
    // 按原件真实类型返回：PDF 走浏览器内嵌预览，Word 没有通用预览器，直接下载
    const mimeType = binary.mimeType || 'application/pdf';
    const inline = mimeType === 'application/pdf';
    res.setHeader('Content-Type', mimeType);
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(binary.fileName)}`,
    );
    return res.end(binary.content);
  }));

  // -------------------------------------------------------------
  // 附件重命名（报销整理前的第一步）
  //   apply=false（默认）：只返回方案，供页面预览「当前名 → 新名」
  //   apply=true：把 status=rename 的写回 file_name，其余原样保留
  // 只改展示名与下载名，不动 content / seq_no / parent_id，
  // 所以后面的配对、汇总与生成 PDF 完全不受影响。
  // -------------------------------------------------------------
  router.post('/sessions/:id/attachments/rename', requireAuth, edit, asyncHandler(async (req, res) => {
    const sessionId = parseId(req.params.id, '会话 ID');
    const session = await store.getSession(req.authUser.id, sessionId, isAdmin(req.authUser));
    const ownerId = session.ownerId || req.authUser.id;
    const apply = req.body?.apply === true;
    const fallbackCity = optionalString(req.body?.city, '城市', 12);

    const [invoices, travels, rawTexts] = await Promise.all([
      store.listInvoices(sessionId),
      store.listUserTravels(ownerId),
      store.listTransportRawTexts(sessionId),
    ]);

    const plan = planAttachmentNames(invoices, { travels, rawTexts, fallbackCity });

    if (!apply) {
      return res.json({
        dryRun: true,
        results: plan.results,
        counts: plan.counts,
        city: fallbackCity,
      });
    }

    const updates = plan.results
      .filter((entry) => entry.status === 'rename')
      .map((entry) => ({ id: entry.id, fileName: entry.newName }));
    const renamed = await store.renameInvoices(sessionId, updates);

    const reply = buildRenameReply(plan.counts, renamed);
    const message = await store.addMessage(sessionId, 'assistant', reply, {
      kind: 'rename',
      renamed,
      counts: plan.counts,
      results: plan.results,
    });

    const state = await loadState(req.authUser, sessionId);
    return res.json({
      ...state,
      dryRun: false,
      renamed,
      results: plan.results,
      counts: plan.counts,
      message,
    });
  }));

  /**
   * 一键打包下载全部附件原件（发票 + 水单 + 行程单）。
   * 文件名取库里的 file_name：先重命名再下载，本地拿到的就是规范名，
   * 且按 seq_no 排序，与报销 PDF 的装订顺序一致。
   */
  router.get('/sessions/:id/attachments/package', requireAuth, view, asyncHandler(async (req, res) => {
    const sessionId = parseId(req.params.id, '会话 ID');
    await store.getSession(req.authUser.id, sessionId, isAdmin(req.authUser));

    const items = await store.listInvoiceBinaries(sessionId);
    if (items.length === 0) {
      throw httpError(400, 'empty_session', '还没有可打包的附件，请先上传发票');
    }

    const zip = new AdmZip();
    const used = new Set();
    for (const item of items) {
      const ext = path.extname(item.fileName) || '.pdf';
      const name = uniqueEntryName(item.fileName || `附件-${item.seqNo}${ext}`, used);
      zip.addFile(name, item.content);
    }
    const buffer = zip.toBuffer();

    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const fileName = `票据原件_${stamp}_${items.length}份.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    );
    res.setHeader('Content-Length', String(buffer.length));
    res.setHeader('Cache-Control', 'no-store');
    return res.end(buffer);
  }));

  // -------------------------------------------------------------
  // 导出
  // -------------------------------------------------------------
  router.post('/sessions/:id/export', requireAuth, exportPdf, asyncHandler(async (req, res) => {
    const sessionId = parseId(req.params.id, '会话 ID');
    const session = await store.getSession(req.authUser.id, sessionId, isAdmin(req.authUser));
    const ownerId = session.ownerId || req.authUser.id;

    const [invoices, travels] = await Promise.all([
      store.listInvoices(sessionId),
      store.listUserTravels(ownerId),
    ]);

    if (invoices.length === 0) {
      const message = await store.addMessage(sessionId, 'assistant', buildEmptyExportReply(), { kind: 'text' });
      return res.status(400).json({
        error: 'empty_session',
        message: '会话里还没有发票',
        assistantMessage: message,
      });
    }

    // 模板「费用报销单据首页」要求抬头三栏齐全，缺一项就不出文件
    const header = {
      applicantName: session.applicantName || '',
      department: session.department || '',
      oaNo: session.oaNo || '',
    };
    const missingFields = [
      { key: 'applicantName', label: '申请人' },
      { key: 'department', label: '报销部门' },
      { key: 'oaNo', label: 'OA 流程编号' },
    ].filter((field) => !String(header[field.key] || '').trim());

    if (missingFields.length > 0) {
      return res.status(400).json({
        error: 'missing_header',
        message: `请先填写单据抬头：${missingFields.map((field) => field.label).join('、')}`,
        fields: missingFields.map((field) => field.key),
      });
    }

    const invoiceBinaries = new Map();
    for (const invoice of invoices) {
      const binary = await store.getInvoiceBinary(sessionId, invoice.id);
      invoiceBinaries.set(invoice.id, binary.content);
    }

    const summary = store.summarize(invoices, travels);
    const ownerName = header.applicantName || req.authUser.displayName || req.authUser.username || '申请人';
    const fileName = buildPackageFilename(ownerName, header.oaNo, new Date().toISOString().slice(0, 10));

    const pkg = await buildReimbursementPackage({
      invoices,
      travels,
      summary,
      header,
      title: session.title,
      invoiceBinaries,
    });

    const document = await store.saveDocument(sessionId, {
      fileName,
      byteSize: pkg.buffer.length,
      pageCount: pkg.pageCount,
      invoiceCount: summary.count,
      totalAmount: summary.totalAmount,
      content: pkg.buffer,
    });

    const reply = buildExportReply(document, summary, {
      summaryPageCount: pkg.summaryPageCount,
      attachmentsMerged: pkg.attachmentsMerged,
      unmerged: pkg.unmerged,
      converted: pkg.converted,
      index: pkg.index,
      types: pkg.types,
    });
    const message = await store.addMessage(sessionId, 'assistant', reply, {
      kind: 'export',
      document,
      summary,
    });

    const state = await loadState(req.authUser, sessionId);
    return res.status(201).json({ ...state, document, message, unmerged: pkg.unmerged });
  }));

  router.get('/documents/:documentId', requireAuth, view, asyncHandler(async (req, res) => {
    const documentId = parseId(req.params.documentId, '文件 ID');
    const binary = await store.getDocument(req.authUser.id, documentId, isAdmin(req.authUser));
    // ?inline=1 供页面内预览（浏览器内嵌阅读器直接渲染），默认仍是下载
    const disposition = req.query.inline === '1' ? 'inline' : 'attachment';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(binary.fileName)}`);
    res.setHeader('Content-Length', String(binary.content.length));
    // 预览必须回源校验，否则改完发票再看预览还是旧文件
    res.setHeader('Cache-Control', 'no-store');
    return res.end(binary.content);
  }));

  return router;
}
