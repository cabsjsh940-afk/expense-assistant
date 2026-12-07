/**
 * 报销助手 · 附件重命名自检
 *
 * 命名规则来自已安装的 invoice-naming Skill：
 *   类别序-类别_日期_地点_类别_金额元_票据类型.扩展名
 * 这里做两件事：
 *   1) 对指定会话生成重命名方案，逐条打印「当前名 → 规范名」；
 *   2) 若能找到 Skill 的校验脚本，就用它自带的 parse 逐条复核生成结果，
 *      有任何一条不合格直接以非 0 退出（等同「调用 Skill 做校验」）。
 *
 * 用法：
 *   node server/scripts/check-names.js            # 内置样例，不连库
 *   node server/scripts/check-names.js 31         # 指定会话（需数据库环境变量）
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { planAttachmentNames } from '../services/attachmentNaming.js';
import { parseInvoice } from '../services/invoiceParse.js';

const run = promisify(execFile);
const SKILL_SCRIPT = path.join(homedir(), '.workbuddy/skills/invoice-naming/scripts/invoice_name.py');

const base = {
  sessionId: 0, fileName: '', mimeType: 'application/pdf', byteSize: 1, pageCount: 1,
  invoiceNo: '', invoiceDate: null, amount: null, taxAmount: null, seller: '', buyer: '',
  itemName: '', category: 'meal', subCategory: 'meal', travelId: null, confidence: 1,
  status: 'parsed', issues: [], note: '', isExpired: false, createdAt: null,
  docKind: 'invoice', parentId: null, nights: null, stayFrom: null, stayTo: null,
  routeFrom: '', routeTo: '', tripLegs: [],
};

/** 覆盖各类典型单据：高铁、打车、住宿、餐饮、配送、水单、行程单、缺金额 */
const SAMPLES = [
  { ...base, id: 1, seqNo: 1, fileName: 'a.pdf', category: 'transport', subCategory: 'train', amount: '100.00', invoiceDate: '2026-01-05', routeFrom: '北京南站', routeTo: '上海虹桥站' },
  { ...base, id: 2, seqNo: 2, fileName: 'b.pdf', category: 'transport', subCategory: 'taxi', amount: '20.00', invoiceDate: '2026-01-06', seller: '示例出行', routeFrom: '深圳北站', routeTo: '市民中心' },
  { ...base, id: 3, seqNo: 3, fileName: 'c.pdf', category: 'hotel', subCategory: 'hotel', amount: '200.00', invoiceDate: '2026-01-05', seller: '示例酒店', stayFrom: '2026-01-05', stayTo: '2026-01-06', nights: 1 },
  { ...base, id: 4, seqNo: 4, fileName: 'd.pdf', category: 'meal', subCategory: 'meal', amount: '30.00', invoiceDate: '2026-01-05', seller: '示例餐饮店' },
  { ...base, id: 5, seqNo: 5, fileName: 'e.pdf', category: 'meal', subCategory: 'meal', amount: '10.00', invoiceDate: '2026-01-06', seller: '示例配送', itemName: '配送服务费' },
  { ...base, id: 6, seqNo: 6, fileName: 'f.docx', docKind: 'folio', parentId: 3, category: 'hotel', subCategory: 'hotel', amount: '200.00', invoiceDate: '2026-01-05', seller: '示例酒店' },
  { ...base, id: 7, seqNo: 7, fileName: 'g.pdf', docKind: 'itinerary', parentId: 2, category: 'transport', subCategory: 'taxi', amount: '20.00', invoiceDate: '2026-01-06', seller: '示例出行', routeFrom: '深圳北站', routeTo: '市民中心' },
  { ...base, id: 8, seqNo: 8, fileName: 'h.pdf', category: 'meal', amount: null, invoiceDate: '2026-01-07', seller: '示例餐厅' },
];

async function loadSessionPlan(sessionId) {
  const { getPlatformDbPool } = await import('../services/platformDb.js');
  const store = await import('../services/assistantStore.js');
  const pool = getPlatformDbPool();
  const { rows } = await pool.query('select owner_id from biz.asst_session where id = $1', [sessionId]);
  if (rows.length === 0) { throw new Error(`会话 ${sessionId} 不存在`); }
  const [invoices, travels, rawTexts] = await Promise.all([
    store.listInvoices(sessionId),
    store.listUserTravels(rows[0].owner_id),
    store.listTransportRawTexts(sessionId),
  ]);
  const plan = planAttachmentNames(invoices, { travels, rawTexts, fallbackCity: '' });
  await pool.end();
  return plan;
}

// ---------------------------------------------------------------
// 英文/双语单据解析自检
//   境内外资酒店的 guest folio 常常整份只有英文，字段名、日期、金额写法
//   都与国内发票不同。这里用几段代表性正文卡住解析口径，
//   同时要求「落到文件名里的地点仍然是中文」。
// ---------------------------------------------------------------
const EN_FOLIO_TEXT = `Example Hotel Beijing
No.1 Example Road, Example District
Beijing, China, 100000
Tel: 86 010 0000 0000
Guest Folio
Room No. 1001
Arrival 05 JAN 2026
Departure 07 JAN 2026
Date 07 JAN 2026
Company: Example Company
DESCRIPTION REFERENCE DEBIT CREDIT
05 JAN 2026 Accommodation 300.00
06 JAN 2026 Accommodation 300.00
Total CNY 600.00
Balance CNY 0.00`;

const EN_INVOICE_TEXT = `TAX INVOICE
Invoice No: 99999999999999999999
Invoice Date: 07 JAN 2026
Seller: Example Hotel Beijing
Total Amount: CNY 1,000.00`;

const EN_TAXI_TEXT = `Taxi Trip Receipt
Trip Date: 05 JAN 2026
Pick-up: Beijing Station
Drop-off: Example Hotel Beijing
Total USD 25.00`;

const ZH_FOLIO_TEXT = `示例酒店管理有限公司
水单
入住日期 2026-01-05
离店日期 2026-01-06
合计 ¥200.00`;

const PARSE_CASES = [
  {
    title: '纯英文水单（正文判类型）',
    fileName: 'scan_0001.pdf',
    text: EN_FOLIO_TEXT,
    expect: {
      docKind: 'folio', amount: '600.00', seller: 'Example Hotel Beijing',
      stayFrom: '2026-01-05', stayTo: '2026-01-07', nights: 2, category: 'hotel',
    },
  },
  {
    title: '文件名带 folio 的英文水单',
    fileName: 'example_folio_0000001.PDF',
    text: EN_FOLIO_TEXT,
    expect: { docKind: 'folio', amount: '600.00', stayFrom: '2026-01-05', stayTo: '2026-01-07' },
  },
  {
    title: '中英对照水单',
    fileName: 'invoice_preview.pdf',
    text: `Example Hotel Beijing\nChina Arrival 到店日期 05 JAN 2026\nDeparture 离店日期 07 JAN 2026\nDate 日期 07 JAN 2026\nTotal 总额 CNY 600.00 600.00`,
    expect: { docKind: 'folio', amount: '600.00', stayFrom: '2026-01-05', stayTo: '2026-01-07' },
  },
  {
    title: '英文增值税发票仍是发票',
    fileName: 'tax_invoice.pdf',
    text: EN_INVOICE_TEXT,
    expect: { docKind: 'invoice', invoiceNo: '99999999999999999999', invoiceDate: '2026-01-07', amount: '1000.00' },
  },
  {
    title: '英文打车行程单',
    fileName: 'taxi_trip_receipt.pdf',
    text: EN_TAXI_TEXT,
    expect: { docKind: 'itinerary', amount: '25.00', subCategory: 'taxi' },
  },
  {
    title: '中文水单不受影响',
    fileName: '水单.pdf',
    text: ZH_FOLIO_TEXT,
    expect: { docKind: 'folio', amount: '200.00', stayFrom: '2026-01-05', stayTo: '2026-01-06', nights: 1 },
  },
];

/** 解析结果断言 + 英文水单必须能生成纯中文文件名 */
function checkParsing() {
  const failures = [];
  let passed = 0;

  for (const item of PARSE_CASES) {
    const parsed = parseInvoice({
      text: item.text,
      fileName: item.fileName,
      lines: item.text.split('\n').map((line) => line.trim()).filter(Boolean),
    });
    const wrong = Object.entries(item.expect).filter(([key, want]) => {
      const got = parsed[key];
      if (typeof want === 'number') { return Number(got) !== want; }
      return String(got || '') !== String(want);
    });
    if (wrong.length > 0) {
      failures.push(`${item.title}：${wrong.map(([key, want]) => `${key} 期望 ${want}，实际 ${parsed[key] ?? '（空）'}`).join('；')}`);
    } else {
      passed += 1;
    }
  }

  // 英文水单 → 文件名必须全中文（地点不能落成 Beijing）
  const folio = parseInvoice({ text: EN_FOLIO_TEXT, fileName: 'example_folio_0000001.PDF', lines: [] });
  const plan = planAttachmentNames([{
    ...base,
    id: 101,
    seqNo: 1,
    fileName: 'example_folio_0000001.PDF',
    docKind: folio.docKind,
    category: folio.category,
    subCategory: folio.subCategory,
    amount: folio.amount,
    invoiceDate: folio.invoiceDate,
    seller: folio.seller,
    stayFrom: folio.stayFrom,
    stayTo: folio.stayTo,
    nights: folio.nights,
  }], { travels: [], rawTexts: new Map(), fallbackCity: '' });
  const entry = plan.results[0];
  const wantName = '3-住宿_260105-260107_北京_住宿_600.00元_水单.pdf';
  if (entry.status !== 'rename' || entry.newName !== wantName) {
    failures.push(`英文水单命名：期望 ${wantName}，实际 ${entry.status} ${entry.newName || '—'}（${entry.reason}）`);
  } else if (/[A-Za-z]/.test(entry.newName.replace(/\.(pdf|docx?|PDF|DOCX?)$/, ''))) {
    failures.push(`英文水单命名仍含英文：${entry.newName}`);
  } else {
    passed += 1;
  }

  return { passed, total: PARSE_CASES.length + 1, failures };
}

/** 用 Skill 自带的 parse 复核：退出码 0 且 ok=true 才算合规 */
async function verifyWithSkill(name) {
  if (!existsSync(SKILL_SCRIPT)) { return null; }
  try {
    const { stdout } = await run('python3', [SKILL_SCRIPT, 'parse', name, '--json']);
    const [parsed] = JSON.parse(stdout);
    return Boolean(parsed && parsed.ok);
  } catch {
    return false;
  }
}

async function main() {
  // 先跑解析口径（含英文单据），再做命名方案
  const parsing = checkParsing();
  for (const failure of parsing.failures) { console.error('✗', failure); }
  console.log(`解析自检：${parsing.passed}/${parsing.total} 通过`);
  if (parsing.failures.length > 0) { process.exitCode = 1; }
  console.log('');

  const sessionId = Number(process.argv[2] || 0);
  const plan = sessionId > 0
    ? await loadSessionPlan(sessionId)
    : planAttachmentNames(SAMPLES, { travels: [], rawTexts: new Map(), fallbackCity: '北京' });

  for (const entry of plan.results) {
    const mark = { rename: '改', unchanged: '合规', blocked: '缺信息', conflict: '重名', skipped: '保留' }[entry.status];
    console.log(`[${mark}] #${entry.seqNo} ${entry.fileName || '（无文件名）'}`);
    if (entry.newName) { console.log(`      → ${entry.newName}`); }
    if (entry.reason) { console.log(`      ${entry.reason}`); }
  }
  console.log('统计：', plan.counts);

  const names = plan.results.filter((entry) => entry.newName && entry.status !== 'skipped').map((entry) => entry.newName);
  if (!existsSync(SKILL_SCRIPT)) {
    console.log(`\n未找到命名 Skill 校验脚本（${SKILL_SCRIPT}），跳过复核。`);
    return;
  }
  const bad = [];
  for (const name of names) {
    const ok = await verifyWithSkill(name);
    if (ok === false) { bad.push(name); }
  }
  if (bad.length > 0) {
    console.error(`\n✗ ${bad.length} 个名称不符合 Skill 规范：`);
    for (const name of bad) { console.error('  ', name); }
    process.exitCode = 1;
    return;
  }
  console.log(`\n✓ ${names.length} 个名称全部通过 invoice-naming Skill 的 parse 校验`);
}

main().catch((error) => {
  console.error('✗', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
