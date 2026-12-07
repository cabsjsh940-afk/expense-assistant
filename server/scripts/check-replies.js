/**
 * 报销助手 · 对话文案冒烟检查
 *
 * 这些文案函数只拼字符串，单元测试容易被忽略，但一个变量名写错
 * 就会让上传接口在「文件已经入库之后」抛 500：前端只看到「服务暂时不可用」，
 * 既不知道哪些文件失败，还会把剩余批次整批放弃（2026-12-02 的真实故障）。
 *
 * 所以每个导出的文案函数都用一份典型入参跑一遍，确保都能返回非空字符串。
 * 用法：node server/scripts/check-replies.js
 */
import * as chat from '../services/assistantChat.js';

const summary = {
  count: 4,
  totalAmount: '1000.00',
  documentCount: 6,
  folioCount: 1,
  attachmentCount: 1,
  unpairedFolio: 0,
  unpairedAttachment: 0,
  needsReview: 1,
  missingAmount: 0,
  expired: 0,
  byCategory: [
    { category: 'transport', label: '交通', count: 2, amount: '400.00' },
    { category: 'hotel', label: '住宿', count: 2, amount: '600.00' },
  ],
  byTravel: [],
};

const invoice = {
  id: 1,
  seqNo: 1,
  fileName: '发票1.pdf',
  status: 'parsed',
  issues: [],
  amount: '100.00',
  invoiceDate: '2026-01-05',
  seller: '示例铁路',
  category: 'transport',
  docKind: 'invoice',
};

/** 覆盖上传结果的全部分支：正常票、待确认票、水单、行程单、重复、失败 */
const results = [
  {
    invoiceId: 1, seqNo: 1, fileName: '发票1.pdf', status: 'parsed', issues: [], docKind: 'invoice', amount: '100.00', categoryLabel: '交通',
  },
  {
    invoiceId: 2, seqNo: 2, fileName: '住宿发票.pdf', status: 'needs_review', issues: [{ label: '发票号未识别' }], docKind: 'invoice', amount: '200.00', categoryLabel: '住宿',
  },
  {
    invoiceId: 3, seqNo: 3, fileName: '水单.pdf', status: 'confirmed', issues: [], docKind: 'folio', attachedToSeq: 2, nights: 2,
  },
  {
    invoiceId: 4, seqNo: 4, fileName: '行程单.pdf', status: 'confirmed', issues: [], docKind: 'itinerary', attachedToSeq: 1,
  },
  { fileName: '重复.pdf', duplicate: { seqNo: 1 } },
  { fileName: '坏文件.pdf', failed: '文件已加密' },
];

const cases = [
  ['buildUploadReply', () => chat.buildUploadReply(results, summary)],
  ['buildUpdateReply', () => chat.buildUpdateReply([invoice], { categoryLabel: '住宿', amount: '120.00' })],
  ['buildDeleteReply', () => chat.buildDeleteReply([invoice], [])],
  ['buildConfirmReply', () => chat.buildConfirmReply([invoice], [])],
  ['buildConfirmReply(remain)', () => chat.buildConfirmReply([invoice], [invoice])],
  ['buildSummaryReply', () => chat.buildSummaryReply(summary, [invoice], 'summary')],
  ['buildSummaryReply(review)', () => chat.buildSummaryReply(summary, [{ ...invoice, status: 'needs_review' }], 'review')],
  ['buildFocusReply', () => chat.buildFocusReply([invoice])],
  ['buildEmptyExportReply', () => chat.buildEmptyExportReply()],
  ['greetingText', () => chat.greetingText([])],
  ['greetingText(travels)', () => chat.greetingText([{ label: '北京→上海 01-05' }])],
  ['helpText', () => chat.helpText()],
  ['buildArchiveReply', () => chat.buildArchiveReply({ title: '测试单' })],
  ['buildRestoreReply', () => chat.buildRestoreReply({ title: '测试单' })],
  ['buildExportReply', () => chat.buildExportReply(
    {
      fileName: 'x.pdf', pageCount: 12, invoiceCount: 4, totalAmount: '1000.00',
    },
    summary,
    {
      summaryPageCount: 1,
      attachmentsMerged: 1,
      unmerged: ['a.docx'],
      converted: ['b.docx'],
      types: [{ key: 'transport', label: '交通', count: 2, amount: '400.00' }],
      index: {
        total: 4, invoiceCount: 4, matched: 4, missing: [], extra: [],
      },
    },
  )],
  ['buildExportReply(no index)', () => chat.buildExportReply(
    {
      fileName: 'x.pdf', pageCount: 5, invoiceCount: 2, totalAmount: '100.00',
    },
    { count: 2, folioCount: 0 },
    {},
  )],
];

let failed = 0;
for (const [name, run] of cases) {
  try {
    const text = run();
    if (typeof text !== 'string' || text.trim() === '') { throw new Error('返回空文案'); }
    console.log(`OK   ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}: ${error.message}`);
  }
}

if (failed > 0) {
  console.error(`\n${failed} 个文案函数出错`);
  process.exit(1);
}
console.log(`\n${cases.length} 个文案函数全部通过`);
