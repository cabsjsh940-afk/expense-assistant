/**
 * 对话式报销助手服务层（biz.asst_* 表）
 *
 * 约定与项目其余模块一致：
 * - 裸 SQL，不做 ORM；
 * - 会话属于创建者，越权一律 404；
 * - 金额统一 toMoney 成两位小数字符串（pg 的 NUMERIC 返回字符串）；
 * - 日期在 SQL 里 to_char，避免 Date 对象的时区偏移；
 * - 列表查询绝不带 content（BYTEA），原件只在下载时单独取。
 */
import { getPlatformDbPool, withPlatformDbTransaction } from './platformDb.js';
import { isInvoiceExpired, CATEGORY_LABELS } from './invoiceParse.js';

export { CATEGORY_LABELS };

export function httpError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function toId(value) {
  if (value === null || value === undefined) { return null; }
  const num = Number(value);
  return Number.isInteger(num) ? num : null;
}

function toMoney(value) {
  if (value === null || value === undefined) { return null; }
  const num = Number(value);
  if (!Number.isFinite(num)) { return null; }
  return num.toFixed(2);
}

function toIsoTimestamp(value) {
  if (!value) { return null; }
  return value instanceof Date ? value.toISOString() : String(value);
}

const INVOICE_COLUMNS = `
  id, session_id, seq_no, file_name, mime_type, byte_size, page_count, sha256,
  invoice_no, to_char(invoice_date, 'YYYY-MM-DD') AS invoice_date,
  amount, tax_amount, seller, buyer, item_name,
  category, sub_category, travel_id, confidence, status, issues, note, created_at,
  doc_kind, parent_id, nights,
  to_char(stay_from, 'YYYY-MM-DD') AS stay_from,
  to_char(stay_to, 'YYYY-MM-DD') AS stay_to,
  route_from, route_to, trip_legs
`;

/**
 * 行程段统一成 `[{ from, to }]`，两端都空的不留。
 * 解析结果直接来自 PDF 片段拼接，可能带换行或 undefined，入库前收一遍。
 */
function normalizeLegs(legs) {
  if (!Array.isArray(legs)) { return []; }
  return legs
    .map((leg) => ({
      from: String(leg?.from || '').trim(),
      to: String(leg?.to || '').trim(),
    }))
    .filter((leg) => leg.from || leg.to);
}

function mapInvoice(row) {
  const issues = Array.isArray(row.issues) ? row.issues : [];
  const isExpired = isInvoiceExpired(row.invoice_date);
  return {
    id: Number(row.id),
    sessionId: Number(row.session_id),
    seqNo: Number(row.seq_no),
    fileName: row.file_name || '',
    mimeType: row.mime_type || 'application/pdf',
    byteSize: Number(row.byte_size || 0),
    pageCount: Number(row.page_count || 0),
    invoiceNo: row.invoice_no || '',
    invoiceDate: row.invoice_date || null,
    amount: toMoney(row.amount),
    taxAmount: toMoney(row.tax_amount),
    seller: row.seller || '',
    buyer: row.buyer || '',
    itemName: row.item_name || '',
    category: row.category || 'other',
    subCategory: row.sub_category || 'other',
    travelId: toId(row.travel_id),
    confidence: Number(row.confidence || 0),
    status: row.status || 'needs_review',
    issues,
    note: row.note || '',
    isExpired,
    createdAt: toIsoTimestamp(row.created_at),
    docKind: row.doc_kind || 'invoice',
    parentId: toId(row.parent_id),
    nights: row.nights === null || row.nights === undefined ? null : Number(row.nights),
    stayFrom: row.stay_from || null,
    stayTo: row.stay_to || null,
    routeFrom: row.route_from || '',
    routeTo: row.route_to || '',
    /** 行程段：打车票/行程单的起点终点，可能多段；摘要按它拼「起点-终点」 */
    tripLegs: Array.isArray(row.trip_legs) ? row.trip_legs : [],
  };
}

function mapTravel(row) {
  // depart_text / return_text 由 SQL 的 to_char 产出，避免 pg 把 TIMESTAMP 转成 Date 后
  // String(Date) 变成 "Sat Nov 01 2026 ..." 这种格式，导致 slice(0,10) 取不到日期
  const departText = String(row.depart_text || '');
  const returnText = String(row.return_text || '');
  return {
    id: Number(row.id),
    destinationCity: row.destination_city || '',
    departAt: departText,
    returnAt: returnText,
    departDate: departText.slice(0, 10),
    returnDate: returnText.slice(0, 10),
    status: row.status || 'draft',
    purpose: row.purpose || '',
    label: `${row.destination_city || '未填目的地'} ${departText.slice(5, 10).replace('-', '/')}~${returnText.slice(5, 10).replace('-', '/')}`,
  };
}

function mapSession(row) {
  return {
    id: Number(row.id),
    title: row.title || '',
    status: row.status || 'open',
    applicantName: row.applicant_name || '',
    department: row.department || '',
    oaNo: row.oa_no || '',
    // 归档与「是否导出过」正交：archived_at 有值即已归档，置空即恢复
    archivedAt: toIsoTimestamp(row.archived_at),
    invoiceCount: row.invoice_count === undefined ? undefined : Number(row.invoice_count),
    totalAmount: row.total_amount === undefined ? undefined : toMoney(row.total_amount),
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

/** 会话的公共列：所有 RETURNING / SELECT 都走这一份，避免漏字段导致归档态被前端抹掉 */
const SESSION_COLUMNS = `
  id, title, status, applicant_name, department, oa_no, archived_at, created_at, updated_at
`;

// ---------------------------------------------------------------
// 会话
// ---------------------------------------------------------------

/**
 * 会话列表。
 * scope：
 *   active   进行中（默认）—— 概览页启动时打开的那一批
 *   archived 已归档 —— 历史报销，仍可打开继续编辑
 *   all      两者合并
 */
export async function listSessions(userId, options = {}) {
  const pool = getPlatformDbPool();
  const limit = Math.min(Math.max(Number(options.limit) || 20, 1), 100);
  const scope = ['active', 'archived', 'all'].includes(options.scope) ? options.scope : 'active';

  const conditions = ['s.owner_id = $1'];
  if (scope === 'active') { conditions.push('s.archived_at IS NULL'); }
  if (scope === 'archived') { conditions.push('s.archived_at IS NOT NULL'); }

  const { rows } = await pool.query(
    `SELECT s.id, s.title, s.status, s.applicant_name, s.department, s.oa_no,
            s.archived_at, s.created_at, s.updated_at,
            COALESCE(i.cnt, 0) AS invoice_count,
            COALESCE(i.total, 0) AS total_amount
       FROM biz.asst_session s
       LEFT JOIN (
         SELECT session_id, COUNT(*) AS cnt, SUM(COALESCE(amount, 0)) AS total
           FROM biz.asst_invoice
          WHERE doc_kind NOT IN ('folio', 'itinerary')
          GROUP BY session_id
       ) i ON i.session_id = s.id
      WHERE ${conditions.join(' AND ')}
      ORDER BY COALESCE(s.archived_at, s.updated_at) DESC
      LIMIT $2`,
    [userId, limit],
  );
  return rows.map(mapSession);
}

/**
 * 新建会话。
 * options.inheritFrom：从指定会话继承「申请人 / 报销部门」——
 *   同一个人连续报销，这两栏基本不变；OA 流程编号必须重新申请，故不继承。
 */
export async function createSession(userId, title, options = {}) {
  const pool = getPlatformDbPool();
  const inheritFrom = toId(options.inheritFrom);
  let applicantName = '';
  let department = '';

  if (inheritFrom) {
    const { rows } = await pool.query(
      'SELECT applicant_name, department FROM biz.asst_session WHERE id = $1 AND owner_id = $2',
      [inheritFrom, userId],
    );
    if (rows.length > 0) {
      applicantName = rows[0].applicant_name || '';
      department = rows[0].department || '';
    }
  }

  const { rows } = await pool.query(
    `INSERT INTO biz.asst_session (owner_id, title, applicant_name, department)
     VALUES ($1, $2, $3, $4)
     RETURNING ${SESSION_COLUMNS}`,
    [userId, String(title || '新建报销整理').slice(0, 60), applicantName, department],
  );
  return mapSession(rows[0]);
}

export async function getSession(userId, sessionId, isAdmin = false) {
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    `SELECT ${SESSION_COLUMNS}, owner_id
       FROM biz.asst_session
      WHERE id = $1 AND ($2::boolean OR owner_id = $3)`,
    [sessionId, isAdmin, userId],
  );
  if (rows.length === 0) { throw httpError(404, 'not_found', '会话不存在'); }
  return { ...mapSession(rows[0]), ownerId: Number(rows[0].owner_id) };
}

/**
 * 归档：收起为历史记录。
 * 只动 archived_at，不代表只读 —— 归档后仍可上传、编辑、导出。
 * 重复归档保持首次归档时间，避免误点后时间跳变。
 */
export async function archiveSession(userId, sessionId, isAdmin = false) {
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    `UPDATE biz.asst_session
        SET archived_at = COALESCE(archived_at, NOW()),
            updated_at  = NOW()
      WHERE id = $1 AND ($2::boolean OR owner_id = $3)
      RETURNING ${SESSION_COLUMNS}`,
    [sessionId, isAdmin, userId],
  );
  if (rows.length === 0) { throw httpError(404, 'not_found', '会话不存在'); }
  return mapSession(rows[0]);
}

/** 恢复为进行中：清空 archived_at，其余不变 */
export async function restoreSession(userId, sessionId, isAdmin = false) {
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    `UPDATE biz.asst_session
        SET archived_at = NULL,
            updated_at  = NOW()
      WHERE id = $1 AND ($2::boolean OR owner_id = $3)
      RETURNING ${SESSION_COLUMNS}`,
    [sessionId, isAdmin, userId],
  );
  if (rows.length === 0) { throw httpError(404, 'not_found', '会话不存在'); }
  return mapSession(rows[0]);
}

/**
 * 更新单据抬头（申请人 / 报销部门 / OA 流程编号）。
 * 三栏是导出前置条件：模板「费用报销单据首页」要求这三项齐全。
 */
export async function updateSessionHeader(userId, sessionId, header, isAdmin = false) {
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    `UPDATE biz.asst_session
        SET applicant_name = COALESCE($4, applicant_name),
            department     = COALESCE($5, department),
            oa_no          = COALESCE($6, oa_no),
            updated_at     = NOW()
      WHERE id = $1 AND ($2::boolean OR owner_id = $3)
      RETURNING ${SESSION_COLUMNS}`,
    [
      sessionId, isAdmin, userId,
      header.applicantName === undefined ? null : String(header.applicantName).trim().slice(0, 40),
      header.department === undefined ? null : String(header.department).trim().slice(0, 60),
      header.oaNo === undefined ? null : String(header.oaNo).trim().slice(0, 40),
    ],
  );
  if (rows.length === 0) { throw httpError(404, 'not_found', '会话不存在'); }
  return mapSession(rows[0]);
}

export async function touchSession(sessionId) {
  const pool = getPlatformDbPool();
  await pool.query('UPDATE biz.asst_session SET updated_at = NOW() WHERE id = $1', [sessionId]);
}

export async function renameSession(userId, sessionId, title) {
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    `UPDATE biz.asst_session SET title = $3, updated_at = NOW()
      WHERE id = $1 AND owner_id = $2
      RETURNING ${SESSION_COLUMNS}`,
    [sessionId, userId, String(title || '').slice(0, 60)],
  );
  if (rows.length === 0) { throw httpError(404, 'not_found', '会话不存在'); }
  return mapSession(rows[0]);
}

export async function deleteSession(userId, sessionId) {
  const pool = getPlatformDbPool();
  const { rowCount } = await pool.query(
    'DELETE FROM biz.asst_session WHERE id = $1 AND owner_id = $2',
    [sessionId, userId],
  );
  if (rowCount === 0) { throw httpError(404, 'not_found', '会话不存在'); }
}

// ---------------------------------------------------------------
// 消息
// ---------------------------------------------------------------
export async function listMessages(sessionId, limit = 200) {
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    `SELECT id, role, content, payload, created_at
       FROM biz.asst_message WHERE session_id = $1
      ORDER BY id ASC LIMIT $2`,
    [sessionId, Math.min(Math.max(Number(limit) || 200, 1), 500)],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    role: row.role,
    content: row.content || '',
    payload: row.payload ?? null,
    createdAt: toIsoTimestamp(row.created_at),
  }));
}

export async function addMessage(sessionId, role, content, payload = null) {
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    `INSERT INTO biz.asst_message (session_id, role, content, payload)
     VALUES ($1, $2, $3, $4)
     RETURNING id, role, content, payload, created_at`,
    [sessionId, role, String(content || ''), payload === null ? null : JSON.stringify(payload)],
  );
  const row = rows[0];
  return {
    id: Number(row.id),
    role: row.role,
    content: row.content || '',
    payload: row.payload ?? null,
    createdAt: toIsoTimestamp(row.created_at),
  };
}

// ---------------------------------------------------------------
// 发票
// ---------------------------------------------------------------
export async function listInvoices(sessionId) {
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    `SELECT ${INVOICE_COLUMNS} FROM biz.asst_invoice
      WHERE session_id = $1 ORDER BY seq_no ASC, id ASC`,
    [sessionId],
  );
  return rows.map(mapInvoice);
}

export async function getInvoice(sessionId, invoiceId) {
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    `SELECT ${INVOICE_COLUMNS} FROM biz.asst_invoice WHERE session_id = $1 AND id = $2`,
    [sessionId, invoiceId],
  );
  if (rows.length === 0) { throw httpError(404, 'not_found', '发票不存在'); }
  return mapInvoice(rows[0]);
}

export async function getInvoiceBinary(sessionId, invoiceId) {
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    'SELECT file_name, mime_type, content FROM biz.asst_invoice WHERE session_id = $1 AND id = $2',
    [sessionId, invoiceId],
  );
  if (rows.length === 0) { throw httpError(404, 'not_found', '发票不存在'); }
  return { fileName: rows[0].file_name, mimeType: rows[0].mime_type, content: rows[0].content };
}

export async function findInvoiceByNo(sessionId, invoiceNo) {
  if (!invoiceNo) { return null; }
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    'SELECT id, seq_no FROM biz.asst_invoice WHERE session_id = $1 AND invoice_no = $2',
    [sessionId, invoiceNo],
  );
  return rows.length ? { id: Number(rows[0].id), seqNo: Number(rows[0].seq_no) } : null;
}

export async function findInvoiceBySha(sessionId, sha256) {
  if (!sha256) { return null; }
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    'SELECT id, seq_no FROM biz.asst_invoice WHERE session_id = $1 AND sha256 = $2',
    [sessionId, sha256],
  );
  return rows.length ? { id: Number(rows[0].id), seqNo: Number(rows[0].seq_no) } : null;
}

export async function insertInvoice(sessionId, invoice) {
  const pool = getPlatformDbPool();
  const { rows: seqRows } = await pool.query(
    'SELECT COALESCE(MAX(seq_no), 0) + 1 AS next FROM biz.asst_invoice WHERE session_id = $1',
    [sessionId],
  );
  const seqNo = Number(seqRows[0].next);
  const { rows } = await pool.query(
    `INSERT INTO biz.asst_invoice (
       session_id, seq_no, file_name, mime_type, byte_size, page_count, sha256, content,
       invoice_no, invoice_date, amount, tax_amount, seller, buyer, item_name, raw_text,
       category, sub_category, travel_id, confidence, status, issues, note,
       doc_kind, nights, stay_from, stay_to, route_from, route_to, trip_legs
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8,
       $9, $10, $11, $12, $13, $14, $15, $16,
       $17, $18, $19, $20, $21, $22, $23,
       $24, $25, $26, $27, $28, $29, $30
     )
     RETURNING ${INVOICE_COLUMNS}`,
    [
      sessionId, seqNo, invoice.fileName, invoice.mimeType, invoice.byteSize, invoice.pageCount,
      invoice.sha256, invoice.content,
      invoice.invoiceNo || '', invoice.invoiceDate || null, invoice.amount, invoice.taxAmount,
      invoice.seller || '', invoice.buyer || '', invoice.itemName || '', invoice.rawText || '',
      invoice.category || 'other', invoice.subCategory || 'other', invoice.travelId || null,
      invoice.confidence ?? 0, invoice.status || 'needs_review',
      JSON.stringify(invoice.issues || []), invoice.note || '',
      invoice.docKind || 'invoice', invoice.nights ?? null,
      invoice.stayFrom || null, invoice.stayTo || null,
      invoice.routeFrom || '', invoice.routeTo || '',
      JSON.stringify(normalizeLegs(invoice.tripLegs)),
    ],
  );
  return mapInvoice(rows[0]);
}

const EDITABLE_FIELDS = {
  invoiceNo: 'invoice_no',
  invoiceDate: 'invoice_date',
  amount: 'amount',
  taxAmount: 'tax_amount',
  seller: 'seller',
  itemName: 'item_name',
  category: 'category',
  subCategory: 'sub_category',
  travelId: 'travel_id',
  status: 'status',
  note: 'note',
  issues: 'issues',
  confidence: 'confidence',
  nights: 'nights',
  routeFrom: 'route_from',
  routeTo: 'route_to',
  tripLegs: 'trip_legs',
};

export async function updateInvoice(sessionId, invoiceId, patch) {
  const assignments = [];
  const values = [sessionId, invoiceId];
  for (const [key, column] of Object.entries(EDITABLE_FIELDS)) {
    if (!(key in patch)) { continue; }
    if (key === 'issues') {
      values.push(JSON.stringify(patch[key] || []));
    } else if (key === 'tripLegs') {
      values.push(JSON.stringify(normalizeLegs(patch[key])));
    } else {
      values.push(patch[key]);
    }
    assignments.push(`${column} = $${values.length}`);
  }
  if (assignments.length === 0) { return getInvoice(sessionId, invoiceId); }

  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    `UPDATE biz.asst_invoice SET ${assignments.join(', ')}
      WHERE session_id = $1 AND id = $2
      RETURNING ${INVOICE_COLUMNS}`,
    values,
  );
  if (rows.length === 0) { throw httpError(404, 'not_found', '发票不存在'); }
  await touchSession(sessionId);
  return mapInvoice(rows[0]);
}

export async function deleteInvoice(sessionId, invoiceId) {
  const pool = getPlatformDbPool();
  const { rowCount } = await pool.query(
    'DELETE FROM biz.asst_invoice WHERE session_id = $1 AND id = $2',
    [sessionId, invoiceId],
  );
  if (rowCount === 0) { throw httpError(404, 'not_found', '发票不存在'); }
  await renumberInvoices(sessionId);
  await touchSession(sessionId);
}

/**
 * 批量改展示名（附件重命名步骤）。
 * 只动 file_name，不动 content / seq_no / parent_id：
 * 后续配对、汇总、生成 PDF 全部按这些字段走，改名不影响报销整理。
 */
export async function renameInvoices(sessionId, updates) {
  const items = (updates || []).filter((item) => item && item.id && item.fileName);
  if (items.length === 0) { return 0; }
  await withPlatformDbTransaction(async (client) => {
    for (const item of items) {
      await client.query(
        'UPDATE biz.asst_invoice SET file_name = $3 WHERE session_id = $1 AND id = $2',
        [sessionId, Number(item.id), String(item.fileName)],
      );
    }
  });
  await touchSession(sessionId);
  return items.length;
}

/**
 * 交通票（打车 / 高铁 / 机票）的票面原文：批量开票时开票日全都一样，
 * 只有原文里的乘车（上车）日能还原业务日，重命名要按业务日命名。
 */
export async function listTransportRawTexts(sessionId) {
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    `SELECT id, raw_text FROM biz.asst_invoice
      WHERE session_id = $1 AND (category = 'transport' OR doc_kind = 'itinerary')`,
    [sessionId],
  );
  return new Map(rows.map((row) => [Number(row.id), row.raw_text || '']));
}

/** 打包下载用：一次取齐全部原件，避免逐张往返数据库 */
export async function listInvoiceBinaries(sessionId) {
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    `SELECT id, seq_no, file_name, content FROM biz.asst_invoice
      WHERE session_id = $1 ORDER BY seq_no ASC, id ASC`,
    [sessionId],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    seqNo: Number(row.seq_no),
    fileName: row.file_name || '',
    content: row.content,
  }));
}

/** 删除后把序号重排成 1..n，避免对话里「第 3 张」指向空洞 */
export async function renumberInvoices(sessionId) {
  const pool = getPlatformDbPool();
  await pool.query(
    `WITH ordered AS (
       SELECT id,
              ROW_NUMBER() OVER (
                ORDER BY (CASE WHEN doc_kind = 'invoice' THEN 0 ELSE 1 END), seq_no ASC, id ASC
              ) AS rn
         FROM biz.asst_invoice WHERE session_id = $1
     )
     UPDATE biz.asst_invoice i SET seq_no = o.rn
       FROM ordered o WHERE i.id = o.id AND i.seq_no <> o.rn`,
    [sessionId],
  );
}

// ---------------------------------------------------------------
// 出差单：用于「行程归属」
// ---------------------------------------------------------------
export async function listUserTravels(userId) {
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    `SELECT id, destination_city,
            to_char(depart_at, 'YYYY-MM-DD HH24:MI') AS depart_text,
            to_char(return_at, 'YYYY-MM-DD HH24:MI') AS return_text,
            status, purpose
       FROM biz.exp_travel
      WHERE owner_id = $1 AND status <> 'closed'
      ORDER BY depart_at DESC
      LIMIT 60`,
    [userId],
  );
  return rows.map(mapTravel);
}

function daysBetween(from, to) {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) { return Infinity; }
  return Math.abs(a - b) / 86400000;
}

/**
 * 按开票日期匹配出差单。
 * 优先「日期落在出差区间内」；不在区间内时容忍前后 1 天（跨零点开票），
 * 仍无匹配则返回 null，由上层记为「未匹配到出差单」，不算错误。
 */
export function matchTravel(travels, invoiceDate) {
  if (!invoiceDate || !Array.isArray(travels) || travels.length === 0) { return null; }

  const inRange = travels.filter(
    (travel) => travel.departDate && invoiceDate >= travel.departDate && invoiceDate <= travel.returnDate,
  );
  if (inRange.length > 0) {
    return inRange.sort((a, b) => daysBetween(a.departDate, invoiceDate) - daysBetween(b.departDate, invoiceDate))[0];
  }

  const near = travels
    .map((travel) => ({
      travel,
      distance: Math.min(daysBetween(travel.departDate, invoiceDate), daysBetween(travel.returnDate, invoiceDate)),
    }))
    .filter((item) => item.distance <= 1)
    .sort((a, b) => a.distance - b.distance);

  return near.length > 0 ? near[0].travel : null;
}

// ---------------------------------------------------------------
// 附件配对（水单 / 行程单）
//   水单（酒店结账单）挂住宿发票，行程单（打车/用车明细）挂交通发票。
//   两者都没有发票号，靠「文件名同源 + 金额 + 机构名 + 日期」打分配对。
// ---------------------------------------------------------------

/** 附件类单据：不参与合计，挂在 parent_id 指向的发票后面 */
export function isAttachmentKind(docKind) {
  return docKind === 'folio' || docKind === 'itinerary';
}

/**
 * 文件名主干：去掉扩展名与「发票/水单/行程单」这类结尾词。
 * 「260105-260106_北京_住宿_200.00元_发票.pdf」与同名 _水单.docx 会归一成同一串，
 * 这是同一批单据最可靠的对应关系。
 */
export function documentStem(fileName) {
  return String(fileName || '')
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .replace(/(电子发票|增值税专用发票|增值税普通发票|发票|水单|结账单|结帐单|行程单|行程明细|消费明细|账单明细|住宿清单)/g, '')
    .replace(/[\s_\-—·.,，。()（）[\]【】]+/g, '')
    .toLowerCase();
}

/** 归一化机构名：去掉括号注解、公司后缀与「酒店」这类通用词，只留可辨识的主体 */
export function normalizePartyName(name) {
  return String(name || '')
    .replace(/[（(][^)）]*[)）]/g, '')
    .replace(/(股份有限公司|有限责任公司|有限公司|分公司|管理公司|酒店管理|酒店|宾馆|旅馆|公寓|民宿)/g, '')
    .replace(/[·•\s\-—_.,，。]/g, '')
    .trim();
}

/**
 * 单张附件与一张候选发票的匹配得分。
 * 文件名同源权重最高（同一次上传时人工命名，几乎不会撞）；
 * 其次是金额完全一致、机构名互相包含；日期只作辅助，因为发票常在消费后几天才开。
 */
export function attachmentScore(attachment, invoice) {
  let score = 0;

  const attachStem = documentStem(attachment.fileName);
  const invoiceStem = documentStem(invoice.fileName);
  if (attachStem && invoiceStem) {
    if (attachStem === invoiceStem) { score += 8; }
    else if (attachStem.length >= 6 && (attachStem.includes(invoiceStem) || invoiceStem.includes(attachStem))) {
      score += 4;
    }
  }

  const partyA = normalizePartyName(attachment.seller);
  const partyB = normalizePartyName(invoice.seller);
  if (partyA && partyB) {
    if (partyA === partyB) { score += 5; }
    else if (partyA.includes(partyB) || partyB.includes(partyA)) { score += 4; }
  }

  const attachAmount = Number(attachment.amount || 0);
  const invoiceAmount = Number(invoice.amount || 0);
  if (attachAmount > 0 && invoiceAmount > 0) {
    const diff = Math.abs(attachAmount - invoiceAmount);
    if (diff < 0.02) { score += 5; }
    else if (diff / invoiceAmount < 0.03) { score += 3; }
  }

  // 水单离店日、行程单消费日与发票开票日通常相差 0～3 天
  const referenceDate = attachment.stayTo || attachment.invoiceDate;
  if (referenceDate && invoice.invoiceDate) {
    const gap = daysBetween(referenceDate, invoice.invoiceDate);
    if (gap <= 3) { score += 3; }
    else if (gap <= 10) { score += 1; }
  }

  return score;
}

/** 附件应当挂到哪一类发票上 */
const ATTACHMENT_PARENT_CATEGORY = { folio: 'hotel', itinerary: 'transport' };

/**
 * 为每张附件挑宿主发票。
 * 只接受「得分达标且唯一最优」的配对——两个候选取分相同说明无法区分，
 * 宁可留给人工确认，也不猜。
 */
export function matchAttachments(invoices) {
  const attachments = invoices.filter((invoice) => isAttachmentKind(invoice.docKind));
  const bills = invoices.filter((invoice) => !isAttachmentKind(invoice.docKind));
  if (attachments.length === 0 || bills.length === 0) { return []; }

  const pairs = [];
  for (const attachment of attachments) {
    const wantCategory = ATTACHMENT_PARENT_CATEGORY[attachment.docKind];
    const candidates = bills.filter((bill) => !wantCategory || bill.category === wantCategory);
    if (candidates.length === 0) { continue; }

    const ranked = candidates
      .map((bill) => ({ bill, score: attachmentScore(attachment, bill) }))
      .sort((a, b) => b.score - a.score);

    const best = ranked[0];
    const second = ranked[1];
    if (!best || best.score < 4) { continue; }
    if (second && second.score === best.score) { continue; }
    pairs.push({ docId: attachment.id, parentId: best.bill.id, score: best.score });
  }
  return pairs;
}

/** 重新计算全部附件归属，并同步状态与待确认提示 */
export async function rebindAttachments(sessionId) {
  const invoices = await listInvoices(sessionId);
  if (!invoices.some((invoice) => isAttachmentKind(invoice.docKind))) { return invoices; }

  const pairs = matchAttachments(invoices);
  const parentByDoc = new Map(pairs.map((pair) => [pair.docId, pair.parentId]));

  const pool = getPlatformDbPool();
  for (const attachment of invoices.filter((invoice) => isAttachmentKind(invoice.docKind))) {
    const parentId = parentByDoc.get(attachment.id) || null;
    const issues = attachment.issues.filter(
      (issue) => issue.code !== 'unpaired_folio' && issue.code !== 'folio_paired' && issue.code !== 'unpaired_attachment',
    );
    if (!parentId) {
      issues.push({
        code: 'unpaired_attachment',
        field: 'parentId',
        label: attachment.docKind === 'folio'
          ? '未匹配到对应的住宿发票，请确认它属于哪一张'
          : '未匹配到对应的打车发票，请确认它属于哪一张',
      });
    }
    await pool.query(
      `UPDATE biz.asst_invoice
          SET parent_id = $3,
              status = $4,
              issues = $5::jsonb
        WHERE session_id = $1 AND id = $2`,
      [sessionId, attachment.id, parentId, parentId ? 'confirmed' : 'needs_review', JSON.stringify(issues)],
    );
  }

  return listInvoices(sessionId);
}

// ---------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------
export function summarize(allInvoices, travels = []) {
  // 水单/行程单是发票的附件，不单独构成一笔费用：张数与金额都只统计发票
  const invoices = allInvoices.filter((invoice) => !isAttachmentKind(invoice.docKind));
  const attachments = allInvoices.filter((invoice) => isAttachmentKind(invoice.docKind));
  const travelMap = new Map(travels.map((travel) => [travel.id, travel]));
  const total = invoices.reduce((sum, invoice) => sum + Number(invoice.amount || 0), 0);

  // 类别小结与列表同口径：交通 / 打车 / 住宿 / 餐饮。打车虽是交通的子类，
  // 但报销单里单列一节，这里也拆开，避免「交通 12 张」和表里「交通 4 + 打车 8」对不上
  const groups = [
    {
      key: 'transport',
      label: CATEGORY_LABELS.transport,
      match: (invoice) => invoice.category === 'transport' && invoice.subCategory !== 'taxi',
    },
    {
      key: 'taxi',
      label: '打车',
      match: (invoice) => invoice.category === 'transport' && invoice.subCategory === 'taxi',
    },
    { key: 'hotel', label: CATEGORY_LABELS.hotel, match: (invoice) => invoice.category === 'hotel' },
    { key: 'meal', label: CATEGORY_LABELS.meal, match: (invoice) => invoice.category === 'meal' },
    { key: 'other', label: CATEGORY_LABELS.other, match: (invoice) => invoice.category === 'other' },
  ];

  const byCategory = groups.map((group) => {
    const list = invoices.filter(group.match);
    return {
      category: group.key,
      label: group.label,
      count: list.length,
      amount: list.reduce((sum, invoice) => sum + Number(invoice.amount || 0), 0).toFixed(2),
    };
  }).filter((group) => group.count > 0);

  const byTravelKey = new Map();
  for (const invoice of invoices) {
    const key = invoice.travelId ? `t${invoice.travelId}` : 'none';
    const travel = invoice.travelId ? travelMap.get(invoice.travelId) : null;
    if (!byTravelKey.has(key)) {
      byTravelKey.set(key, {
        travelId: invoice.travelId,
        label: travel ? travel.label : '未匹配出差单',
        count: 0,
        amount: 0,
      });
    }
    const bucket = byTravelKey.get(key);
    bucket.count += 1;
    bucket.amount += Number(invoice.amount || 0);
  }

  const byTravel = [...byTravelKey.values()].map((group) => ({
    ...group,
    amount: group.amount.toFixed(2),
  }));

  const unpairedAttachment = attachments.filter((invoice) => !invoice.parentId).length;

  return {
    count: invoices.length,
    totalAmount: total.toFixed(2),
    documentCount: allInvoices.length,
    folioCount: attachments.length,
    /** 未配上宿主发票的附件张数 */
    attachmentCount: attachments.length,
    unpairedFolio: unpairedAttachment,
    unpairedAttachment,
    needsReview: invoices.filter((invoice) => invoice.status === 'needs_review').length + unpairedAttachment,
    missingAmount: invoices.filter((invoice) => invoice.amount === null).length,
    expired: invoices.filter((invoice) => invoice.isExpired).length,
    byCategory,
    byTravel,
  };
}

// ---------------------------------------------------------------
// 导出文档
// ---------------------------------------------------------------
export async function saveDocument(sessionId, document) {
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    `INSERT INTO biz.asst_document
       (session_id, file_name, byte_size, page_count, invoice_count, total_amount, content)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, file_name, byte_size, page_count, invoice_count, total_amount, created_at`,
    [
      sessionId, document.fileName, document.byteSize, document.pageCount,
      document.invoiceCount, document.totalAmount, document.content,
    ],
  );
  await pool.query("UPDATE biz.asst_session SET status = 'exported', updated_at = NOW() WHERE id = $1", [sessionId]);
  const row = rows[0];
  return {
    id: Number(row.id),
    fileName: row.file_name,
    byteSize: Number(row.byte_size),
    pageCount: Number(row.page_count),
    invoiceCount: Number(row.invoice_count),
    totalAmount: toMoney(row.total_amount),
    createdAt: toIsoTimestamp(row.created_at),
  };
}

export async function getDocument(userId, documentId, isAdmin = false) {
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    `SELECT d.id, d.file_name, d.content
       FROM biz.asst_document d
       JOIN biz.asst_session s ON s.id = d.session_id
      WHERE d.id = $1 AND ($2::boolean OR s.owner_id = $3)`,
    [documentId, isAdmin, userId],
  );
  if (rows.length === 0) { throw httpError(404, 'not_found', '文件不存在'); }
  return { fileName: rows[0].file_name, content: rows[0].content };
}

export async function listDocuments(sessionId) {
  const pool = getPlatformDbPool();
  const { rows } = await pool.query(
    `SELECT id, file_name, byte_size, page_count, invoice_count,
            total_amount, created_at
       FROM biz.asst_document WHERE session_id = $1 ORDER BY id DESC LIMIT 20`,
    [sessionId],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    fileName: row.file_name,
    byteSize: Number(row.byte_size),
    pageCount: Number(row.page_count),
    invoiceCount: Number(row.invoice_count),
    totalAmount: toMoney(row.total_amount),
    createdAt: toIsoTimestamp(row.created_at),
  }));
}

export { withPlatformDbTransaction };
