export const defaultCategoryDefinitions = [
  ...['食', '衣', '住', '行', '育', '樂', '醫', '用', '送'].map(name => ({ name, investment: false, systemRole: null })),
  ...['美金', '日幣', '0050'].map(name => ({ name, investment: true, systemRole: null })),
  { name: '存', investment: false, systemRole: 'saving' },
  { name: '轉', investment: false, systemRole: 'transfer' },
];
export const categories = defaultCategoryDefinitions.map(item => item.name);
export const expenseCategories = defaultCategoryDefinitions.filter(item => !item.investment && !item.systemRole).map(item => item.name);
export const investmentCategories = defaultCategoryDefinitions.filter(item => item.investment).map(item => item.name);
export const defaultAccounts = ['零用金', '郵局存款', '永豐存款', '台新存款', 'Line Bank', '口袋帳戶', '永豐金證券', '小姐姐VISA'];
export const num = value => Number.isFinite(Number(value)) ? Number(value) : 0;

const normalized = value => String(value ?? '').trim().toLocaleLowerCase('en-US');
const sameText = (left, right) => normalized(left) === normalized(right);
// A transfer names another account, e.g. 轉郵局存款. Anything else that merely
// starts with 轉 (轉蛋, 轉接頭) is an ordinary entry.
export const isTransferTo = (record, account) => sameText(record.reason, `轉${account}`);

// A transfer leaves one account and enters another, so both columns carry the
// amount; with only one filled the grand total would drift.
export function completeTransfer(values, accounts) {
  const expense = num(values.expense);
  const income = num(values.income);
  if ((expense && income) || !accounts.some(account => !sameText(account, values.account) && isTransferTo(values, account))) return values;
  return { ...values, expense: expense || income, income: income || expense };
}

const dateParts = value => {
  const [year, month, day] = String(value).slice(0, 10).split('-').map(Number);
  return { year, month, day };
};
const localToday = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

function periodStats(rows, targetDate, scope, categoryDefinitions) {
  const target = dateParts(targetDate);
  const expenseNames = categoryDefinitions.filter(item => !item.investment && !item.systemRole).map(item => item.name);
  const investmentNames = categoryDefinitions.filter(item => item.investment).map(item => item.name);
  const definitionsByName = new Map(categoryDefinitions.map(item => [item.name, item]));
  const values = Object.fromEntries(expenseNames.map(category => [category, 0]));
  const investments = Object.fromEntries(investmentNames.map(category => [category, 0]));
  let save = 0;
  let transferTotal = 0;
  let expenseTotal = 0;
  for (const row of rows) {
    const date = dateParts(row.date);
    const included = scope === 'day'
      ? date.year === target.year && date.month === target.month && date.day === target.day
      : scope === 'month'
        ? date.year === target.year && date.month === target.month
        : date.year === target.year;
    if (!included) continue;
    const delta = num(row.income) - num(row.expense);
    if (Object.hasOwn(values, row.category)) {
      values[row.category] += delta;
      expenseTotal += num(row.expense);
    }
    if (Object.hasOwn(investments, row.category)) investments[row.category] += delta;
    const definition = definitionsByName.get(row.category);
    if (definition?.systemRole === 'saving') save += delta;
    if (definition?.systemRole === 'transfer') transferTotal += delta;
  }
  const total = Object.values(values).reduce((sum, value) => sum + value, 0);
  return { values, total, save, diff: total + save, investments, transferTotal, expenseTotal };
}

const isoDate = (year, month, day) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

// Day: every day of the target month. Month and year: up to twelve periods that
// stay put while the target is recent, and otherwise end with the target.
function trendDates(rows, targetDate, scope, today) {
  const target = dateParts(targetDate);
  if (scope === 'day') return Array.from({ length: new Date(target.year, target.month, 0).getDate() }, (_, index) => isoDate(target.year, target.month, index + 1));
  const periodOf = date => scope === 'year' ? date.year : date.year * 12 + date.month - 1;
  const at = periodOf(target);
  const now = periodOf(dateParts(today));
  const end = at <= now && at > now - 12 ? now : at;
  const periods = Array.from({ length: 12 }, (_, index) => end - 11 + index);
  if (scope === 'month') return periods.map(period => isoDate(Math.floor(period / 12), period % 12 + 1, 1));
  const firstYear = rows.reduce((first, row) => Math.min(first, dateParts(row.date).year), at);
  return periods.filter(year => year >= firstYear).map(year => isoDate(year, 1, 1));
}

export function trend(rows, targetDate, scope, categoryDefinitions, today = localToday()) {
  return trendDates(rows, targetDate, scope, today).map(date => {
    const stats = periodStats(rows, date, scope, categoryDefinitions);
    return { date, expense: stats.total ? -stats.total : 0, income: stats.save };
  });
}

export function calculate(transactions, accounts = defaultAccounts, targetDate = localToday(), categoryDefinitions = defaultCategoryDefinitions) {
  const rows = transactions
    .filter(transaction => !transaction.deleted)
    .toSorted((left, right) => (left.sequence ?? 0) - (right.sequence ?? 0));
  const balances = Object.fromEntries(accounts.map(account => [account, 0]));
  const categoryTotals = Object.fromEntries(categoryDefinitions.map(category => [category.name, 0]));
  const rowDetails = {};
  const accountKeys = new Map(accounts.map(account => [normalized(account), { account }]));
  const transferTargets = new Map(accounts.map(account => [normalized(`轉${account}`), account]));
  let total = 0;

  for (const transaction of rows) {
    const expense = num(transaction.expense);
    const income = num(transaction.income);
    const delta = income - expense;
    const source = accountKeys.get(normalized(transaction.account));
    total += delta;
    if (Object.hasOwn(categoryTotals, transaction.category)) categoryTotals[transaction.category] += delta;

    const named = transferTargets.get(normalized(transaction.reason));
    const target = named === source?.account ? undefined : named;
    if (source) balances[source.account] += target ? -(expense || income) : delta;
    if (target) balances[target] += income;
    rowDetails[transaction.id] = {
      accountBalance: source ? balances[source.account] : delta,
      runningTotal: total,
      delta,
    };
  }

  return {
    rows,
    balances,
    categoryTotals,
    rowDetails,
    total,
    day: periodStats(rows, targetDate, 'day', categoryDefinitions),
    month: periodStats(rows, targetDate, 'month', categoryDefinitions),
    year: periodStats(rows, targetDate, 'year', categoryDefinitions)
  };
}

// Account balances plus what is still held in investments, which the ledger
// books as spending.
const assetParts = (ledger, accounts, categoryDefinitions) => Object.fromEntries([
  ...accounts.map(account => [`account:${account}`, ledger.balances[account]]),
  ...categoryDefinitions.filter(item => item.investment).map(item => [`category:${item.name}`, 0 - ledger.categoryTotals[item.name]]),
]);

// Total assets at each month end, from the first entry on. The last point keeps
// every row so it equals the headline figure.
export function assetTrend(rows, accounts, categoryDefinitions, today = localToday()) {
  const first = rows.reduce((earliest, row) => row.date < earliest ? row.date : earliest, today).slice(0, 7);
  const months = trendDates(rows, today, 'month', today).filter(date => date.slice(0, 7) >= first);
  return months.map((date, index) => {
    const next = months[index + 1];
    const ledger = calculate(next ? rows.filter(row => row.date < next) : rows, accounts, date, categoryDefinitions);
    const parts = assetParts(ledger, accounts, categoryDefinitions);
    return { date, parts, value: Object.values(parts).reduce((sum, part) => sum + part, 0) };
  });
}
