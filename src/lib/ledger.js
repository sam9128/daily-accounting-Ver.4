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

// NFKC turns the full-width signs and digits of a Chinese keyboard into plain ones.
const plainSigns = text => String(text ?? '').normalize('NFKC').replace(/[\s,]/g, '').replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
export const isFormula = text => /\d\.?[-+*/]/.test(plainSigns(text));

// What an amount field holds: a number, or a calculation such as 120+85*2. A
// calculated amount is whole, as every amount on screen is. NaN if unreadable.
export function amountOf(text) {
  const source = plainSigns(text);
  if (!source) return 0;
  if (!/^-?(\d+\.?\d*|\.\d+)([-+*/](\d+\.?\d*|\.\d+))*$/.test(source)) return NaN;
  const result = source.match(/[-+]?[^-+]+/g)
    .map(term => term.split(/(?=[*/])/).reduce((product, factor) => (factor[0] === '*' ? product * factor.slice(1) : factor[0] === '/' ? product / factor.slice(1) : Number(factor)), 0))
    .reduce((sum, term) => sum + term, 0);
  if (!Number.isFinite(result)) return NaN;
  return isFormula(source) ? Math.round(result) : result;
}

// What an amount was typed as. A version of the app that knows no formulas may
// have changed the amount since; then the formula no longer counts.
export const typedAmount = (amount, formula) => (formula && amountOf(formula) === amount ? formula : amount || '');

const normalized = value => String(value ?? '').trim().toLocaleLowerCase('en-US');
const sameText = (left, right) => normalized(left) === normalized(right);
// A transfer names another account, e.g. 轉郵局存款. Anything else that merely
// starts with 轉 (轉蛋, 轉接頭) is an ordinary entry.
export const isTransferTo = (record, account) => sameText(record.reason, `轉${account}`);

export const isAccountTransfer = (record, accounts) => accounts.some(account => !sameText(account, record.account) && isTransferTo(record, account));

// A transfer leaves one account and enters another, so both columns carry the
// amount; with only one filled the grand total would drift.
export function completeTransfer(values, accounts) {
  const expense = num(values.expense);
  const income = num(values.income);
  if ((expense && income) || !isAccountTransfer(values, accounts)) return values;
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

const isoDate = (year, month, day) => `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

const periodStart = {
  day: ({ year, month, day }) => isoDate(year, month, day),
  month: ({ year, month }) => isoDate(year, month, 1),
  year: ({ year }) => isoDate(year, 1, 1),
};
const stepBy = (date, scope, amount) => {
  const { year, month, day } = dateParts(date);
  const moved = scope === 'day' ? new Date(year, month - 1, day + amount) : scope === 'month' ? new Date(year, month - 1 + amount, 1) : new Date(year + amount, 0, 1);
  return isoDate(moved.getFullYear(), moved.getMonth() + 1, moved.getDate());
};

// Every period from the first entry to today, stretched to include the target
// and to fill the chart. shortcut: a mistyped ancient year would ask for
// endless periods, so they stop here; raise it for a longer book.
const trendMinimum = { day: 31, month: 12, year: 1 };
const trendMaximum = { day: 7320, month: 600, year: 100 };
function trendDates(rows, targetDate, scope, today, minimum = trendMinimum[scope]) {
  const startOf = date => periodStart[scope](dateParts(date));
  const dates = rows.map(row => startOf(row.date));
  const end = [startOf(targetDate), startOf(today)].sort().at(-1);
  const start = [startOf(targetDate), stepBy(end, scope, 1 - minimum), ...dates].reduce((earliest, date) => date < earliest ? date : earliest);
  const periods = [];
  for (let date = end; date >= start && periods.length < trendMaximum[scope]; date = stepBy(date, scope, -1)) periods.push(date);
  return periods.reverse();
}

// Spending and income by period, for the periods that have any.
export function periodTotals(rows, scope, categoryDefinitions) {
  const definitions = new Map(categoryDefinitions.map(item => [item.name, item]));
  const totals = new Map();
  for (const row of rows) {
    const definition = definitions.get(row.category);
    if (!definition || definition.investment || definition.systemRole === 'transfer') continue;
    const date = periodStart[scope](dateParts(row.date));
    const total = totals.get(date) || { expense: 0, income: 0 };
    if (definition.systemRole === 'saving') total.income += num(row.income) - num(row.expense);
    else total.expense += num(row.expense) - num(row.income);
    totals.set(date, total);
  }
  return totals;
}

export function trend(rows, targetDate, scope, categoryDefinitions, today = localToday()) {
  const totals = periodTotals(rows, scope, categoryDefinitions);
  return trendDates(rows, targetDate, scope, today).map(date => ({ date, expense: 0, income: 0, ...totals.get(date) }));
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

// Spending in the period before, up to the same point while this one is still
// running: half a month says nothing next to a whole one. Null without records.
export function earlierSpending(rows, targetDate, scope, categoryDefinitions, today = localToday()) {
  const length = { day: 10, month: 7, year: 4 }[scope];
  const before = stepBy(targetDate, scope, -1);
  const running = targetDate.slice(0, length) === today.slice(0, length);
  const earlier = rows.filter(row => row.date.slice(0, length) === before.slice(0, length));
  if (!earlier.length) return null;
  const { values } = periodStats(earlier.filter(row => !running || row.date.slice(length) <= today.slice(length)), before, scope, categoryDefinitions);
  return { running, spent: Object.values(values).reduce((sum, value) => sum + Math.abs(value), 0) };
}

// Account balances plus what is still held in investments, which the ledger
// books as spending.
const assetParts = (ledger, accounts, categoryDefinitions) => Object.fromEntries([
  ...accounts.map(account => [`account:${account}`, ledger.balances[account]]),
  ...categoryDefinitions.filter(item => item.investment).map(item => [`category:${item.name}`, 0 - ledger.categoryTotals[item.name]]),
]);

// Total assets at each month end, from the first entry on. Later entries count
// towards the last month so it equals the headline figure.
export function assetTrend(rows, accounts, categoryDefinitions, today = localToday()) {
  const months = trendDates(rows, today, 'month', today, 1);
  const byMonth = new Map(months.map(date => [date, []]));
  for (const row of rows) {
    const date = periodStart.month(dateParts(row.date));
    byMonth.get(date > months.at(-1) ? months.at(-1) : date < months[0] ? months[0] : date).push(row);
  }
  const parts = {};
  return months.map(date => {
    const change = assetParts(calculate(byMonth.get(date), accounts, date, categoryDefinitions), accounts, categoryDefinitions);
    for (const [key, value] of Object.entries(change)) parts[key] = (parts[key] || 0) + value;
    return { date, parts: { ...parts }, value: Object.values(parts).reduce((sum, part) => sum + part, 0) };
  });
}
