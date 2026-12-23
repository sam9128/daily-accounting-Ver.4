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

// The twelve months ending with targetDate, oldest first.
export function monthlyTrend(rows, targetDate, categoryDefinitions) {
  const { year, month } = dateParts(targetDate);
  return Array.from({ length: 12 }, (_, index) => {
    const start = new Date(year, month - 12 + index, 1);
    const date = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-01`;
    const stats = periodStats(rows, date, 'month', categoryDefinitions);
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
  let total = 0;

  for (const transaction of rows) {
    const expense = num(transaction.expense);
    const income = num(transaction.income);
    const delta = income - expense;
    const source = accountKeys.get(normalized(transaction.account));
    total += delta;
    if (Object.hasOwn(categoryTotals, transaction.category)) categoryTotals[transaction.category] += delta;

    const target = accounts.find(account => account !== source?.account && isTransferTo(transaction, account));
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
