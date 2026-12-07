/**
 * 报销助手 · 摘要（打车「起点-终点」）冒烟检查
 *
 * 摘要只出现在导出的 PDF 里，肉眼很难逐条核；这里把各种边界都跑一遍：
 * 单段、往返两张票、单张多段、超过 3 段、缺一端、两端都缺、行程单补位、
 * 打包件、老数据只有 route_from/route_to。
 *
 * 用法：node server/scripts/check-digests.js
 */
import { billDigest, taxiDigest } from '../services/assistantReportPdf.js';

const taxi = (extra = {}) => ({
  docKind: 'invoice',
  category: 'transport',
  subCategory: 'taxi',
  fileName: '2-打车_260105_北京_打车_100.00元_发票.pdf',
  seller: '示例出行科技有限公司',
  itemName: '*交通运输服务*客运服务费',
  routeFrom: '',
  routeTo: '',
  tripLegs: [],
  ...extra,
});

const cases = [];
const check = (name, actual, expected) => {
  const ok = actual === expected;
  cases.push({ name, ok, actual, expected });
};

check(
  '单段',
  taxiDigest(taxi({ tripLegs: [{ from: '示例机场-T2-P8停车楼三层-上车点', to: '示例花园' }] }), []),
  '示例机场-T2-P8停…-示例花园',
);

check(
  '往返（两张票各自一段）',
  [
    taxiDigest(taxi({ tripLegs: [{ from: '示例花园', to: '北京南站' }] }), []),
    taxiDigest(taxi({ tripLegs: [{ from: '北京南站', to: '示例花园' }] }), []),
  ].join(' / '),
  '示例花园-北京南站 / 北京南站-示例花园',
);

check(
  '一张票多段（2 段）',
  taxiDigest(taxi({
    tripLegs: [
      { from: '示例花园', to: '北京南站' },
      { from: '北京南站', to: '示例花园' },
    ],
  }), []),
  '示例花园-北京南站；北京南站-示例花园',
);

check(
  '一张票 4 段折叠',
  taxiDigest(taxi({
    tripLegs: [
      { from: 'A点', to: 'B点' },
      { from: 'C点', to: 'D点' },
      { from: 'E点', to: 'F点' },
      { from: 'G点', to: 'H点' },
    ],
  }), []),
  'A点-B点；C点-D点；等 4 段',
);

check(
  '缺终点',
  taxiDigest(taxi({ tripLegs: [{ from: '示例花园', to: '' }] }), []),
  '示例花园-未识别',
);

check(
  '缺起点',
  taxiDigest(taxi({ tripLegs: [{ from: '', to: '北京南站' }] }), []),
  '未识别-北京南站',
);

check(
  '两端都缺 → 退回平台名',
  taxiDigest(taxi(), []),
  '示例出行科技有限公司',
);

check(
  '发票无起终点 → 用行程单补',
  taxiDigest(taxi(), [{ docKind: 'itinerary', tripLegs: [{ from: '示例花园', to: '北京南站' }] }]),
  '示例花园-北京南站',
);

check(
  '老数据（只有 route_from/route_to）',
  taxiDigest(taxi({ routeFrom: '示例花园', routeTo: '北京南站' }), []),
  '示例花园-北京南站',
);

check(
  '打包件不拼全部行程',
  taxiDigest(taxi({ fileName: '示例用户_2026年01月_票据原件合并_1234.56元.pdf', tripLegs: [{ from: 'A点', to: 'B点' }] }), []),
  '示例出行科技有限公司',
);

check(
  '去括号补充说明',
  taxiDigest(taxi({ tripLegs: [{ from: '示例酒店(示例会展中心店)', to: '示例国际枢纽机场T3航站楼' }] }), []),
  '示例酒店-示例国际枢纽机场T3航…',
);

// 其它类别不能被这次改动带跑
check(
  '火车票仍是「站→站 + 车次」',
  billDigest({
    category: 'transport', subCategory: 'train', routeFrom: '北京南站', routeTo: '上海虹桥站',
    seller: '示例铁路', itemName: '', tripLegs: [],
  }, []),
  '北京南站→上海虹桥站 示例铁路',
);

check(
  '住宿仍是「酒店 + 晚数」',
  billDigest({
    category: 'hotel', subCategory: 'hotel', seller: '示例酒店管理有限公司',
    nights: 3, tripLegs: [],
  }, []),
  '示例酒店管理有限公司 3晚',
);

let failed = 0;
for (const item of cases) {
  if (item.ok) {
    console.log(`  ✓ ${item.name}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${item.name}\n      期望：${item.expected}\n      实际：${item.actual}`);
  }
}
console.log(`\n${cases.length - failed}/${cases.length} 通过`);
process.exitCode = failed > 0 ? 1 : 0;
