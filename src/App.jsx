import { ViewTransition, createContext, memo, startTransition, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import SettingsDialog, { CloseIcon, GearIcon } from './components/SettingsDialog.jsx';
import Fold from './components/Fold.jsx';
import SwipePages from './components/SwipePages.jsx';
import useTimeline from './components/useTimeline.js';
import { all, initializeDatabase, put, putMany, settingsObject } from './lib/db.js';
import { alignTransactionsToCatalog, catalogFromBackup, catalogUsage, cleanCatalogName, defaultStatsTag, mergeCatalog, moveCatalogEntry, normalizeCatalog, renameTransactionReferences, sameCatalogName } from './lib/catalog.js';
import { amountOf, assetTrend, calculate, completeTransfer, defaultAccounts, earlierSpending, isAccountTransfer, isFormula, isTransferTo, num, periodTotals, trend, typedAmount } from './lib/ledger.js';
import { connectDrive, downloadBackup, hasFreshDriveToken, mergeTransactions, prepareDrive, uploadBackup } from './lib/drive.js';
import { driveSyncDue as isDriveSyncDue, loadPreferences, savePreferences } from './lib/preferences.js';
import { findHomeMetric, homeMetricTone, maxHomeMetrics, moveHomeMetric, normalizeHomeMetrics } from './lib/metrics.js';
import { applyUpdate, checkForUpdate } from './lib/updates.js';
import { play, useGlide } from './lib/motion.js';

const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID;
const plainMoney = value => new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 0 }).format(value).replace('-', '−');
const toneOf = value => value < 0 ? 'negative' : value ? '' : 'nil';
// Investments are booked as expenses; reading them as holdings flips the sign,
// and plain negation would turn a zero balance into the string "-0".
const asHolding = value => (value ? -value : 0);
const today = () => new Date().toLocaleDateString('sv-SE');
// The app can stay open for days, so the date has to move on by itself.
const watchDay = notify => {
  const timer = setInterval(notify, 30e3);
  document.addEventListener('visibilitychange', notify);
  return () => { clearInterval(timer); document.removeEventListener('visibilitychange', notify); };
};
const blankForm = (preferences, accounts, categories) => ({ date: today(), account: accounts.includes(preferences.lastAccount) ? preferences.lastAccount : accounts[0], category: categories.includes(preferences.lastCategory) ? preferences.lastCategory : categories[0], reason: '', expense: '', income: '' });

function downloadJson(payload) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: `daily-book-ver4-${today()}.json` });
  link.click();
  URL.revokeObjectURL(url);
}

// Opening and closing a layer animates. Only the layer waits for the animation:
// ledger data keeps plain setState, so a quick second tap never saves stale data.
function useLayer() {
  const [layer, setLayer] = useState(null);
  return [layer, useCallback(next => startTransition(() => setLayer(next)), [])];
}

const standaloneNow = () => window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
// iOS never fires beforeinstallprompt, so those users need the manual 分享 → 加入主畫面 route.
const appleHandheld = () => /iP(hone|od|ad)/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

function useInstallPrompt() {
  const [prompt, setPrompt] = useState(null);
  const [installed, setInstalled] = useState(standaloneNow);
  useEffect(() => {
    const capture = event => { event.preventDefault(); setPrompt(event); };
    const markInstalled = () => { setPrompt(null); setInstalled(true); };
    const standaloneQuery = window.matchMedia?.('(display-mode: standalone)');
    const trackDisplayMode = event => setInstalled(event.matches);
    window.addEventListener('beforeinstallprompt', capture);
    window.addEventListener('appinstalled', markInstalled);
    standaloneQuery?.addEventListener('change', trackDisplayMode);
    return () => {
      window.removeEventListener('beforeinstallprompt', capture);
      window.removeEventListener('appinstalled', markInstalled);
      standaloneQuery?.removeEventListener('change', trackDisplayMode);
    };
  }, []);
  const install = useCallback(async () => {
    if (!prompt) return false;
    prompt.prompt();
    const { outcome } = await prompt.userChoice;
    setPrompt(null);
    return outcome === 'accepted';
  }, [prompt]);
  return { canInstall: Boolean(prompt), installed, needsManualSteps: !prompt && !installed && appleHandheld(), install };
}

// Picked when a 轉 entry is not a move between two accounts.
const otherUse = '*';

// Text, because a number field refuses + - * /.
const amountField = { className: 'amount', type: 'text', inputMode: 'decimal', autoComplete: 'off' };

// The number pad of a phone has no signs to calculate with. The styles show these
// while an amount that has something in it is being edited.
function OperatorKeys() {
  const insert = sign => {
    const field = document.activeElement;
    if (!field.matches('.amount')) return;
    field.setRangeText(sign, field.selectionStart, field.selectionEnd, 'end');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
  // Without this the field loses focus and the keyboard closes.
  return <div className="operators" role="group" aria-label="運算符號" onMouseDown={event => event.preventDefault()}>{[['+', '＋', '加'], ['-', '−', '減'], ['×', '×', '乘'], ['÷', '÷', '除']].map(([sign, label, name]) => <button type="button" tabIndex={-1} key={sign} aria-label={name} onClick={() => insert(sign)}>{label}</button>)}</div>;
}

function QuickTransactionForm({ day, accounts, categories, transferCategories, preferences, selectedAccount, onAccountChange, onSave, onUndo }) {
  const [form, setForm] = useState(() => blankForm(preferences, accounts, categories));
  const [transferTo, setTransferTo] = useState('');
  const [outcome, setOutcome] = useState({ count: 0 });
  const [sent, setSent] = useState(null);
  const sendRef = useRef(null);
  const expenseRef = useRef(null);
  const savingRef = useRef(false);
  const categoryRail = useRef(null);
  const colors = useContext(CategoryColors);
  const targets = accounts.filter(account => account !== form.account);
  const target = transferTo === otherUse || targets.includes(transferTo) ? transferTo : '';
  const isTransfer = transferCategories.includes(form.category);
  const singleAmount = isTransfer && target !== otherUse;
  const fields = useGlide(`${isTransfer} ${singleAmount}`);
  useEffect(() => setForm(current => ({ ...current, date: day })), [day]);
  useEffect(() => setForm(current => ({ ...current, account: accounts.includes(current.account) ? current.account : accounts[0] })), [accounts]);
  useEffect(() => setForm(current => ({ ...current, category: categories.includes(current.category) ? current.category : categories[0] })), [categories]);
  useEffect(() => { if (selectedAccount) setForm(current => ({ ...current, account: selectedAccount })); }, [selectedAccount]);
  // 復原 is for the entry just sent, so it goes once the next one is begun.
  useEffect(() => {
    if (!sent) return undefined;
    const timer = setTimeout(() => setSent(null), 8000);
    return () => clearTimeout(timer);
  }, [sent]);
  useEffect(() => { if (form.reason || form.expense || form.income) setSent(null); }, [form]);
  // Brings the chosen tile into view, also when 復原 chose it.
  useEffect(() => {
    const rail = categoryRail.current;
    const chosen = rail.querySelector('.active')?.getBoundingClientRect();
    if (!chosen) return;
    rail.scrollTo({ left: rail.scrollLeft + chosen.left - rail.getBoundingClientRect().left - (rail.clientWidth - chosen.width) / 2, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }, [form.category, preferences.categoryDisplay]);
  const change = event => {
    const { name, value } = event.target;
    setForm(current => ({ ...current, [name]: value }));
    if (name === 'account') onAccountChange(value);
  };
  const show = (state, label) => setOutcome(({ count }) => ({ count: count + 1, state, label }));
  const refuse = () => {
    show('failed', '✕ 未送出');
    play(sendRef.current, { translate: ['0', '-9px', '9px', '-6px', '6px', '0'] }, { duration: 380 });
  };
  const sendLight = () => {
    const from = sendRef.current.getBoundingClientRect();
    const card = document.querySelector('.total-card').getBoundingClientRect();
    const light = document.createElement('i');
    light.className = 'sent-light';
    light.style.backgroundColor = light.style.color = colors[form.category] || 'var(--income)';
    document.body.append(light);
    const at = (box, y) => `${box.left + box.width / 2 - 24}px ${y}px`;
    const flight = play(light, [{ translate: at(from, from.top), opacity: 0 }, { opacity: 1, offset: .2 }, { opacity: 1, offset: .85 }, { translate: at(card, card.bottom - 2), opacity: 0 }], { duration: 620, easing: 'cubic-bezier(.5, 0, .2, 1)' });
    if (flight) flight.onfinish = () => light.remove();
    else light.remove();
  };
  const submit = async event => {
    event.preventDefault();
    // A second tap while the first is still being stored would book it twice.
    if (savingRef.current) return;
    savingRef.current = true;
    const saved = await onSave(singleAmount ? { ...form, reason: `轉${target}`, income: form.expense } : form).finally(() => { savingRef.current = false; });
    if (!saved) { refuse(); return; }
    sendLight();
    // A calculation shows what it came to.
    show('sent', `✓ 已送出${/[^\d.]/.test(form.expense || form.income) ? ` ${plainMoney(saved.expense || saved.income)}` : ''}`);
    setSent({ id: saved.id, form, transferTo });
    setForm(current => ({ ...current, date: today(), reason: '', expense: '', income: '' }));
  };
  // Puts the entry back into the fields, ready to be corrected and sent again.
  const takeBack = async () => {
    setSent(null);
    if (!await onUndo(sent.id)) return;
    show();
    onAccountChange(sent.form.account);
    setTransferTo(sent.transferTo);
    setForm(sent.form);
    sendRef.current?.focus({ preventScroll: true });
  };
  // Enter walks the tail of the form: 原因 hands over to 支出, and either
  // amount field sends the transaction.
  const advanceToAmount = event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    expenseRef.current?.focus();
  };
  const submitOnEnter = event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  };
  return <form ref={fields} className={`quick-form${preferences.categoryDisplay === 'tiles' ? ' category-display-tiles' : ''}`} onSubmit={submit} onInvalidCapture={refuse}>
    <div className="form-heading"><h2>新增交易</h2></div>
    <label>日期<input name="date" type="date" value={form.date} onChange={change} required /></label>
    <label>帳戶<select name="account" value={form.account} onChange={change}>{accounts.map(account => <option key={account}>{account}</option>)}</select></label>
    <label className="wide category-field">分類項目<select name="category" value={form.category} onChange={change}>{categories.map(category => <option key={category}>{category}</option>)}</select></label>
    <div className="quick-categories"><span>分類項目</span><div ref={categoryRail}>{categories.map(category => <button type="button" aria-pressed={form.category === category} className={form.category === category ? 'active' : ''} key={category} onClick={() => setForm(current => ({ ...current, category }))}>{category}</button>)}</div></div>
    {isTransfer && <label className="wide">轉入帳戶<select value={target} onChange={event => setTransferTo(event.target.value)} required><option value="" disabled>請選擇轉入帳戶</option>{targets.map(account => <option key={account}>{account}</option>)}<option value={otherUse}>其他用途（自行填寫原因與金額）</option></select></label>}
    {singleAmount ? <label className="wide expense transfer-amount">金額<input {...amountField} name="expense" value={form.expense} onChange={change} onKeyDown={submitOnEnter} enterKeyHint="send" placeholder="0" required /></label> : <>
    <label className="wide reason-field">原因<input name="reason" value={form.reason} onChange={change} onKeyDown={advanceToAmount} enterKeyHint="next" placeholder="原因備註" /></label>
    <label className="expense">支出 AMOUNT<input {...amountField} ref={expenseRef} name="expense" value={form.expense} onChange={change} onKeyDown={submitOnEnter} enterKeyHint="send" placeholder="− 0" /></label>
    <label className="income">收入 AMOUNT<input {...amountField} name="income" value={form.income} onChange={change} onKeyDown={submitOnEnter} enterKeyHint="send" placeholder="+ 0" /></label>
    </>}
    <div className="send-row"><button className="undo" type="button" inert={!sent} onClick={takeBack} aria-label="復原剛才送出的這筆">復原</button><OperatorKeys /><button ref={sendRef} className="primary send" type="submit"><span className={outcome.state} key={outcome.count}><b>確認送出</b><b aria-hidden="true">{outcome.label}</b></span></button></div>
  </form>;
}

// Neighbours stay apart for colour-blind eyes too. Blue comes late: it is the
// colour of what can be pressed, and the first entries tend to be the largest.
const chartColors = ['#c5933b', '#be566e', '#1ea4b5', '#8364b6', '#d77d55', '#4876c3', '#57ad79', '#a8568f', '#9aa0a6'];
const investmentColors = ['#7186a8', '#9a7c63', '#708f82'];
// Past nine entries, colours that are not lookalikes of the first nine.
const assetColors = [...chartColors, '#dba6c9', '#b9c46a', '#a9c6e6'];
const CategoryColors = createContext({});
// Hidden entries keep their turn, so hiding one does not repaint the rest.
const colorsOf = categoryDefinitions => {
  const paint = (items, colors) => items.map((item, index) => [item.name, colors[index % colors.length]]);
  return Object.fromEntries([
    ...paint(categoryDefinitions.filter(item => !item.investment && !item.systemRole), assetColors),
    ...paint(categoryDefinitions.filter(item => item.investment), investmentColors),
  ]);
};

// Only the digits that change move: up when the amount rises, down when it falls.
// The leftmost of them stops last, and leaves the number as plain text again.
function Digits({ value }) {
  const [[before, now], setAmounts] = useState([value, value]);
  const old = plainMoney(before);
  const text = plainMoney(value);
  if (plainMoney(now) !== text) setAmounts([now, value]);
  if (old === text) return text;
  const settle = ({ currentTarget }) => { if (!currentTarget.previousElementSibling) setAmounts([value, value]); };
  return [...text].map((digit, index) => {
    const was = old.at(index - text.length);
    return was === digit ? digit : <span className="roll" data-was={was} onAnimationEnd={settle} style={{ '--way': value > before ? '.8em' : '-.8em', '--wait': `${(text.length - 1 - index) * 35}ms` }} key={`${index - text.length} ${old}`}><span>{digit}</span></span>;
  });
}

function Donut({ label, value, parts, active }) {
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  const picked = parts.some(part => part.key === active && part.value);
  let end = 0;
  return <div className="donut"><svg viewBox="0 0 100 100" aria-hidden="true">{total ? parts.map(part => {
    const size = part.value / total * 100;
    const start = end;
    end += size;
    const drawn = Math.max(0, size - (size < 100 ? Math.min(.5, size / 3) : 0));
    return <circle key={part.key} className={picked && part.key !== active ? 'faded' : undefined} cx="50" cy="50" r="45" pathLength="100" stroke={part.color} strokeDasharray={`${drawn} ${100 - drawn}`} strokeDashoffset={100 - start} />;
  }) : <circle cx="50" cy="50" r="45" stroke="#292b2f" />}</svg><div><span>{label}</span><strong><Digits value={value} /></strong></div></div>;
}

// What this month went to, as light along the lower edge of the balance.
function MonthEdge({ values }) {
  const colors = useContext(CategoryColors);
  const spent = Object.keys(values).map(name => ({ color: colors[name], value: Math.max(0, -values[name]) })).filter(part => part.value);
  const total = spent.reduce((sum, part) => sum + part.value, 0);
  if (!total) return null;
  let end = 0;
  const middles = [];
  const stops = spent.map(part => {
    const start = end;
    end += part.value / total * 100;
    middles.push(`${part.color} ${((start + end) / 2).toFixed(2)}%`);
    const blend = Math.min(1.5, (end - start) / 3);
    return `${part.color} ${(start + blend).toFixed(2)}% ${(end - blend).toFixed(2)}%`;
  });
  const gradient = list => `linear-gradient(90deg, ${list.join(', ')}${list.length < 2 ? `, ${spent[0].color}` : ''})`;
  const light = gradient(stops);
  return <i className="month-edge" key={light} style={{ '--light': light, '--wash': gradient(middles) }}></i>;
}

const longPressDuration = 550;

function FlowRow({ record, onEdit, variant = 'card', details, again }) {
  const timer = useRef(null);
  const pointerOrigin = useRef(null);
  const touched = useRef(false);
  const [pressing, setPressing] = useState(false);
  const mark = <i style={{ backgroundColor: useContext(CategoryColors)[record.category] }}></i>;
  const cancelLongPress = () => {
    clearTimeout(timer.current);
    timer.current = null;
    pointerOrigin.current = null;
    setPressing(false);
  };
  const startLongPress = event => {
    // A finger scrolls the list, so it has to hold. A mouse just clicks.
    touched.current = event.pointerType !== 'mouse';
    if (!touched.current) return;
    clearTimeout(timer.current);
    pointerOrigin.current = { x: event.clientX, y: event.clientY };
    setPressing(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      pointerOrigin.current = null;
      setPressing(false);
      navigator.vibrate?.(18);
      onEdit(record);
    }, longPressDuration);
  };
  const trackPointer = event => {
    if (!pointerOrigin.current) return;
    const moved = Math.hypot(event.clientX - pointerOrigin.current.x, event.clientY - pointerOrigin.current.y);
    if (moved > 10) cancelLongPress();
  };
  const editFromKeyboard = event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    onEdit(record);
  };
  const className = `${variant === 'ledger' ? 'desktop-flow-record' : 'flow-row'}${pressing ? ' pressing' : ''}`;
  return <button
    className={className}
    aria-label={`${record.date} ${record.category} ${record.reason || '未註記'}，修改`}
    onClick={() => { if (!touched.current) onEdit(record); }}
    onContextMenu={event => event.preventDefault()}
    onKeyDown={editFromKeyboard}
    onPointerDown={startLongPress}
    onPointerMove={trackPointer}
    onPointerUp={cancelLongPress}
    onPointerCancel={cancelLongPress}
    onPointerLeave={cancelLongPress}
  >
    {variant === 'ledger' ? <>
      <span className={again ? 'again' : undefined}>{record.date}</span><span>{record.account}</span><span>{mark}{record.category}</span><span className="ledger-reason">{record.reason || '未註記'}</span><b className={record.expense ? 'out' : 'nil'}>{record.expense ? `−${plainMoney(record.expense)}` : '0'}</b><b className={record.income ? 'in' : 'nil'}>{record.income ? `+${plainMoney(record.income)}` : '0'}</b><b>{plainMoney(details?.accountBalance || 0)}</b><b>{plainMoney(details?.runningTotal || 0)}</b>
    </> : <>
      <span className="flow-copy">{variant === 'card' && <small>{record.date} · {mark}{record.category}</small>}<b>{record.reason || '未註記'}</b><em>{variant !== 'card' && <>{mark}{record.category} · </>}{record.account}</em></span>
      <span className="flow-amounts"><small>支出 <b className={record.expense ? 'out' : 'nil'}>{record.expense ? `−${plainMoney(record.expense)}` : '0'}</b></small><small>收入 <b className={record.income ? 'in' : 'nil'}>{record.income ? `+${plainMoney(record.income)}` : '0'}</b></small></span>
    </>}
  </button>;
}

const nothing = { expense: 0, income: 0 };

// With `dayTotals` the rows sit under a heading per day, so they have to come
// sorted by date.
function FlowRows({ records, onEdit, showHint = true, dayTotals }) {
  const list = useGlide(records);
  if (!records.length) return <div className="empty-state">目前沒有符合條件的流水。</div>;
  const dayHeading = date => {
    const { expense, income } = dayTotals.get(date) || nothing;
    return <h3 className="flow-day" key={date}>{date} 週{'日一二三四五六'[new Date(`${date}T12:00`).getDay()]}<span>支出 {plainMoney(expense)}</span><span>收入 {plainMoney(income)}</span></h3>;
  };
  return <>{showHint && <div className="flow-edit-hint">長按一筆流水即可修改</div>}<div className="flow-rows" ref={list}>{records.flatMap((record, index) => [
    dayTotals && record.date !== records[index - 1]?.date && dayHeading(record.date),
    <FlowRow record={record} onEdit={onEdit} variant={dayTotals ? 'grouped' : 'card'} key={record.id} />,
  ])}</div></>;
}

function LedgerTotals({ ledger, categoryDefinitions, onOpen }) {
  const items = categoryDefinitions.filter(item => !item.hidden && (item.investment || item.systemRole === 'transfer'));
  return items.map(item => {
    // An investment is money already paid out that is still held, so it reads
    // as a positive holding rather than the expense the ledger recorded.
    const total = ledger.categoryTotals[item.name] || 0;
    const value = item.investment ? asHolding(total) : total;
    return <button className="ledger-total" type="button" onClick={onOpen} key={item.id}><span>{item.name}</span><b className={toneOf(value)}><Digits value={value} /></b></button>;
  });
}

function DesktopFlowLedger({ records, rowDetails, onEdit }) {
  const list = useGlide(records);
  if (!records.length) return <div className="desktop-flow-ledger"><div className="empty-state">目前沒有符合條件的流水。</div></div>;
  return <div className="desktop-flow-ledger"><div className="desktop-flow-head"><span>日期</span><span>帳戶</span><span>分類</span><span>原因</span><span>支出</span><span>收入</span><span>帳戶餘額</span><span>總額</span></div><div className="desktop-flow-rows" ref={list}>{records.map((record, index) => <FlowRow record={record} details={rowDetails[record.id]} onEdit={onEdit} variant="ledger" again={record.date === records[index - 1]?.date} key={record.id} />)}</div></div>;
}

function AssetTrendChart({ rows, accounts, categoryDefinitions, items }) {
  const [hovered, setHovered] = useState('');
  const [picked, setPicked] = useState('');
  const months = useMemo(() => assetTrend(rows, accounts, categoryDefinitions), [rows, accounts, categoryDefinitions]);
  const dates = useMemo(() => months.map(month => month.date), [months]);
  const { column, shown, drawn, railProps } = useTimeline(dates, picked || dates.at(-1), trendScopes.month.columns);
  // Same order and colours as the list above, then anything that has since been
  // emptied but still shows up in an earlier month.
  const listed = new Set(items.map(item => item.key));
  const emptied = Object.keys(months[0].parts).filter(key => !listed.has(key) && months.some(month => month.parts[key]));
  const series = [...items, ...emptied.map(key => ({ key, name: key.slice(key.indexOf(':') + 1) }))].map((item, index) => ({ ...item, color: assetColors[index % assetColors.length] }));
  const at = [hovered, picked].map(date => months.findIndex(month => month.date === date)).find(index => index >= 0) ?? months.length - 1;
  const change = at > 0 ? months[at].value - months[at - 1].value : null;
  const stackOf = (month, sign) => series.map(item => ({ ...item, value: Math.max(0, sign * month.parts[item.key]) })).filter(item => item.value);
  const heightOf = stack => stack.reduce((sum, item) => sum + item.value, 0);
  // Scaled to the months on screen.
  const onScreen = months.slice(...shown);
  const above = Math.max(1, ...onScreen.map(month => heightOf(stackOf(month, 1))));
  const below = Math.max(0, ...onScreen.map(month => heightOf(stackOf(month, -1))));
  const nameOf = month => `${month.date.slice(0, 4)} 年 ${Number(month.date.slice(5, 7))} 月`;
  const bar = (stack, peak) => stack.map(item => <i key={item.key} style={{ height: `${item.value / Math.max(peak, heightOf(stack), 1) * 100}%`, backgroundColor: item.color }}></i>);
  return <section className="trend trend-assets" aria-label="每月總資產">
    <header><h3>每月總資產 <small>{spanOf(months, shown, 7)}</small></h3><p><span>{nameOf(months[at])}</span><span>總資產 {plainMoney(months[at].value)}</span>{change !== null && <span>較上月 {change > 0 ? '+' : ''}{plainMoney(change)}</span>}</p></header>
    <div className="trend-plot" onPointerLeave={() => setHovered('')}>
      <small>{plainMoney(above)}</small>
      <div {...railProps}><div className="trend-track" style={{ width: months.length * column }}>{months.slice(...drawn).map((month, index) => <button type="button" key={month.date} style={{ width: column, left: (drawn[0] + index) * column }} aria-current={drawn[0] + index === at ? 'date' : undefined} aria-label={`${nameOf(month)}，總資產 ${plainMoney(month.value)}，${series.map(item => `${item.name} ${plainMoney(month.parts[item.key])}`).join('，')}`} onPointerEnter={() => setHovered(month.date)} onFocus={() => setHovered(month.date)} onBlur={() => setHovered('')} onClick={() => setPicked(month.date)}><span className="asset-bar" style={{ gridTemplateRows: `minmax(0, ${above}fr) minmax(0, ${below}fr)` }}><span>{bar(stackOf(month, 1), above)}</span><span>{bar(stackOf(month, -1), below)}</span></span><span className="trend-tick">{Number(month.date.slice(5, 7))}月</span></button>)}</div></div>
    </div>
    <ul className="asset-legend">{series.map(item => <li key={item.key}><i style={{ backgroundColor: item.color }}></i><span>{item.name}</span><b className={toneOf(months[at].parts[item.key])}>{plainMoney(months[at].parts[item.key])}</b></li>)}</ul>
  </section>;
}

// The line under a row is coloured for as far as its share goes.
const shareLine = (color, share) => ({ '--color': color, '--share': share > 0 ? share : 0 });

const AssetsView = memo(function AssetsView({ ledger, accounts, categoryDefinitions, onEdit }) {
  const [expanded, setExpanded] = useState('');
  const items = useMemo(() => {
    const fromAccounts = accounts
      .map(name => ({ key: `account:${name}`, name, label: '帳戶', value: ledger.balances[name] || 0 }))
      .filter(item => Math.abs(item.value) > 0);
    // Buying an investment takes the money out of an account, but it is still
    // held, so the net amount put in counts as an asset in its own right.
    // Every category flagged for the stats is listed even at zero, so the
    // holdings the ledger tracks are always present here.
    const fromInvestments = categoryDefinitions
      .filter(item => item.investment && (!item.hidden || Math.abs(ledger.categoryTotals[item.name] || 0) > 0))
      .map(item => ({
        key: `category:${item.name}`,
        name: item.name,
        label: item.statsTag || defaultStatsTag,
        value: asHolding(ledger.categoryTotals[item.name] || 0),
      }));
    return [...fromAccounts, ...fromInvestments];
  }, [ledger.balances, ledger.categoryTotals, accounts, categoryDefinitions]);

  const total = items.reduce((sum, item) => sum + item.value, 0);
  const held = items.filter(item => item.value > 0);
  const heldTotal = held.reduce((sum, item) => sum + item.value, 0);
  const owedTotal = items.reduce((sum, item) => item.value < 0 ? sum + item.value : sum, 0);
  const colorOf = key => assetColors[items.findIndex(item => item.key === key) % assetColors.length];

  const rowsOf = item => ledger.rows.slice().reverse().filter(record => (
    item.key.startsWith('account:') ? record.account === item.name || isTransferTo(record, item.name) : record.category === item.name
  ));

  return <section className="stats-content assets-content">
    <div className="stats-overview">
      <Donut label="總資產" value={total} parts={held.map(item => ({ ...item, color: colorOf(item.key) }))} active={expanded} />
      <div className="stat-summaries"><article><span>持有</span><strong className={toneOf(heldTotal)}>{plainMoney(heldTotal)}</strong></article><article><span>負債</span><strong className={toneOf(owedTotal)}>{plainMoney(owedTotal)}</strong></article></div>
    </div>
    <div className="stat-list">
      {items.length === 0
        ? <div className="empty-state">目前沒有可統計的資產。</div>
        : items.map(item => <div className="stat-entry" key={item.key}>
          <button className="stat-row asset-row" style={shareLine(colorOf(item.key), item.value / heldTotal)} aria-expanded={expanded === item.key} onClick={() => setExpanded(current => current === item.key ? '' : item.key)}>
            <i style={{ backgroundColor: colorOf(item.key) }}></i>
            <span>{item.name}</span>
            <b className={toneOf(item.value)}>{plainMoney(item.value)}</b>
            <small>{item.value > 0 && heldTotal ? `${(item.value / heldTotal * 100).toFixed(1)}%` : item.label}</small>
          </button>
          <Fold open={expanded === item.key}>{() => <div className="category-details"><FlowRows records={rowsOf(item)} onEdit={onEdit} showHint={false} /></div>}</Fold>
        </div>)}
    </div>
    {ledger.rows.length > 0 && <AssetTrendChart rows={ledger.rows} accounts={accounts} categoryDefinitions={categoryDefinitions} items={items} />}
  </section>;
});

const spanOf = (periods, [from, to], key) => [...new Set([periods[from], periods[to - 1]].map(period => period.date.slice(0, key).replaceAll('-', '/')))].join(' – ');

// Pay day dwarfs a day's spending, so days get one scale per series.
const trendScopes = {
  day: { title: '每日收支', columns: width => Math.max(10, Math.min(31, Math.floor(width / 26))), key: 10, groups: [['expense'], ['income']], name: (year, month, day) => `${year} 年 ${month} 月 ${day} 日`, tick: (year, month, day) => day === 1 ? `${month}/1` : day },
  month: { title: '每月收支', columns: () => 12, key: 7, groups: [['expense', 'income']], name: (year, month) => `${year} 年 ${month} 月`, tick: (year, month) => `${month}月` },
  year: { title: '每年收支', columns: () => 12, key: 4, groups: [['expense', 'income']], name: year => `${year} 年`, tick: year => year },
};

function TrendChart({ rows, cursorDate, scope, categoryDefinitions, onPick }) {
  const [hovered, setHovered] = useState('');
  const { title, key, groups, name, tick, columns } = trendScopes[scope];
  const periods = useMemo(() => trend(rows, cursorDate, scope, categoryDefinitions), [rows, cursorDate, scope, categoryDefinitions]);
  const dates = useMemo(() => periods.map(period => period.date), [periods]);
  const current = periods.find(period => period.date.slice(0, key) === cursorDate.slice(0, key));
  const { column, shown, drawn, railProps } = useTimeline(dates, current.date, columns);
  const read = periods.find(period => period.date === hovered) || current;
  const label = (format, period) => format(...period.date.split('-').map(Number));
  // Scaled to what is on screen, so one odd month does not flatten the others.
  const onScreen = periods.slice(...shown);
  const peaks = groups.map(series => Math.max(1, ...onScreen.flatMap(period => series.map(item => period[item]))));
  return <section className={`trend trend-${scope}`} aria-label={title}>
    <header><h3>{title} <small>{spanOf(periods, shown, key)}</small></h3><p><span>{label(name, read)}</span><span><i className="trend-expense"></i>支出 {plainMoney(read.expense)}</span><span><i className="trend-income"></i>收入 {plainMoney(read.income)}</span></p></header>
    <div className="trend-plot" onPointerLeave={() => setHovered('')}>{peaks.map((peak, index) => <small key={index}>{peak > 1 && plainMoney(peak)}</small>)}<div {...railProps}><div className="trend-track" style={{ width: periods.length * column }}>{periods.slice(...drawn).map((period, index) => <button type="button" key={period.date} style={{ width: column, left: (drawn[0] + index) * column }} aria-current={period === current ? 'date' : undefined} aria-label={`${label(name, period)}，支出 ${plainMoney(period.expense)}，收入 ${plainMoney(period.income)}`} onPointerEnter={() => setHovered(period.date)} onFocus={() => setHovered(period.date)} onBlur={() => setHovered('')} onClick={() => onPick(period.date)}>{groups.map((series, group) => <span className="trend-bars" key={group}>{series.map(item => <i className={`trend-${item}`} key={item} style={{ height: `${Math.min(100, Math.max(0, period[item]) / peaks[group] * 100)}%` }}></i>)}</span>)}<span className="trend-tick">{label(tick, period)}</span></button>)}</div></div></div>
  </section>;
}

const mediaStore = query => {
  const media = window.matchMedia(query);
  return [notify => {
    media.addEventListener('change', notify);
    return () => media.removeEventListener('change', notify);
  }, () => media.matches];
};
const tableWidth = mediaStore('(min-width: 901px)');
const phoneWidth = mediaStore('(max-width: 640px)');

const statsModes = [['day', '日'], ['month', '月'], ['year', '年'], ['assets', '總資產'], ['all', '流水']];
const periodUnits = { day: '日', month: '月', year: '年' };
const periodVersus = { day: ['較前一天', '較前一天'], month: ['較上月', '較上月同期'], year: ['較前一年', '較去年同期'] };

const PeriodView = memo(function PeriodView({ scope, stats, rows, cursorDate, onCursorDate, categoryDefinitions, onEdit }) {
  const [expanded, setExpanded] = useState('');
  const [showIdle, setShowIdle] = useState(false);
  const isPhone = useSyncExternalStore(...phoneWidth);
  const content = useRef(null);
  const colors = useContext(CategoryColors);
  const toggle = name => setExpanded(current => current === name ? '' : name);
  const goTo = date => { onCursorDate(date); setExpanded(''); };
  const target = new Date(`${cursorDate}T12:00:00`);
  const latest = useMemo(() => rows.reduce((date, row) => (row.date > date ? row.date : date), today()), [rows]);
  const { name, key } = trendScopes[scope];
  const unit = periodUnits[scope];
  const movePeriod = direction => {
    const date = new Date(target);
    if (scope === 'year') date.setFullYear(date.getFullYear() + direction);
    else if (scope === 'day') date.setDate(date.getDate() + direction);
    else date.setMonth(date.getMonth() + direction);
    // The 31st rolls over into the month after a shorter one.
    if (scope !== 'day' && date.getDate() !== target.getDate()) date.setDate(0);
    const next = date.toLocaleDateString('sv-SE');
    goTo(next > latest ? latest : next);
    // Not a view transition: those drop taps while they start, and this button
    // is tapped in quick succession.
    play(content.current, { opacity: [.25, 1], translate: [`${direction * 32}px`, '0px'] }, { duration: 180 });
  };
  // The bar that was tapped stays put; only what it changed fades in.
  const pick = date => {
    goTo(date);
    if (date.slice(0, key) !== cursorDate.slice(0, key)) content.current.querySelectorAll(':scope > :not(.trend)').forEach(part => play(part, { opacity: [.15, 1] }, { duration: 220 }));
  };
  const expenseCategories = categoryDefinitions.filter(item => !item.investment && !item.systemRole && (!item.hidden || Math.abs(stats.values[item.name]) > 0));
  const investments = categoryDefinitions.filter(item => item.investment && (!item.hidden || Math.abs(stats.investments[item.name]) > 0));
  const transfers = categoryDefinitions.filter(item => item.systemRole === 'transfer' && (!item.hidden || Math.abs(stats.transferTotal) > 0));
  const amounts = expenseCategories.map(item => Math.abs(stats.values[item.name]));
  const totalSpent = amounts.reduce((sum, value) => sum + value, 0);
  const earlier = useMemo(() => earlierSpending(rows, cursorDate, scope, categoryDefinitions), [rows, cursorDate, scope, categoryDefinitions]);
  const change = earlier && totalSpent - earlier.spent;
  const periodRows = rows.filter(record => record.date.slice(0, key) === cursorDate.slice(0, key));
  // A phone shows what the period used and keeps the rest folded, so the chart
  // is within reach.
  const isIdle = item => isPhone && !periodRows.some(record => record.category === item.name);
  const idle = [...expenseCategories, ...investments, ...transfers].filter(isIdle);
  const entry = (item, mark, amount, note, share) => <div className="stat-entry" key={item.id}>
    <button className="stat-row" style={shareLine(colors[item.name], share)} aria-expanded={expanded === item.name} onClick={() => toggle(item.name)}>{mark}<span>{item.name}</span>{amount}<small>{note}</small></button>
    <Fold open={expanded === item.name}>{() => <div className="category-details"><FlowRows records={periodRows.filter(record => record.category === item.name).reverse()} onEdit={onEdit} showHint={false} /></div>}</Fold>
  </div>;
  const entryOf = item => {
    if (item.systemRole === 'transfer') return entry(item, <i className="transfer-color"></i>, <b className={toneOf(stats.transferTotal)}>{plainMoney(stats.transferTotal)}</b>, '轉帳');
    if (item.investment) return entry(item, <i style={{ backgroundColor: colors[item.name] }}></i>, <b className={toneOf(asHolding(stats.investments[item.name]))}>{plainMoney(asHolding(stats.investments[item.name]))}</b>, item.statsTag || defaultStatsTag);
    const amount = amounts[expenseCategories.indexOf(item)];
    const share = totalSpent ? amount / totalSpent : 0;
    return entry(item, <i style={{ backgroundColor: colors[item.name] }}></i>, <b className={toneOf(amount)}>{plainMoney(amount)}</b>, `${(share * 100).toFixed(1)}%`, share);
  };
  const listed = items => items.filter(item => !idle.includes(item)).map(entryOf);
  const accountEntries = listed([...investments, ...transfers]);
  return <>
    <div className="period-pager"><button onClick={() => movePeriod(-1)}>上一{unit}</button><strong className="value-in" key={cursorDate.slice(0, key)}>{name(target.getFullYear(), target.getMonth() + 1, target.getDate())}</strong><button disabled={cursorDate.slice(0, key) >= latest.slice(0, key)} onClick={() => movePeriod(1)}>下一{unit}</button></div>
    <section className="stats-content" ref={content}>
      <div className="stats-overview">
        <Donut label="支出" value={totalSpent} parts={expenseCategories.map((item, index) => ({ key: item.name, color: colors[item.name], value: amounts[index] }))} active={expanded} />
        <div className="stat-summaries"><article className="versus"><span>{periodVersus[scope][Number(Boolean(earlier?.running))]}</span><strong>{change === null ? '—' : `${change > 0 ? '+' : ''}${plainMoney(change)}`}</strong></article><article><span>差額</span><strong className={stats.diff ? '' : 'nil'}>{plainMoney(stats.diff)}</strong></article><article><span>收入</span><strong className={stats.save ? 'in' : 'nil'}>{plainMoney(stats.save)}</strong></article></div>
      </div>
      <div className="stat-list">{listed(expenseCategories)}</div>
      {(!isPhone || accountEntries.length > 0) && <section className="investment-stats"><h3>帳目項目 <small>轉帳 {plainMoney(stats.transferTotal)}</small></h3>{accountEntries}</section>}
      {idle.length > 0 && <div className="idle-categories"><button className="idle-toggle" aria-expanded={showIdle} onClick={() => setShowIdle(!showIdle)}>{periodRows.length ? '其餘 ' : ''}{idle.length} 項沒有紀錄</button><Fold open={showIdle}>{() => idle.map(entryOf)}</Fold></div>}
      <TrendChart rows={rows} cursorDate={cursorDate} scope={scope} categoryDefinitions={categoryDefinitions} onPick={pick} />
    </section>
  </>;
});

const FlowView = memo(function FlowView({ ledger, accounts, categoryDefinitions, onEdit }) {
  const [account, setAccount] = useState('all');
  const [category, setCategory] = useState('all');
  const [query, setQuery] = useState('');
  // Thousands of entries: build only the layout this width shows.
  const showTable = useSyncExternalStore(...tableWidth);
  const visible = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase('zh-TW').replace(/(\d),(?=\d)/g, '$1').replace('−', '-');
    const found = ledger.rows.slice().reverse().filter(record => {
      const matchesFilters = (account === 'all' || record.account === account) && (category === 'all' || record.category === category);
      if (!matchesFilters || !normalizedQuery) return matchesFilters;
      const details = ledger.rowDetails[record.id];
      return [record.date, record.category, record.reason || '未註記', record.account, record.expense, record.income, details?.accountBalance, details?.runningTotal]
        .some(value => String(value ?? '').toLocaleLowerCase('zh-TW').includes(normalizedQuery));
    });
    // The table keeps the order of entry, which its running balances follow.
    return showTable ? found : found.sort((left, right) => (left.date < right.date) - (left.date > right.date));
  }, [ledger.rows, account, category, query, showTable]);
  // Of the rows listed, so that a filtered day still adds up.
  const dayTotals = useMemo(() => periodTotals(visible, 'day', categoryDefinitions), [visible, categoryDefinitions]);
  // Building every row at once stalls the swipe onto this page, so more are
  // added well before the scroll reaches the last one.
  const [limit, setLimit] = useState(100);
  useEffect(() => setLimit(100), [account, category, query]);
  const section = useRef(null);
  useLayoutEffect(() => { play(section.current.lastElementChild, { opacity: [.3, 1] }, { duration: 180 }); }, [account, category, query]);
  const records = visible.slice(0, limit);
  const extend = ({ target }) => {
    if (limit < visible.length && target.scrollHeight - target.scrollTop - target.clientHeight < 3000) setLimit(limit + 200);
  };
  return <section className="logs" ref={section} onScrollCapture={extend}>
    <div className="filters"><input className="log-search" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="查詢流水" aria-label="查詢流水" /><select value={account} onChange={event => setAccount(event.target.value)}><option value="all">所有帳戶</option>{accounts.map(item => <option key={item}>{item}</option>)}</select><select value={category} onChange={event => setCategory(event.target.value)}><option value="all">所有分類</option>{categoryDefinitions.map(item => <option key={item.id}>{item.name}</option>)}</select></div>
    {showTable
      ? <DesktopFlowLedger records={records} rowDetails={ledger.rowDetails} onEdit={onEdit} />
      : <div className="mobile-flow-records"><FlowRows records={records} onEdit={onEdit} dayTotals={dayTotals} /></div>}
  </section>;
});

function StatsDialog({ initialMode, initialDate, ledger, accounts, categoryDefinitions, onClose, onEdit, onSettings }) {
  const [page, setPage] = useState(() => statsModes.findIndex(([mode]) => mode === initialMode));
  const [cursorDate, setCursorDate] = useState(initialDate);
  const periods = useMemo(() => calculate(ledger.rows, accounts, cursorDate, categoryDefinitions), [ledger.rows, accounts, cursorDate, categoryDefinitions]);
  return <dialog open className="stats-dialog" aria-labelledby="stats-title">
    <header className="stats-header"><button className="stats-close" onClick={onClose} aria-label="關閉"><CloseIcon /></button><h2 id="stats-title">統計與流水</h2><div className="mode-tabs">{statsModes.map(([mode, label], index) => <button className={page === index ? 'active' : ''} key={mode} onClick={() => setPage(index)}>{label}</button>)}</div><button className="stats-settings" onClick={onSettings} aria-label="設定"><GearIcon /></button></header>
    <SwipePages index={page} onIndexChange={setPage} pages={[
      ...['day', 'month', 'year'].map(scope => <PeriodView key={scope} scope={scope} stats={periods[scope]} rows={ledger.rows} cursorDate={cursorDate} onCursorDate={setCursorDate} categoryDefinitions={categoryDefinitions} onEdit={onEdit} />),
      <AssetsView key="assets" ledger={ledger} accounts={accounts} categoryDefinitions={categoryDefinitions} onEdit={onEdit} />,
      <FlowView key="all" ledger={ledger} accounts={accounts} categoryDefinitions={categoryDefinitions} onEdit={onEdit} />,
    ]} />
  </dialog>;
}

function EditDialog({ record, accounts, allAccounts, categories, onClose, onSave, onDelete }) {
  const [form, setForm] = useState(() => ({ ...record, expense: typedAmount(record.expense, record.expenseFormula), income: typedAmount(record.income, record.incomeFormula) }));
  const change = event => setForm(current => ({ ...current, [event.target.name]: event.target.value }));
  const submit = event => { event.preventDefault(); onSave(form); };
  const confirmDelete = () => {
    if (window.confirm('確定要刪除這筆流水嗎？刪除結果會同步到其他裝置。')) onDelete(record);
  };
  const accountOptions = [...new Set([...accounts, record.account])];
  const categoryOptions = [...new Set([...categories, record.category])];
  // One amount for both sides of a transfer. If they already differ, both are
  // shown so that they can be put right.
  const singleAmount = num(record.expense) === num(record.income) && isAccountTransfer(form, allAccounts);
  return <dialog open className="edit-dialog" aria-labelledby="edit-title"><button className="close" onClick={onClose} aria-label="關閉"><CloseIcon /></button><h2 id="edit-title">修改流水</h2><form onSubmit={submit}>
    <label>日期<input name="date" type="date" value={form.date} onChange={change} required /></label>
    <label>帳戶<select name="account" value={form.account} onChange={change}>{accountOptions.map(item => <option key={item}>{item}</option>)}</select></label>
    <label>分類<select name="category" value={form.category} onChange={change}>{categoryOptions.map(item => <option key={item}>{item}</option>)}</select></label>
    <label>原因<input name="reason" value={form.reason} onChange={change} placeholder="原因備註" /></label>
    {singleAmount
      ? <label className="wide">金額<input {...amountField} name="expense" value={form.expense} onChange={event => { const { value } = event.target; setForm(current => ({ ...current, expense: value, income: value })); }} placeholder="0" /></label>
      : <><label className="expense">支出<input {...amountField} name="expense" value={form.expense} onChange={change} placeholder="0" /></label><label className="income">收入<input {...amountField} name="income" value={form.income} onChange={change} placeholder="0" /></label></>}
    <div className="edit-actions"><button className="danger" type="button" onClick={confirmDelete}>刪除這筆流水</button><div className="send-row"><OperatorKeys /><button className="primary">儲存修改</button></div></div>
  </form></dialog>;
}

export default function App() {
  const [transactions, setTransactions] = useState([]);
  const [settings, setSettings] = useState({});
  const day = useSyncExternalStore(watchDay, today);
  const [databaseReady, setDatabaseReady] = useState(false);
  const [databaseError, setDatabaseError] = useState('');
  const [preferences, setPreferences] = useState(loadPreferences);
  const [notice, setNotice] = useState('');
  const [settingsOpen, setSettingsOpen] = useLayer();
  const [syncing, setSyncing] = useState(false);
  const [backgroundSyncState, setBackgroundSyncState] = useState('idle');
  const [update, setUpdate] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [mobileView, setMobileView] = useState('add');
  const [selectedAccount, setSelectedAccount] = useState(defaultAccounts[0]);
  const [statsOpen, setStatsOpen] = useLayer();
  const [statsDate, setStatsDate] = useState('');
  const [editing, setEditing] = useLayer();
  const homeMetrics = useMemo(() => normalizeHomeMetrics(preferences.homeMetrics), [preferences.homeMetrics]);
  const installer = useInstallPrompt();
  const [closeCatalogEditor, setCloseCatalogEditor] = useState(null);
  const historyDepthRef = useRef(window.history.state?.depth || 0);
  const skipPopRef = useRef(false);
  const accountRailRef = useRef(null);
  const driveSyncQueueRef = useRef(Promise.resolve());
  const backgroundSyncInFlightRef = useRef(null);
  const backgroundLoadAttemptedRef = useRef(false);
  const catalog = useMemo(() => normalizeCatalog(settings.catalog, { accounts: settings.accounts, categories: settings.categories }), [settings.catalog, settings.accounts, settings.categories]);
  const accounts = catalog.accounts.filter(item => !item.hidden).map(item => item.name);
  const allAccounts = catalog.accounts.map(item => item.name);
  const categoryDefinitions = catalog.categories;
  const categories = categoryDefinitions.filter(item => !item.hidden).map(item => item.name);
  const transferCategories = categoryDefinitions.filter(item => item.systemRole === 'transfer').map(item => item.name);
  const ledger = useMemo(() => calculate(transactions, allAccounts, day, categoryDefinitions), [transactions, allAccounts.join('\u0000'), day, categoryDefinitions]);
  const colors = useMemo(() => colorsOf(categoryDefinitions), [categoryDefinitions]);
  const accountUsage = useMemo(() => Object.fromEntries(catalog.accounts.map(item => [item.name, catalogUsage(transactions, 'account', item.name, item.aliases)])), [transactions, catalog.accounts]);
  const categoryUsage = useMemo(() => Object.fromEntries(catalog.categories.map(item => [item.name, catalogUsage(transactions, 'category', item.name, item.aliases)])), [transactions, catalog.categories]);
  const persistCatalog = useCallback(async value => { await put('settings', { key: 'catalog', value }); setSettings(current => ({ ...current, catalog: value })); }, []);
  const persistTransactions = useCallback(async records => { await putMany('transactions', records); setTransactions(records); }, []);

  useEffect(() => {
    const rail = accountRailRef.current;
    if (!rail || rail.scrollWidth <= rail.clientWidth) return;
    rail.querySelector('.selected')?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }, [selectedAccount]);

  useEffect(() => {
    if (!accounts.includes(selectedAccount)) setSelectedAccount(accounts[0]);
  }, [accounts.join('\u0000'), selectedAccount]);

  useEffect(() => {
    let active = true;
    initializeDatabase()
      .then(() => Promise.all([all('transactions'), all('settings')]))
      .then(([records, saved]) => {
        if (!active) return;
        setTransactions(records);
        setSettings(settingsObject(saved));
        setDatabaseReady(true);
        if (records.length === 0) setSettingsOpen(true);
      })
      .catch(error => {
        if (!active) return;
        setDatabaseError(error.message || 'IndexedDB 初始化失敗');
        setDatabaseReady(true);
      });
    const listener = () => setUpdate(true);
    window.addEventListener('book-update-ready', listener);
    return () => { active = false; window.removeEventListener('book-update-ready', listener); };
  }, []);

  useEffect(() => {
    if (CLIENT_ID) prepareDrive().catch(() => {});
  }, []);

  // Each open layer owns one history entry, so the Android back gesture closes
  // the top layer and only leaves the app from the home screen.
  const layers = [
    statsOpen && (() => { setStatsOpen(null); setStatsDate(''); }),
    settingsOpen && (() => setSettingsOpen(false)),
    closeCatalogEditor,
    editing && (() => setEditing(null)),
  ].filter(Boolean);
  const layersRef = useRef(layers);
  layersRef.current = layers;
  useEffect(() => {
    const goBack = event => {
      historyDepthRef.current = event.state?.depth || 0;
      if (skipPopRef.current) { skipPopRef.current = false; return; }
      const closing = layersRef.current.slice(historyDepthRef.current).reverse();
      const close = () => closing.forEach(closeLayer => closeLayer());
      // React never animates updates made inside popstate itself. That is what the
      // back gesture of Chrome on Android needs, which has slid the page away already.
      if (event.hasUAVisualTransition) close();
      else setTimeout(close);
    };
    window.addEventListener('popstate', goBack);
    return () => window.removeEventListener('popstate', goBack);
  }, []);
  // A layout effect, so that no frame shows the layer before its entry exists:
  // Android previews going back with the frame that came before the entry.
  useLayoutEffect(() => {
    if (!databaseReady) return;
    while (historyDepthRef.current < layers.length) window.history.pushState({ depth: ++historyDepthRef.current }, '');
    if (historyDepthRef.current > layers.length) {
      skipPopRef.current = true;
      window.history.go(layers.length - historyDepthRef.current);
      historyDepthRef.current = layers.length;
    }
  }, [layers.length, databaseReady]);

  // A window closes where it is. Left to the history alone, the gesture would
  // slide the whole page away with it.
  const windowOpen = Boolean(closeCatalogEditor || editing);
  useLayoutEffect(() => {
    if (!windowOpen || !window.CloseWatcher) return undefined;
    const watcher = new CloseWatcher();
    watcher.onclose = () => layersRef.current.at(-1)?.();
    return () => watcher.destroy();
  }, [windowOpen]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return undefined;
    // Only a rotation really changes how tall the viewport can be; anything else
    // shrinks it because the keyboard is up. Keep the tallest height seen as the
    // closed baseline — rereading it while a field was blurred used to leave the
    // shrunken height behind, after which no later focus counted as a keyboard.
    let baselineWidth = viewport.width;
    let baselineHeight = viewport.height;
    let delayedTimer;
    let settleTimer;
    // Until a finger moves the page itself.
    let following = false;
    const updateKeyboardLayout = () => {
      const editableFocused = document.activeElement?.matches('input, textarea, select');
      if (viewport.width !== baselineWidth) {
        baselineWidth = viewport.width;
        baselineHeight = viewport.height;
      }
      baselineHeight = Math.max(baselineHeight, viewport.height);
      const keyboardOpen = editableFocused && baselineHeight - viewport.height > 120;
      document.documentElement.classList.toggle('keyboard-open', keyboardOpen);
      document.documentElement.style.setProperty('--visual-offset-top', `${viewport.offsetTop}px`);
      document.documentElement.style.setProperty('--visual-height', `${viewport.height}px`);
    };
    // Browsers care about the field alone and leave the send button behind the
    // keyboard. Where there is no room for both, the field comes last and wins.
    const keepFocusedFieldVisible = () => {
      const field = document.activeElement;
      if (!following || !field?.matches('input, textarea, select')) return;
      if (!document.documentElement.classList.contains('keyboard-open')) return;
      const top = viewport.offsetTop;
      const bottom = top + viewport.height;
      [field.form?.querySelector('.send-row'), field].forEach(part => {
        const box = part?.getBoundingClientRect();
        if (box && (box.top < top || box.bottom > bottom)) part.scrollIntoView({ block: 'nearest' });
      });
    };
    // Chrome glides a hidden field to the middle for 200 ms, over any scrolling
    // done meanwhile, so the last look has to come after that.
    const settle = () => {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(keepFocusedFieldVisible, 300);
    };
    // The keyboard still grows after it opened: Chrome adds a bar of its own on top.
    const resize = () => {
      const wasOpen = document.documentElement.classList.contains('keyboard-open');
      updateKeyboardLayout();
      following ||= !wasOpen;
      keepFocusedFieldVisible();
      settle();
    };
    const stopFollowing = () => { following = false; };
    const delayedUpdate = () => {
      following = true;
      clearTimeout(delayedTimer);
      delayedTimer = setTimeout(() => {
        updateKeyboardLayout();
        settle();
      }, 60);
    };
    updateKeyboardLayout();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', updateKeyboardLayout);
    window.addEventListener('touchmove', stopFollowing, { passive: true });
    window.addEventListener('focusin', delayedUpdate);
    window.addEventListener('focusout', delayedUpdate);
    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', updateKeyboardLayout);
      window.removeEventListener('touchmove', stopFollowing);
      window.removeEventListener('focusin', delayedUpdate);
      window.removeEventListener('focusout', delayedUpdate);
      clearTimeout(delayedTimer);
      clearTimeout(settleTimer);
      document.documentElement.classList.remove('keyboard-open');
    };
  }, []);

  const catalogNameExists = (items, name, exceptId) => items.some(item => item.id !== exceptId && sameCatalogName(item.name, name));
  const nextCatalogId = type => `${type}-${crypto.randomUUID()}`;

  const addAccount = async name => {
    const value = cleanCatalogName(name);
    if (!value) { setNotice('請輸入帳戶名稱。'); return false; }
    if (catalogNameExists(catalog.accounts, value)) { setNotice('已有相同名稱的帳戶。'); return false; }
    const next = { ...catalog, updatedAt: new Date().toISOString(), accounts: [...catalog.accounts, { id: nextCatalogId('account'), name: value, aliases: [], hidden: false }] };
    await persistCatalog(next);
    setNotice(`已新增帳戶「${value}」。`);
    return true;
  };

  const renameAccount = async (id, name) => {
    const value = cleanCatalogName(name);
    const current = catalog.accounts.find(item => item.id === id);
    if (!current || !value) { setNotice('請輸入帳戶名稱。'); return false; }
    if (catalogNameExists(catalog.accounts, value, id)) { setNotice('已有相同名稱的帳戶。'); return false; }
    if (current.name === value) return true;
    const timestamp = new Date().toISOString();
    const migrated = renameTransactionReferences(transactions, 'account', current.name, value, timestamp);
    const next = { ...catalog, updatedAt: timestamp, accounts: catalog.accounts.map(item => item.id === id ? { ...item, name: value, aliases: [...new Set([...(item.aliases || []), current.name])] } : item) };
    await persistTransactions(migrated);
    await persistCatalog(next);
    if (selectedAccount === current.name) setSelectedAccount(value);
    const nextPreferences = { ...preferences, lastAccount: preferences.lastAccount === current.name ? value : preferences.lastAccount };
    setPreferences(nextPreferences); savePreferences(nextPreferences);
    setNotice(`帳戶已改名為「${value}」，相關流水已同步更新。`);
    return true;
  };

  const setAccountHidden = async (id, hidden) => {
    const current = catalog.accounts.find(item => item.id === id);
    if (!current) return false;
    if (hidden && catalog.accounts.filter(item => !item.hidden).length <= 1) { setNotice('至少要保留一個可用帳戶。'); return false; }
    const usage = accountUsage[current.name] || 0;
    if (hidden && !window.confirm(`隱藏帳戶「${current.name}」？${usage ? `\n${usage} 筆歷史流水會保留，仍可在流水查詢與有數據的統計中查看。` : ''}\n之後可在設定中重新開啟。`)) return false;
    const next = { ...catalog, updatedAt: new Date().toISOString(), accounts: catalog.accounts.map(item => item.id === id ? { ...item, hidden } : item) };
    await persistCatalog(next);
    setNotice(hidden ? `已隱藏帳戶「${current.name}」。` : `已重新開啟帳戶「${current.name}」。`);
    return true;
  };

  const deleteAccount = async id => {
    const current = catalog.accounts.find(item => item.id === id);
    if (!current?.hidden) { setNotice('請先隱藏帳戶，再進行永久刪除。'); return false; }
    const usage = catalogUsage(transactions, 'account', current.name, current.aliases);
    if (usage) { setNotice(`帳戶「${current.name}」仍影響 ${usage} 筆流水，無法刪除。`); return false; }
    if (!window.confirm(`永久刪除帳戶「${current.name}」？\n此動作無法復原。`)) return false;
    const next = { ...catalog, updatedAt: new Date().toISOString(), accounts: catalog.accounts.filter(item => item.id !== id) };
    await persistCatalog(next);
    const fallback = next.accounts.find(item => !item.hidden)?.name;
    const nextPreferences = { ...preferences, lastAccount: preferences.lastAccount === current.name ? fallback : preferences.lastAccount };
    setPreferences(nextPreferences); savePreferences(nextPreferences);
    setNotice(`已永久刪除未被流水使用的帳戶「${current.name}」。`);
    return true;
  };

  const addCategory = async (name, investment, statsTag) => {
    const value = cleanCatalogName(name);
    if (!value) { setNotice('請輸入分類名稱。'); return false; }
    if (catalogNameExists(catalog.categories, value)) { setNotice('已有相同名稱的分類。'); return false; }
    const tag = cleanCatalogName(statsTag) || defaultStatsTag;
    const next = { ...catalog, updatedAt: new Date().toISOString(), categories: [...catalog.categories, { id: nextCatalogId('category'), name: value, aliases: [], investment: Boolean(investment), statsTag: tag, systemRole: null, hidden: false }] };
    await persistCatalog(next);
    setNotice(investment ? `已新增分類「${value}」，統計中顯示為「${tag}」。` : `已新增分類「${value}」。`);
    return true;
  };

  const updateCategory = async (id, name, investment, statsTag) => {
    const value = cleanCatalogName(name);
    const current = catalog.categories.find(item => item.id === id);
    if (!current || !value) { setNotice('請輸入分類名稱。'); return false; }
    if (catalogNameExists(catalog.categories, value, id)) { setNotice('已有相同名稱的分類。'); return false; }
    const tag = cleanCatalogName(statsTag) || defaultStatsTag;
    const renamed = current.name !== value;
    const investmentChanged = current.investment !== Boolean(investment);
    const tagChanged = Boolean(investment) && (current.statsTag || defaultStatsTag) !== tag;
    if (!renamed && !investmentChanged && !tagChanged) return true;
    const timestamp = new Date().toISOString();
    const migrated = renamed ? renameTransactionReferences(transactions, 'category', current.name, value, timestamp) : transactions;
    const next = { ...catalog, updatedAt: timestamp, categories: catalog.categories.map(item => item.id === id ? { ...item, name: value, investment: Boolean(investment), statsTag: tag, aliases: renamed ? [...new Set([...(item.aliases || []), current.name])] : item.aliases } : item) };
    if (renamed) await persistTransactions(migrated);
    await persistCatalog(next);
    if (renamed) {
      const nextPreferences = { ...preferences, lastCategory: preferences.lastCategory === current.name ? value : preferences.lastCategory };
      setPreferences(nextPreferences); savePreferences(nextPreferences);
    }
    setNotice(renamed
      ? `分類已更新為「${value}」${investmentChanged ? `，並${investment ? '加入' : '移出'}統計` : ''}。`
      : investment
        ? `「${value}」會在統計中顯示為「${tag}」。`
        : `「${value}」已改為一般支出分類。`);
    return true;
  };

  const setCategoryHidden = async (id, hidden) => {
    const current = catalog.categories.find(item => item.id === id);
    if (!current) return false;
    if (hidden && catalog.categories.filter(item => !item.hidden).length <= 1) { setNotice('至少要保留一個可用分類。'); return false; }
    const usage = categoryUsage[current.name] || 0;
    if (hidden && !window.confirm(`隱藏分類「${current.name}」？${usage ? `\n${usage} 筆歷史流水會保留；當期有數據時仍會出現在統計中。` : ''}\n之後可在設定中重新開啟。`)) return false;
    const next = { ...catalog, updatedAt: new Date().toISOString(), categories: catalog.categories.map(item => item.id === id ? { ...item, hidden } : item) };
    await persistCatalog(next);
    setNotice(hidden ? `已隱藏分類「${current.name}」。` : `已重新開啟分類「${current.name}」。`);
    return true;
  };

  const deleteCategory = async id => {
    const current = catalog.categories.find(item => item.id === id);
    if (!current?.hidden) { setNotice('請先隱藏分類，再進行永久刪除。'); return false; }
    const usage = catalogUsage(transactions, 'category', current.name, current.aliases);
    if (usage) { setNotice(`分類「${current.name}」仍影響 ${usage} 筆流水，無法刪除。`); return false; }
    if (!window.confirm(`永久刪除分類「${current.name}」？\n此動作無法復原。`)) return false;
    const next = { ...catalog, updatedAt: new Date().toISOString(), categories: catalog.categories.filter(item => item.id !== id) };
    await persistCatalog(next);
    const fallback = next.categories.find(item => !item.hidden)?.name;
    const nextPreferences = { ...preferences, lastCategory: preferences.lastCategory === current.name ? fallback : preferences.lastCategory };
    setPreferences(nextPreferences); savePreferences(nextPreferences);
    setNotice(`已永久刪除未被流水使用的分類「${current.name}」。`);
    return true;
  };

  const moveCatalogOrder = async (type, id, direction) => {
    const key = type === 'account' ? 'accounts' : 'categories';
    const reordered = moveCatalogEntry(catalog[key], id, direction);
    if (reordered === catalog[key]) return false;
    await persistCatalog({ ...catalog, updatedAt: new Date().toISOString(), [key]: reordered });
    return true;
  };

  const syncIntervalHours = Number(preferences.driveSyncHours) || 0;
  const driveSyncDue = () => isDriveSyncDue(preferences);


  // Called straight from the tap so the browser still allows a Google window.
  const authorizeAutoSync = () => preferences.autoDriveSync && CLIENT_ID && driveSyncDue()
    ? connectDrive(CLIENT_ID, { interactive: false }).then(() => null, error => error)
    : null;
  const runAutoSync = (authorization, localRecords) => authorization?.then(error => {
    if (error) {
      setBackgroundSyncState('waiting-auth');
      setNotice(`已保存在本機；${error.message || 'Google 登入未完成。'}`);
      return;
    }
    setBackgroundSyncState('syncing');
    setSyncing(true);
    const task = driveSyncQueueRef.current.catch(() => {}).then(() => synchronizeDriveData(localRecords));
    driveSyncQueueRef.current = task;
    void task
      .then(result => { setBackgroundSyncState('synced'); setNotice(`已自動同步 ${result.merged.length} 筆資料到 Drive。`); })
      .catch(syncError => { setBackgroundSyncState('error'); setNotice(`已保存在本機；${syncError.message || 'Drive 自動同步未完成。'}`); })
      .finally(() => setSyncing(false));
  });

  // Works out both amounts, or says what is wrong with them.
  const readAmounts = input => {
    const [expense, income] = [input.expense, input.income].map(amountOf);
    if (!(expense >= 0 && income >= 0)) { setNotice('金額請輸入數字或算式，例如 120+85*2。'); return null; }
    if (!expense && !income) { setNotice('請填入支出或收入。'); return null; }
    const [expenseFormula, incomeFormula] = [input.expense, input.income].map(text => (isFormula(text) ? text.trim() : undefined));
    return completeTransfer({ ...input, expense, income, expenseFormula, incomeFormula }, allAccounts);
  };

  const addTransaction = async input => {
    const values = readAmounts(input);
    if (!values) return false;
    const authorization = authorizeAutoSync();
    const record = { id: crypto.randomUUID(), sequence: Math.max(0, ...transactions.map(item => item.sequence || 0)) + 1, ...values, updatedAt: new Date().toISOString(), revision: 1, deleted: false };
    try {
      await put('transactions', record);
    } catch {
      setNotice('這台裝置無法寫入，這筆沒有記入，請再試一次。');
      return false;
    }
    const localRecords = [...transactions, record];
    setTransactions(localRecords);
    const next = { ...preferences, lastAccount: values.account, lastCategory: values.category };
    setPreferences(next); savePreferences(next);
    // The button itself says it was sent; a message would only cover it on a phone.
    setNotice(authorization ? '已儲存到這台裝置，正在同步…' : '');
    setMobileView('add');
    runAutoSync(authorization, localRecords);
    return record;
  };

  const saveEditedTransaction = async input => {
    const values = readAmounts(input);
    if (!values) return;
    const authorization = authorizeAutoSync();
    const record = { ...values, updatedAt: new Date().toISOString(), revision: (values.revision || 0) + 1 };
    await put('transactions', record);
    const localRecords = transactions.map(item => item.id === record.id ? record : item);
    setTransactions(localRecords);
    setEditing(null);
    setNotice(authorization ? '交易已修改，正在同步…' : '交易已修改並保存在本機。');
    runAutoSync(authorization, localRecords);
  };

  const removeTransaction = async (record, action, localNotice) => {
    const authorization = authorizeAutoSync();
    const tombstone = { ...record, deleted: true, updatedAt: new Date().toISOString(), revision: (record.revision || 0) + 1 };
    await put('transactions', tombstone);
    const localRecords = transactions.map(item => item.id === tombstone.id ? tombstone : item);
    setTransactions(localRecords);
    setNotice(authorization ? `${action}，正在同步…` : localNotice);
    runAutoSync(authorization, localRecords);
  };

  const deleteTransaction = async record => {
    await removeTransaction(record, '流水已刪除', '流水已刪除，變更會在下次同步時套用到其他裝置。');
    setEditing(null);
  };

  const undoTransaction = async id => {
    try {
      await removeTransaction(transactions.find(item => item.id === id), '已復原', '');
      return true;
    } catch {
      setNotice('這台裝置無法寫入，這筆沒有復原，請再試一次。');
      return false;
    }
  };

  const backupPayload = () => ({ schema: 6, catalog, accounts: allAccounts, categories: categoryDefinitions, transactions, catalogUpdatedAt: catalog.updatedAt, exportedAt: new Date().toISOString() });
  const restoreLocalBackup = async file => {
    try {
      const payload = JSON.parse(await file.text());
      if (![4, 5, 6].includes(payload?.schema) || !Array.isArray(payload.transactions) || payload.transactions.length === 0) throw new Error('本機備份格式不相容或沒有交易資料。');
      if (payload.transactions.some(record => !record?.id || !record?.date || !record?.account || !record?.category)) throw new Error('本機備份缺少必要的交易欄位。');
      const restored = mergeTransactions(transactions, payload.transactions);
      const restoredCatalog = mergeCatalog(catalog, catalogFromBackup(payload, restored));
      const aligned = alignTransactionsToCatalog(restored, restoredCatalog);
      await persistTransactions(aligned);
      await persistCatalog(restoredCatalog);
      setNotice(`已從本機私密備份還原 ${restored.length} 筆資料。`);
      setSettingsOpen(false);
    } catch (error) {
      setNotice(error.message || '無法讀取本機私密備份。');
    }
  };
  const synchronizeDriveData = async localTransactions => {
    const remote = await downloadBackup();
    if (localTransactions.length === 0 && (!remote || remote.transactions.length === 0)) throw new Error('Google Drive 找不到可還原的帳本備份，請改用本機私密備份。');
    const merged = mergeTransactions(localTransactions, remote?.transactions || []);
    const syncedCatalog = mergeCatalog(catalog, remote ? catalogFromBackup(remote, merged) : null);
    const aligned = alignTransactionsToCatalog(merged, syncedCatalog);
    await persistTransactions(aligned);
    await persistCatalog(syncedCatalog);
    await uploadBackup({ schema: 6, catalog: syncedCatalog, accounts: syncedCatalog.accounts.map(item => item.name), categories: syncedCatalog.categories, transactions: aligned, catalogUpdatedAt: syncedCatalog.updatedAt, exportedAt: new Date().toISOString() });
    const saved = loadPreferences();
    const next = { ...saved, lastDriveSync: new Date().toISOString(), autoDriveSync: saved.autoDriveSync ?? true };
    setPreferences(next); savePreferences(next);
    return { remote, merged };
  };
  const attemptBackgroundDriveSync = async ({ interactive = false } = {}) => {
    if (!CLIENT_ID || !preferences.autoDriveSync || !driveSyncDue()) return false;
    if (!navigator.onLine) {
      setBackgroundSyncState('offline');
      return false;
    }
    if (backgroundSyncInFlightRef.current) return backgroundSyncInFlightRef.current;
    setBackgroundSyncState('preparing');
    try {
      await prepareDrive();
      if (!hasFreshDriveToken()) {
        if (!interactive) {
          setBackgroundSyncState('waiting-auth');
          return false;
        }
        await connectDrive(CLIENT_ID, { interactive: true });
      }
      setBackgroundSyncState('syncing');
      setSyncing(true);
      const task = driveSyncQueueRef.current.catch(() => {}).then(() => synchronizeDriveData(transactions));
      driveSyncQueueRef.current = task;
      backgroundSyncInFlightRef.current = task;
      await task;
      setBackgroundSyncState('synced');
      return true;
    } catch {
      setBackgroundSyncState(navigator.onLine ? 'error' : 'offline');
      return false;
    } finally {
      backgroundSyncInFlightRef.current = null;
      setSyncing(false);
    }
  };

  useEffect(() => {
    if (!databaseReady || backgroundLoadAttemptedRef.current) return;
    backgroundLoadAttemptedRef.current = true;
    void attemptBackgroundDriveSync({ interactive: syncIntervalHours > 0 });
  }, [databaseReady]);

  useEffect(() => {
    if (!databaseReady || !preferences.autoDriveSync || !CLIENT_ID) return undefined;
    const retryWhenAvailable = () => {
      if (document.visibilityState === 'visible') void attemptBackgroundDriveSync();
    };
    window.addEventListener('online', retryWhenAvailable);
    document.addEventListener('visibilitychange', retryWhenAvailable);
    return () => {
      window.removeEventListener('online', retryWhenAvailable);
      document.removeEventListener('visibilitychange', retryWhenAvailable);
    };
  }, [databaseReady, preferences.autoDriveSync, transactions, catalog.updatedAt]);

  const setDriveSyncInterval = value => {
    const nextPreferences = { ...preferences, autoDriveSync: value !== 'off', driveSyncHours: Number(value) || 0 };
    setPreferences(nextPreferences);
    savePreferences(nextPreferences);
  };

  const setCategoryDisplay = categoryDisplay => {
    const nextPreferences = { ...preferences, categoryDisplay };
    setPreferences(nextPreferences);
    savePreferences(nextPreferences);
  };

  const updateHomeMetrics = next => {
    const nextPreferences = { ...preferences, homeMetrics: normalizeHomeMetrics(next) };
    setPreferences(nextPreferences);
    savePreferences(nextPreferences);
  };

  const toggleHomeMetric = id => {
    const metric = findHomeMetric(id);
    if (!metric) return;
    if (homeMetrics.includes(id)) {
      if (homeMetrics.length <= 1) { setNotice('首頁至少要保留一項資料。'); return; }
      updateHomeMetrics(homeMetrics.filter(item => item !== id));
      setNotice(`已移除「${metric.label}」。`);
      return;
    }
    if (homeMetrics.length >= maxHomeMetrics) { setNotice(`首頁最多顯示 ${maxHomeMetrics} 項資料。`); return; }
    updateHomeMetrics([...homeMetrics, id]);
    setNotice(`已加入「${metric.label}」。`);
  };

  const reorderHomeMetric = (id, direction) => updateHomeMetrics(moveHomeMetric(homeMetrics, id, direction));

  const runUpdateCheck = async () => {
    if (update) { void applyUpdate(); return; }
    setCheckingUpdate(true);
    try {
      const result = await checkForUpdate();
      if (result === 'updated') {
        setUpdate(true);
        setNotice('已取得新版本，正在重新載入…');
        await applyUpdate();
        return;
      }
      setNotice({
        current: '目前已是最新版本。',
        unsupported: '此環境沒有背景更新（開發模式或瀏覽器不支援）。',
        failed: '檢查更新失敗，請確認網路後再試。',
      }[result]);
    } finally {
      setCheckingUpdate(false);
    }
  };

  const installApp = async () => {
    const accepted = await installer.install();
    setNotice(accepted ? '正在安裝，稍後可從主畫面直接開啟。' : '已取消安裝，之後仍可從設定再安裝。');
  };

  const syncDrive = async () => {
    setSyncing(true);
    setBackgroundSyncState('syncing');
    try {
      await driveSyncQueueRef.current.catch(() => {});
      await connectDrive(CLIENT_ID, { interactive: true });
      const result = await synchronizeDriveData(transactions);
      setBackgroundSyncState('synced');
      setNotice(result.remote ? `已合併 ${result.merged.length} 筆資料並同步到 Drive，之後送出交易會自動同步。` : '已在 Google Drive 建立第一份備份，之後送出交易會自動同步。');
      setSettingsOpen(false);
    } catch (error) { setBackgroundSyncState('error'); setNotice(error.message || '同步未完成，請稍後再試。'); }
    finally { setSyncing(false); }
  };

  if (!databaseReady) return <main className="database-state"><strong>正在載入本機帳本…</strong><span>IndexedDB 初始化中</span></main>;
  if (databaseError) return <main className="database-state error"><strong>無法開啟帳本</strong><span>{databaseError}</span><button className="primary" onClick={() => location.reload()}>重新載入</button></main>;

  const recentRows = ledger.rows.slice(-30).reverse();
  return <CategoryColors value={colors}><main className={`view-${mobileView}`} style={{ '--home-metric-rows': String(homeMetrics.length) }}>
    {update && <div className="update">已有新版可用<button className="primary" onClick={() => applyUpdate()}>立即更新</button></div>}
    <section className="summary"><button className="total-card" onClick={() => setStatsOpen('month')}><MonthEdge values={ledger.month.values} /><span>總計餘額 <i>›</i></span><strong><Digits value={ledger.total} /></strong><small>{homeMetrics.map(id => { const metric = findHomeMetric(id); const value = metric.read(ledger); return <span className={`stat-line ${homeMetricTone(metric, value)}`} key={id}><b>{metric.label}</b><span><Digits value={value} /></span></span>; })}</small></button><article className="accounts"><h2>帳戶餘額</h2><div ref={accountRailRef}>{accounts.map(account => <button className={selectedAccount === account ? 'selected' : ''} key={account} onClick={() => { setSelectedAccount(account); setMobileView('add'); }}><span>{account}</span><b className={toneOf(ledger.balances[account])}><Digits value={ledger.balances[account]} /></b></button>)}<LedgerTotals ledger={ledger} categoryDefinitions={categoryDefinitions} onOpen={() => setStatsOpen('month')} /></div></article></section>
    <section className="workspace grid"><QuickTransactionForm day={day} accounts={accounts} categories={categories} transferCategories={transferCategories} preferences={preferences} selectedAccount={selectedAccount} onAccountChange={setSelectedAccount} onSave={addTransaction} onUndo={undoTransaction} /><div className="home-trend"><TrendChart rows={ledger.rows} cursorDate={day} scope="month" categoryDefinitions={categoryDefinitions} onPick={date => { setStatsDate(date); setStatsOpen('month'); }} /></div><section id="transactions" className="recent-flow"><div className="section-heading"><div><h2>近期交易</h2><small>顯示 {recentRows.length} 筆，共 {plainMoney(ledger.rows.length)} 筆</small></div><button onClick={() => setStatsOpen('all')}>查看全部流水</button></div><FlowRows records={recentRows} onEdit={record => setEditing(record)} /><DesktopFlowLedger records={recentRows} rowDetails={ledger.rowDetails} onEdit={record => setEditing(record)} /></section></section>
    <nav className="mobile-nav" aria-label="手機導覽"><button className={mobileView === 'overview' ? 'active' : ''} onClick={() => setMobileView('overview')}>總覽</button><button className={mobileView === 'add' ? 'active' : ''} onClick={() => setMobileView('add')}>新增</button><button className={mobileView === 'transactions' ? 'active' : ''} onClick={() => setMobileView('transactions')}>交易</button><button className="mobile-settings" onClick={() => setSettingsOpen(true)} aria-label="設定"><GearIcon /><span>設定</span></button></nav>
    {statsOpen && <ViewTransition default="none" enter="page-in" exit="page-out"><StatsDialog initialMode={statsOpen} initialDate={statsDate || day} ledger={ledger} accounts={allAccounts} categoryDefinitions={categoryDefinitions} onClose={() => { setStatsOpen(null); setStatsDate(''); }} onEdit={record => setEditing(record)} onSettings={() => setSettingsOpen(true)} /></ViewTransition>}{settingsOpen && <ViewTransition default="none" enter="layer-in" exit="layer-out"><SettingsDialog colors={colors} onEditorChange={setCloseCatalogEditor} categoryDisplay={preferences.categoryDisplay === 'tiles' ? 'tiles' : 'default'} onCategoryDisplayChange={setCategoryDisplay} catalog={catalog} accountUsage={accountUsage} categoryUsage={categoryUsage} isEmpty={transactions.length === 0} driveConfigured={Boolean(CLIENT_ID)} autoSyncEnabled={Boolean(preferences.autoDriveSync)} syncInterval={preferences.autoDriveSync === false ? 'off' : String(syncIntervalHours)} onSyncIntervalChange={setDriveSyncInterval} backgroundSyncState={backgroundSyncState} onClose={() => setSettingsOpen(false)} onAddAccount={addAccount} onRenameAccount={renameAccount} onHideAccount={id => setAccountHidden(id, true)} onRestoreAccount={id => setAccountHidden(id, false)} onDeleteAccount={deleteAccount} onMoveAccount={(id, direction) => moveCatalogOrder('account', id, direction)} onAddCategory={addCategory} onUpdateCategory={updateCategory} onHideCategory={id => setCategoryHidden(id, true)} onRestoreCategory={id => setCategoryHidden(id, false)} onDeleteCategory={deleteCategory} onMoveCategory={(id, direction) => moveCatalogOrder('category', id, direction)} onBackup={() => downloadJson(backupPayload())} onRestoreFile={restoreLocalBackup} onSync={syncDrive} syncing={syncing} lastSynced={preferences.lastDriveSync} installer={installer} onInstall={installApp} updateReady={update} checkingUpdate={checkingUpdate} onCheckUpdate={runUpdateCheck} homeMetrics={homeMetrics} onToggleHomeMetric={toggleHomeMetric} onMoveHomeMetric={reorderHomeMetric} /></ViewTransition>}{editing && <ViewTransition default="none" enter="layer-in" exit="layer-out"><EditDialog key={editing.id} record={editing} accounts={accounts} allAccounts={allAccounts} categories={categories} onClose={() => setEditing(null)} onSave={saveEditedTransaction} onDelete={deleteTransaction} /></ViewTransition>}
    {notice && <div className="toast" key={notice} onAnimationEnd={() => setNotice('')}>{notice}</div>}
  </main></CategoryColors>;
}
