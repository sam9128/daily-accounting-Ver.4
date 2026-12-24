import { Fragment, ViewTransition, addTransitionType, startTransition, useEffect, useRef, useState } from 'react';
import SwipePages from './SwipePages.jsx';
import { findHomeMetric, homeMetricDefinitions, maxHomeMetrics } from '../lib/metrics.js';
import { defaultStatsTag } from '../lib/catalog.js';

export function GearIcon() {
  return <svg className="gear-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8.25A3.75 3.75 0 1 0 12 15.75 3.75 3.75 0 0 0 12 8.25Z"/><path d="M19.1 13.2a7.7 7.7 0 0 0 .05-1.2 7.7 7.7 0 0 0-.05-1.2l2-1.55-2-3.46-2.45.98a8.2 8.2 0 0 0-2.08-1.2L14.2 3h-4l-.38 2.57a8.2 8.2 0 0 0-2.08 1.2L5.3 5.79l-2 3.46 2 1.55A7.7 7.7 0 0 0 5.25 12c0 .4.03.8.08 1.2l-2 1.55 2 3.46 2.44-.98c.63.5 1.33.9 2.08 1.2L10.2 21h4l.38-2.57a8.2 8.2 0 0 0 2.08-1.2l2.45.98 2-3.46-2-1.55Z"/></svg>;
}

// Rows that trade places glide. The list shows a copy that may wait for the
// animation; the order itself is saved at once, so quick taps all count.
// Only the rows that moved take part: a moving row is drawn over everything,
// so the ones scrolled out of sight would show up outside the dialog.
function useMovingRows(latest) {
  const [shown, setShown] = useState({ items: latest, moved: [] });
  useEffect(() => {
    if (latest === shown.items) return;
    const ids = list => list.map(item => item.id || item);
    const before = ids(shown.items);
    const after = ids(latest);
    const moved = before.length === after.length ? after.filter((id, index) => id !== before[index]) : [];
    const show = () => setShown({ items: latest, moved });
    if (moved.length) startTransition(() => { addTransitionType('row-move'); show(); });
    else show();
  }, [latest]);
  return [shown.items, id => shown.moved.includes(id)];
}

function ListRow({ moving, children }) {
  return <ViewTransition default="none" update={moving ? { 'row-move': 'row-move', default: 'none' } : 'none'}>{children}</ViewTransition>;
}

function CatalogItem({ item, type, usage, sorting, canMoveUp, canMoveDown, onStartSort, onEndSort, onMove, onEdit, onHide, onRestore, onDelete }) {
  const holdTimer = useRef(null);
  const startPoint = useRef(null);
  const cancelHold = () => { clearTimeout(holdTimer.current); holdTimer.current = null; startPoint.current = null; };
  const beginHold = event => {
    if (event.button !== 0 || event.target.closest('button, input, label')) return;
    cancelHold();
    startPoint.current = { x: event.clientX, y: event.clientY };
    holdTimer.current = setTimeout(() => {
      onStartSort(item.id);
      navigator.vibrate?.(20);
    }, 520);
  };
  const trackHold = event => {
    if (!startPoint.current) return;
    if (Math.hypot(event.clientX - startPoint.current.x, event.clientY - startPoint.current.y) > 10) cancelHold();
  };
  useEffect(() => () => cancelHold(), []);
  return <article className={`catalog-item${item.hidden ? ' is-hidden' : ''}${sorting ? ' is-sorting' : ''}`} data-catalog-id={item.id} onPointerDown={beginHold} onPointerMove={trackHold} onPointerUp={cancelHold} onPointerCancel={cancelHold} onContextMenu={event => event.preventDefault()}>
    <div className="catalog-copy">
      <strong>{item.name}</strong>
      <small>{usage ? `${usage} 筆流水` : '尚無流水'}{type === 'category' && <> · {item.investment ? `統計顯示「${item.statsTag || defaultStatsTag}」` : item.systemRole === 'saving' ? '收入統計' : item.systemRole === 'transfer' ? '轉帳統計' : '支出統計'}</>}</small>
    </div>
    <div className="catalog-actions">
      {sorting
        ? <div className="catalog-order-controls"><button type="button" disabled={!canMoveUp} onClick={() => onMove(item.id, -1)} aria-label={`上移${item.name}`}>上移</button><button type="button" disabled={!canMoveDown} onClick={() => onMove(item.id, 1)} aria-label={`下移${item.name}`}>下移</button><button className="order-done" type="button" onClick={onEndSort}>完成</button></div>
        : item.hidden
        ? <><button className="catalog-restore" type="button" onClick={() => onRestore(item.id)}>重新開啟</button>{usage === 0 && <button className="catalog-delete" type="button" onClick={() => onDelete(item.id)}>永久刪除</button>}</>
        : <><button type="button" onClick={() => onEdit(item)}>編輯</button><button className="catalog-hide" type="button" onClick={() => onHide(item.id)}>隱藏</button></>}
    </div>
  </article>;
}

function CatalogSection({ type, items: latest, usage, onAdd, onEdit, onHide, onRestore, onDelete, onMove }) {
  const [name, setName] = useState('');
  const [investment, setInvestment] = useState(false);
  const [statsTag, setStatsTag] = useState(defaultStatsTag);
  const [sortingId, setSortingId] = useState(null);
  const [items, isMoving] = useMovingRows(latest);
  const active = items.filter(item => !item.hidden);
  const hidden = items.filter(item => item.hidden);
  const submit = async event => {
    event.preventDefault();
    if (await onAdd(name, investment, statsTag)) { setName(''); setInvestment(false); setStatsTag(defaultStatsTag); }
  };
  const noun = type === 'account' ? '帳戶' : '分類';
  const itemCard = (item, peers) => {
    const index = peers.findIndex(peer => peer.id === item.id);
    return <ListRow key={item.id} moving={isMoving(item.id)}><CatalogItem item={item} type={type} usage={usage[item.name] || 0} sorting={sortingId === item.id} canMoveUp={index > 0} canMoveDown={index < peers.length - 1} onStartSort={setSortingId} onEndSort={() => setSortingId(null)} onMove={onMove} onEdit={item => onEdit(type, item)} onHide={onHide} onRestore={onRestore} onDelete={onDelete} /></ListRow>;
  };
  return <section className="settings-section" aria-labelledby={`${type}-settings-title`}>
    <div className="settings-section-heading"><div><h3 id={`${type}-settings-title`}>{noun}管理</h3><p>共 {active.length} 個使用中{hidden.length ? `，${hidden.length} 個已隱藏` : ''} · 長按項目可調整順序</p></div></div>
    <form className="catalog-add" onSubmit={submit}>
      <label><span>新增{noun}</span><input value={name} onChange={event => setName(event.target.value)} placeholder={`輸入${noun}名稱`} maxLength="24" required /></label>
      {type === 'category' && <label className="new-investment"><input type="checkbox" checked={investment} onChange={event => setInvestment(event.target.checked)} /><span>在統計中顯示</span></label>}
      <button className="primary">新增</button>
      {type === 'category' && investment && <label className="stats-tag-field"><span>統計標籤文字</span><input value={statsTag} onChange={event => setStatsTag(event.target.value)} maxLength="6" placeholder={defaultStatsTag} /></label>}
    </form>
    <div className="catalog-list" aria-label={`使用中的${noun}`}>{active.map(item => itemCard(item, active))}</div>
    {hidden.length > 0 && <details className="hidden-catalog"><summary>已隱藏的{noun} <span>{hidden.length}</span></summary><div className="catalog-list">{hidden.map(item => itemCard(item, hidden))}</div></details>}
  </section>;
}

function CatalogEditor({ editor, draft, investment, statsTag, onDraftChange, onInvestmentChange, onStatsTagChange, onCancel, onSave }) {
  const noun = editor.type === 'account' ? '帳戶' : '分類';
  return <div className="catalog-edit-layer" onMouseDown={event => { if (event.target === event.currentTarget) onCancel(); }}>
    <section className="catalog-edit-panel" role="dialog" aria-modal="true" aria-labelledby="catalog-edit-title">
      <header><div><small>帳本結構</small><h3 id="catalog-edit-title">編輯{noun}</h3></div><button type="button" onClick={onCancel} aria-label="關閉編輯">×</button></header>
      <p>目前名稱 <strong>{editor.item.name}</strong></p>
      <form onSubmit={onSave}>
        <label><span>新的{noun}名稱</span><input value={draft} onChange={event => onDraftChange(event.target.value)} maxLength="24" required autoFocus /></label>
        {editor.type === 'category' && <label className="edit-investment"><input type="checkbox" checked={investment} onChange={event => onInvestmentChange(event.target.checked)} /><span>在統計中顯示</span></label>}
        {editor.type === 'category' && investment && <label className="stats-tag-field"><span>統計標籤文字</span><input value={statsTag} onChange={event => onStatsTagChange(event.target.value)} maxLength="6" placeholder={defaultStatsTag} /></label>}
        <div className="catalog-edit-actions"><button type="button" onClick={onCancel}>取消</button><button className="primary">儲存變更</button></div>
      </form>
    </section>
  </div>;
}

function HomeSection({ metrics: latest, onToggle, onMove }) {
  const [metrics, isMoving] = useMovingRows(latest);
  const selected = metrics.map(findHomeMetric).filter(Boolean);
  const available = homeMetricDefinitions.filter(item => !metrics.includes(item.id));
  return <section className="settings-section home-settings" aria-labelledby="home-settings-title">
    <div className="settings-section-heading"><div><h3 id="home-settings-title">首頁資料</h3><p>選擇總計餘額卡片要顯示哪幾項，由上到下依序排列 · 最多 {maxHomeMetrics} 項</p></div></div>
    <div className="catalog-list" aria-label="首頁顯示的資料">
      {selected.map((item, index) => <ListRow key={item.id} moving={isMoving(item.id)}><article className="catalog-item">
        <div className="catalog-copy"><strong>{item.label}</strong><small>第 {index + 1} 行 · {item.scopeLabel}期間{item.kindLabel}</small></div>
        <div className="catalog-actions">
          <div className="catalog-order-controls">
            <button type="button" disabled={index === 0} onClick={() => onMove(item.id, -1)} aria-label={`上移${item.label}`}>上移</button>
            <button type="button" disabled={index === selected.length - 1} onClick={() => onMove(item.id, 1)} aria-label={`下移${item.label}`}>下移</button>
          </div>
          <button className="catalog-hide" type="button" onClick={() => onToggle(item.id)} aria-label={`移除${item.label}`}>移除</button>
        </div>
      </article></ListRow>)}
    </div>
    <details className="hidden-catalog metric-picker" open>
      <summary>可加入的資料 <span>{available.length}</span></summary>
      <div className="metric-choices">{available.map(item => <button type="button" key={item.id} onClick={() => onToggle(item.id)}>＋ {item.label}</button>)}</div>
    </details>
  </section>;
}

function UpdateCard({ updateReady, checking, onCheck }) {
  return <article className="settings-card">
    <div>
      <strong>應用程式更新</strong>
      <small>{updateReady
        ? '已下載新版本，套用後會重新載入。'
        : checking
          ? '正在向伺服器確認版本…'
          : '安裝後的版本不會自動換新，可在這裡手動檢查。'}</small>
    </div>
    <button className={updateReady ? 'primary' : undefined} disabled={checking} onClick={onCheck}>
      {updateReady ? '立即更新' : checking ? '檢查中…' : '檢查更新'}
    </button>
  </article>;
}

function InstallCard({ installer, onInstall }) {
  const { canInstall, installed, needsManualSteps } = installer;
  return <article className="settings-card">
    <div>
      <strong>安裝手機版</strong>
      <small>{installed
        ? '已安裝，目前正以獨立應用程式模式執行。'
        : needsManualSteps
          ? '在 Safari 點下方「分享」，選擇「加入主畫面」。'
          : canInstall
            ? '安裝後可離線記帳，開啟速度與原生 App 相同。'
            : '若沒有出現按鈕，可從瀏覽器選單選擇「安裝應用程式」或「加到主畫面」。'}</small>
    </div>
    {canInstall && <button className="primary" onClick={onInstall}>安裝應用程式</button>}
  </article>;
}

function SyncSection({ isEmpty, driveConfigured, autoSyncEnabled, syncInterval, onSyncIntervalChange, backgroundSyncState, onBackup, onRestoreFile, onSync, syncing, lastSynced, installer, onInstall, updateReady, checkingUpdate, onCheckUpdate }) {
  const syncDescription = {
    preparing: '正在準備背景同步…',
    syncing: '正在背景合併並備份…',
    synced: '背景同步已完成',
    'waiting-auth': '等待下次送出或手動同步以續權',
    offline: '目前離線；恢復連線後會再嘗試',
    error: '背景同步未完成，稍後會再嘗試',
  }[backgroundSyncState];
  const intervals = [['off', '不自動同步'], ['0', '每次送出後'], ['24', '每天'], ['168', '每週'], ['720', '每月']];
  const intervalLabel = (intervals.find(([value]) => value === syncInterval) || intervals[1])[1];
  return <section className="settings-section sync-settings" aria-labelledby="sync-settings-title">
    <div className="settings-section-heading"><div><h3 id="sync-settings-title">資料與同步</h3><p>{isEmpty ? '這台裝置尚無帳目，可從私密備份安全還原。' : 'IndexedDB 是主資料庫，Google Drive 保存私密備份。'}</p></div></div>
    <article className="settings-card"><div><strong>本機資料庫</strong><small>歷史帳目不包含在公開網站或 GitHub 原始碼中。</small></div>{isEmpty ? <label className="file-picker">從本機私密備份還原<input type="file" accept=".json,application/json" onChange={event => { const file = event.target.files?.[0]; if (file) onRestoreFile(file); event.target.value = ''; }} /></label> : <button onClick={onBackup}>下載安全備份</button>}</article>
    <article className="settings-card"><div><strong>Google Drive</strong><small><i className={driveConfigured ? 'online' : 'offline'}></i>{driveConfigured ? syncDescription || (autoSyncEnabled ? `自動同步：${intervalLabel}；週期到了會在下次開啟時請你登入 Google` : '登入同步後將自動備份新交易') : '尚未設定 Google OAuth Client ID'}</small></div><button className="primary" disabled={!driveConfigured || syncing} onClick={onSync}>{syncing ? '正在安全處理…' : isEmpty ? '登入並私密還原' : autoSyncEnabled ? '立即同步' : '登入並同步'}</button><label className="sync-interval"><span>自動同步週期</span><select value={syncInterval} onChange={event => onSyncIntervalChange(event.target.value)} disabled={!driveConfigured}>{intervals.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>{lastSynced && <small className="last-sync">上次同步：{new Date(lastSynced).toLocaleString('zh-TW')}</small>}</article>
    <InstallCard installer={installer} onInstall={onInstall} />
    <UpdateCard updateReady={updateReady} checking={checkingUpdate} onCheck={onCheckUpdate} />
  </section>;
}

export default function SettingsDialog(props) {
  const [editor, setEditor] = useState(null);
  const [draft, setDraft] = useState('');
  const [investmentDraft, setInvestmentDraft] = useState(false);
  const [statsTagDraft, setStatsTagDraft] = useState(defaultStatsTag);
  const sections = ['首頁', '帳戶', '分類', '資料'];
  const [page, setPage] = useState(props.isEmpty ? 3 : 1);
  const beginEdit = (type, item) => { startTransition(() => setEditor({ type, item })); setDraft(item.name); setInvestmentDraft(Boolean(item.investment)); setStatsTagDraft(item.statsTag || defaultStatsTag); };
  const closeEditor = () => startTransition(() => setEditor(null));
  const saveEditor = async event => {
    event.preventDefault();
    const saved = editor.type === 'account'
      ? await props.onRenameAccount(editor.item.id, draft)
      : await props.onUpdateCategory(editor.item.id, draft, investmentDraft, statsTagDraft);
    if (saved) closeEditor();
  };
  // The back gesture has to be able to close the editor before the settings.
  useEffect(() => {
    props.onEditorChange(editor ? () => closeEditor : null);
    return () => props.onEditorChange(null);
  }, [editor]);
  useEffect(() => {
    if (!editor) return undefined;
    const closeOnEscape = event => { if (event.key === 'Escape') closeEditor(); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [editor]);
  return <dialog open className="settings-dialog" aria-labelledby="settings-title">
    <div className="settings-shell" inert={editor ? true : undefined}>
      <header className="settings-header"><div className="settings-title"><GearIcon /><div><h2 id="settings-title">設定</h2><small>帳本結構與私密同步</small></div></div><button className="settings-close" onClick={props.onClose} aria-label="關閉">×</button></header>
      <nav className="settings-tabs" aria-label="設定分類">{sections.map((label, index) => <button className={page === index ? 'active' : ''} key={label} onClick={() => setPage(index)}>{label}</button>)}</nav>
      <div className="settings-body"><SwipePages index={page} onIndexChange={setPage} pages={[
        <HomeSection key="home" metrics={props.homeMetrics} onToggle={props.onToggleHomeMetric} onMove={props.onMoveHomeMetric} />,
        <CatalogSection key="accounts" type="account" items={props.catalog.accounts} usage={props.accountUsage} onAdd={props.onAddAccount} onEdit={beginEdit} onHide={props.onHideAccount} onRestore={props.onRestoreAccount} onDelete={props.onDeleteAccount} onMove={props.onMoveAccount} />,
        <Fragment key="categories"><article className="settings-card category-display-setting">
          <div><strong>分類項目顯示方式</strong><small>選擇新增交易時的分類樣式，方塊列可左右滑動。</small></div>
          <div className="category-display-options" role="group" aria-label="分類項目顯示方式">
            <button type="button" aria-pressed={props.categoryDisplay === 'default'} onClick={() => props.onCategoryDisplayChange('default')}>原本樣式</button>
            <button type="button" aria-pressed={props.categoryDisplay === 'tiles'} onClick={() => props.onCategoryDisplayChange('tiles')}>方塊列</button>
          </div>
        </article><CatalogSection type="category" items={props.catalog.categories} usage={props.categoryUsage} onAdd={props.onAddCategory} onEdit={beginEdit} onHide={props.onHideCategory} onRestore={props.onRestoreCategory} onDelete={props.onDeleteCategory} onMove={props.onMoveCategory} /></Fragment>,
        <SyncSection key="sync" {...props} />,
      ]} /></div>
    </div>
    {editor && <ViewTransition default="none" enter="layer-in" exit="layer-out"><CatalogEditor editor={editor} draft={draft} investment={investmentDraft} statsTag={statsTagDraft} onDraftChange={setDraft} onInvestmentChange={setInvestmentDraft} onStatsTagChange={setStatsTagDraft} onCancel={closeEditor} onSave={saveEditor} /></ViewTransition>}
  </dialog>;
}
