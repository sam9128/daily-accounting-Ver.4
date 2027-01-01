import assert from 'node:assert/strict';
import { amountOf, assetTrend, calculate, categories, completeTransfer, defaultAccounts, defaultCategoryDefinitions, earlierSpending, isAccountTransfer, isFormula, trend, typedAmount } from '../src/lib/ledger.js';

// Public-safe synthetic records cover the formulas without embedding private history.
const transactions = [
  { id: 'synthetic-3', sequence: 3, date: '2026-07-20', account: '郵局存款', category: '轉', reason: '轉Line bank', expense: 0, income: 300 },
  { id: 'synthetic-1', sequence: 1, date: '2026-07-21', account: '零用金', category: '食', reason: '測試餐費', expense: 100, income: 0 },
  { id: 'synthetic-6', sequence: 6, date: '2025-12-31', account: '零用金', category: '衣', reason: '跨年測試', expense: 50, income: 0 },
  { id: 'synthetic-2', sequence: 2, date: '2026-07-21', account: '郵局存款', category: '存', reason: '測試收入', expense: 0, income: 1000 },
  { id: 'synthetic-5', sequence: 5, date: '2026-06-01', account: '零用金', category: '住', reason: '測試住居', expense: 40, income: 0 },
  { id: 'synthetic-4', sequence: 4, date: '2026-06-01', account: '零用金', category: '轉', reason: '轉台新存款', expense: 200, income: 0 },
];

const ledger = calculate(transactions, defaultAccounts, '2026-07-21');

assert.deepEqual(ledger.rows.map(row => row.sequence), [1, 2, 3, 4, 5, 6]);
assert.equal(ledger.total, 910);
assert.deepEqual(ledger.balances, {
  零用金: -390,
  郵局存款: 700,
  永豐存款: 0,
  台新存款: 0,
  'Line Bank': 300,
  口袋帳戶: 0,
  永豐金證券: 0,
  小姐姐VISA: 0,
});
assert.deepEqual(ledger.categoryTotals, Object.assign(Object.fromEntries(categories.map(category => [category, 0])), {
  食: -100,
  衣: -50,
  住: -40,
  存: 1000,
  轉: 100,
}));
assert.deepEqual(ledger.day, { values: { 食: -100, 衣: 0, 住: 0, 行: 0, 育: 0, 樂: 0, 醫: 0, 用: 0, 送: 0 }, total: -100, save: 1000, diff: 900, investments: { 美金: 0, 日幣: 0, '0050': 0 }, transferTotal: 0, expenseTotal: 100 });
assert.deepEqual(ledger.month, { ...ledger.day, transferTotal: 300 });
assert.deepEqual(ledger.year, { values: { 食: -100, 衣: 0, 住: -40, 行: 0, 育: 0, 樂: 0, 醫: 0, 用: 0, 送: 0 }, total: -140, save: 1000, diff: 860, investments: { 美金: 0, 日幣: 0, '0050': 0 }, transferTotal: 100, expenseTotal: 140 });
assert.deepEqual(ledger.rowDetails['synthetic-2'], { accountBalance: 1000, runningTotal: 900, delta: 1000 });

const investmentLedger = calculate([
  { id: 'investment-1', sequence: 1, date: '2026-07-21', account: '永豐金證券', category: '0050', reason: '投資測試', expense: 2000, income: 0 },
], defaultAccounts, '2026-07-21');
assert.deepEqual(investmentLedger.month.investments, { 美金: 0, 日幣: 0, '0050': -2000 });
assert.equal(investmentLedger.month.total, 0);
assert.equal(investmentLedger.month.diff, 0);
assert.equal(investmentLedger.month.transferTotal, 0);
assert.equal(investmentLedger.month.expenseTotal, 0);

const entry = (account, reason, expense, income) => ({ id: `${account}-${reason}`, sequence: 1, date: '2026-07-21', account, category: '樂', reason, expense, income });
for (const accounts of [['零用金', '郵局存款'], ['郵局存款', '零用金']]) {
  assert.equal(calculate([entry('郵局存款', '轉蛋', 100, 0)], accounts).balances['郵局存款'], -100, 'Only 轉<account> is a transfer.');
  assert.equal(calculate([entry('零用金', '轉蛋', 100, 0)], accounts).balances['零用金'], -100, 'Account order must not change a balance.');
  assert.deepEqual({ ...calculate([entry('郵局存款', '轉零用金', 500, 500)], accounts).balances }, { 零用金: 500, 郵局存款: -500 });
}

assert.equal(completeTransfer(entry('郵局存款', '轉零用金', 500, 0), defaultAccounts).income, 500);
assert.equal(completeTransfer(entry('郵局存款', '轉零用金', 0, 500), defaultAccounts).expense, 500);
assert.equal(completeTransfer(entry('郵局存款', '轉蛋', 500, 0), defaultAccounts).income, 0);

const trendOf = (date, scope) => trend(transactions, date, scope, defaultCategoryDefinitions, '2026-07-21');
const months = trendOf('2026-07-21', 'month');
assert.deepEqual([months.length, months[0].date, months[11].date], [12, '2025-08-01', '2026-07-01']);
assert.deepEqual([months[4].expense, months[10].expense, months[11].expense, months[11].income], [50, 40, 100, 1000]);
assert.deepEqual([trendOf('2024-02-29', 'month')[0].date, trendOf('2027-01-05', 'month').at(-1).date], ['2024-02-01', '2027-01-01'], 'The strip always reaches the target.');
const days = trendOf('2026-07-03', 'day');
assert.deepEqual([days[0].date, days.length], ['2025-12-31', 203], 'Days run from the first entry to today.');
assert.deepEqual(days.at(-1), { date: '2026-07-21', expense: 100, income: 1000 });
assert.deepEqual(trendOf('2026-07-21', 'year').map(item => [item.date, item.expense, item.income]), [['2025-01-01', 50, 0], ['2026-01-01', 140, 1000]]);
assert.equal(trend([{ ...transactions[0], date: '0202-01-01' }], '2026-07-21', 'day', defaultCategoryDefinitions, '2026-07-21').length, 7320);

// Buying stock moves money, it does not lower total assets.
const assets = assetTrend([
  { ...entry('郵局存款', '薪轉', 0, 1000), date: '2026-05-31' },
  { ...entry('郵局存款', '定期定額', 400, 0), date: '2026-06-01', category: '0050' },
  { ...entry('郵局存款', '午餐', 100, 0), date: '2026-07-02', category: '食' },
], defaultAccounts, defaultCategoryDefinitions, '2026-07-21');
assert.deepEqual(assets.map(month => [month.date, month.value, month.parts['account:郵局存款'], month.parts['category:0050']]), [
  ['2026-05-01', 1000, 1000, 0], ['2026-06-01', 1000, 600, 400], ['2026-07-01', 900, 500, 400],
]);

for (const [text, amount] of [['120', 120], ['12.5', 12.5], ['', 0], [300, 300], ['120+85*2', 290], ['100-20/4', 95], ['2*3+4*5-6/2', 23], ['120＋85×2－10÷2', 285], ['1,200 + 50', 1250], ['1000/3', 333], ['.5*3', 2], ['-5+8', 3]]) assert.equal(amountOf(text), amount, String(text));
for (const text of ['120+', '+5', '5/0', '1++2', '2*-3', '1.2.3', '(1+2)*3', 'abc', '1e3', '-', '.']) assert.ok(Number.isNaN(amountOf(text)), text);
assert.deepEqual(['120+85', '120＋85', '１２０', '1,200', '12.5', '', 300].map(isFormula), [true, true, false, false, false, false, false]);
assert.deepEqual([typedAmount(290, '120+85×2'), typedAmount(300, '120+85×2'), typedAmount(85), typedAmount(0)], ['120+85×2', 300, 85, '']);

assert.equal(isAccountTransfer({ account: '零用金', reason: '轉line bank' }, defaultAccounts), true);
assert.equal(isAccountTransfer({ account: '零用金', reason: '轉零用金' }, defaultAccounts), false);
assert.equal(isAccountTransfer({ account: '零用金', reason: '轉蛋' }, defaultAccounts), false);

const spending = [['2026-06-10', 100], ['2026-06-25', 400], ['2025-07-10', 30], ['2025-12-01', 70], ['2026-07-19', 9]].map(([date, expense]) => ({ date, expense, income: 0, category: '食' }));
const before = (date, scope) => earlierSpending(spending, date, scope, defaultCategoryDefinitions, '2026-07-20');
assert.deepEqual(before('2026-07-20', 'month'), { running: true, spent: 100 });
assert.deepEqual(before('2026-07-01', 'month'), { running: true, spent: 100 });
assert.deepEqual(before('2026-07-20', 'year'), { running: true, spent: 30 });
assert.deepEqual(before('2026-07-20', 'day'), { running: true, spent: 9 });
assert.equal(before('2026-06-15', 'month'), null);
assert.deepEqual(earlierSpending(spending, '2026-07-31', 'month', defaultCategoryDefinitions, '2026-09-01'), { running: false, spent: 500 });

console.log('Ledger formula validation passed with privacy-safe synthetic transactions.');
