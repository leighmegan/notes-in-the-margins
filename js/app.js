// App shell: routing, lock screen, dashboard, browse, calendar, search, trash, settings, privacy cover.
import { CONFIG } from '../config.js';
import { db, requestPersistence } from './db.js';
import * as S from './store.js';
import * as B from './backup.js';
import * as C from './crypto.js';
import { readStandardNotes } from './snimport.js';
import { readKeep } from './keepimport.js';
import { icon } from './icons.js';
import { openEditor, entryMenu } from './editor.js';
import { esc, h, sheet, confirmDialog, choiceDialog, promptDialog, toast, fmtDate, plainText, nativeUI } from './ui.js';

const app = document.getElementById('app');
let editorApi = null;
let browseMode = 'calendar';
let browseFilter = 'all';
let calMonth = new Date(); calMonth.setDate(1);
let calDay = null;
let calView = 'month'; // 'year' shows all twelve months; tap one to zoom in
let searchState = { q: '', type: 'all', year: 'all' };

// ---------- theme from config ----------
(function applyTheme() {
  const css = (o) => Object.entries(o).map(([k, v]) => `--${k}:${v};`).join('');
  const st = document.createElement('style');
  st.textContent = `:root{${css(CONFIG.colors.light)}--fs-t:${CONFIG.fontSizes.title};--fs-h:${CONFIG.fontSizes.heading};--fs-sh:${CONFIG.fontSizes.subheading};--fs-b:${CONFIG.fontSizes.body};--bullet:${JSON.stringify(CONFIG.bulletMarker)}}
    @media (prefers-color-scheme: dark){:root{${css(CONFIG.colors.dark)}}}`;
  document.head.appendChild(st);
  document.title = CONFIG.appName;
})();

// Default spacing (Settings) as CSS variables; per-paragraph choices override them.
function applySpacingDefaults() {
  const st = S.state.settings;
  const r = document.documentElement.style;
  r.setProperty('--lh', st.lineSpacing || CONFIG.defaultLineSpacing);
  r.setProperty('--ps', (CONFIG.paragraphSpacingRem[st.paragraphSpacing || CONFIG.defaultParagraphSpacing]) + 'rem');
}
S.onChange((what) => { if (what === 'unlock' || what === 'settings') applySpacingDefaults(); });

// ---------- routing ----------
const go = (path) => { if (location.hash !== '#' + path) location.hash = path; else route(); };
window.addEventListener('hashchange', () => route());

async function route() {
  if (!S.isUnlocked()) return renderLock();
  if (editorApi && !location.hash.startsWith('#/entry/')) { await editorApi.flushAndLeave(); editorApi = null; }
  const [, view, arg] = (location.hash.slice(1) || '/').split('/');
  switch (view) {
    case 'entry': return renderEntry(arg);
    case 'browse': return renderBrowse();
    case 'search': return renderSearch();
    case 'trash': return renderTrash();
    case 'settings': return renderSettings();
    case 'templates': return renderTemplates();
    case 'collections': return renderCollections();
    case 'open': case 'checklists': return renderChecklists();
    case 'collection': return renderCollection(arg);
    default: return renderDashboard();
  }
}

// Re-render list views when data changes (not the editor, which manages itself).
let rerenderTimer;
S.onChange((what) => {
  if (what === 'lock') return;
  if (location.hash.startsWith('#/entry/')) return;
  clearTimeout(rerenderTimer);
  rerenderTimer = setTimeout(() => { if (S.isUnlocked() && !location.hash.startsWith('#/entry/')) route(); }, 60);
});

// ---------- shell ----------
function shell(active, title, content) {
  app.innerHTML = `
  <div class="screen">
    <header class="topbar"><h1 class="app-title">${esc(title)}</h1><div class="grow"></div>
      <button class="iconbtn" data-a="cover" aria-label="Privacy cover">${icon('eyeOff')}</button>
      <a class="iconbtn ${active === '/settings' ? 'on' : ''}" href="#/settings" aria-label="Settings">${icon('settings')}</a></header>
    <div class="banner-slot"></div>
    <main class="content">${content}</main>
    <nav class="tabbar">
      ${[['/', 'home', 'Home'], ['/browse', 'calendar', 'Browse'], ['/checklists', 'checklist', 'Checklists'], ['/collections', 'folder', 'Collections'], ['/search', 'search', 'Search']]
        .map(([p, ic, l]) => `<a href="#${p}" class="tab ${active === p ? 'on' : ''}">${icon(ic, 22)}<span>${l}</span></a>`).join('')}
    </nav>
  </div>`;
  app.querySelector('[data-a=cover]').onclick = () => showCover();
  if (active !== '/settings') backupBanner(app.querySelector('.banner-slot'));
}

// Kept in memory so the banner draws in the same frame as the page (no jump when it appears).
let lastBackupAt = null;
async function refreshBackupInfo() { lastBackupAt = await db.meta.get('lastBackupAt'); }
S.onChange((what) => { if (what === 'unlock') { refreshBackupInfo(); addStarterTemplates(); } });

// Two starter templates, added once. Delete them in Settings → Templates if they don't fit.
async function addStarterTemplates() {
  // v2.2.1 added a Brain dump template that wasn't the right one: take it back out once.
  if (S.state.settings.brainDumpTemplate && !S.state.settings.brainDumpRemoved) {
    for (const t of [...S.state.templates.values()]) if (t.name === 'Brain dump' && t.body.startsWith('<h3>What needs to be done?</h3>')) await S.deleteTemplate(t.id);
    S.state.settings.brainDumpRemoved = true;
    await S.saveSettings();
  }
  // Mood review: a quick check-in for when you feel off and can't tell why.
  const MOOD_REVIEW = '<p>Meals: </p><p>Water: </p><p>Sleep: </p><p>Caffeine: </p><p>Movement: </p><p>Outside: </p><p>People: </p><p>Body: </p>'
    + '<h3>Done today</h3><ul><li><br></li></ul>'
    + '<h3>Irritating me</h3><ul><li><br></li></ul>'
    + '<h3>Good today</h3><ul><li><br></li></ul>'
    + '<p>Need: </p>';
  if (S.state.settings.moodReviewTemplate && !S.state.settings.moodReviewV2) {
    // Add the new lines to the existing template, unless it's been edited.
    const t = [...S.state.templates.values()].find((x) => x.name === 'Mood review');
    if (t && t.body.startsWith('<p>Meals: </p><p>Water: </p><p>Sleep: </p><h3>')) { t.body = MOOD_REVIEW; await S.saveTemplate(t); }
    S.state.settings.moodReviewV2 = true;
    await S.saveSettings();
  }
  if (!S.state.settings.moodReviewTemplate) {
    S.state.settings.moodReviewV2 = true;
    S.state.settings.moodReviewTemplate = true;
    await S.saveSettings();
    await S.saveTemplate({ id: S.uid(), kind: 'template', name: 'Mood review', type: 'journal', createdAt: S.nowISO(),
      body: MOOD_REVIEW });
  }
  // Class log, reworked to match how classes actually go. Updates an unedited copy once.
  const CLASS_LOG = '<p>Gym: InShape Ladies Fitness</p><p>Class: </p><p>Instructor: </p>'
    + ['Moves', 'Sequence', 'Song', 'Ideas', 'Areas to Improve', 'Areas of Confidence'].map((h) => `<h3>${h}</h3><ul><li><br></li></ul>`).join('');
  if (S.state.settings.starterTemplates && !S.state.settings.classLogV2) {
    const t = [...S.state.templates.values()].find((x) => x.name === 'Class log');
    if (t && t.body.startsWith('<h3>Class</h3><p>Style and instructor: </p>')) { t.body = CLASS_LOG; await S.saveTemplate(t); }
    S.state.settings.classLogV2 = true;
    await S.saveSettings();
  }
  if (S.state.settings.starterTemplates) return;
  S.state.settings.classLogV2 = true;
  S.state.settings.starterTemplates = true;
  await S.saveSettings();
  const t = (name, type, body) => S.saveTemplate({ id: S.uid(), kind: 'template', name, type, body, createdAt: S.nowISO() });
  await t('Class log', 'journal', CLASS_LOG);
  await t('House project log', 'journal', '<h3>Project</h3><p><br></p><h3>Done today</h3><ul class="checklist"><li><br></li></ul><h3>Cost</h3><p>Materials: $ · Labor: $</p><h3>Problems or surprises</h3><p><br></p><h3>Next steps</h3><ul class="checklist"><li><br></li></ul>');
}

function backupBanner(slot) {
  if (isIOS && !isStandalone) {
    slot.innerHTML = `<div class="banner">You’re in the Safari copy. The Home Screen app has its own separate journal. To move entries there, use Back up now here, then Restore in the Home Screen app.</div>`;
    return;
  }
  const last = lastBackupAt;
  const has = S.liveEntries().length > 0;
  const days = last ? (Date.now() - Date.parse(last)) / 864e5 : Infinity;
  if (!has || days < CONFIG.backupReminderDays) return;
  slot.innerHTML = `<a class="banner" href="#/settings">${last ? `Last backup was ${Math.floor(days)} days ago.` : 'No backup yet.'} Back up in Settings.</a>`;
}

function row(e, { q } = {}) {
  const text = plainText(e.body);
  let snippet = text.slice(0, 110);
  if (q) {
    const i = text.toLowerCase().indexOf(q.toLowerCase());
    if (i > 40) snippet = '…' + text.slice(i - 35, i + 80);
  }
  const mark = (s) => (q ? esc(s).replace(new RegExp(escRe(esc(q)), 'gi'), (m) => `<mark>${m}</mark>`) : esc(s));
  const open = e.type === 'checklist' ? checklistCounts(e.body) : null;
  return `<a class="row-item" href="#/entry/${e.id}">
    <span class="ri-icon">${icon(e.type === 'checklist' ? 'checklist' : 'journal', 18)}</span>
    <span class="ri-main"><span class="ri-title">${mark(e.title || 'Untitled')}${e.pinned ? ` <span class="faint">${icon('pin', 13)}</span>` : ''}${e.reusable ? ' <span class="tag">Reusable</span>' : ''}</span>
      <span class="ri-sub small soft">${esc(fmtDate(e.createdAt, { month: 'short', day: 'numeric', year: 'numeric' }))} · ${esc(S.timeLabel(e.createdAt))}${open ? ` · ${open.done}/${open.total} done` : ''}</span>
      ${snippet ? `<span class="ri-snip small">${mark(snippet)}</span>` : ''}</span></a>`;
}
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function checklistCounts(html) {
  const d = document.createElement('div'); d.innerHTML = html;
  const items = [...d.querySelectorAll('ul.checklist li')].filter((li) => li.textContent.trim());
  return { total: items.length, done: items.filter((li) => li.hasAttribute('data-checked')).length };
}

// ---------- lock / setup ----------
async function renderLock() {
  const setUp = await S.isSetUp();
  if (!setUp) return renderSetup();
  const pk = await S.passkeyInfo();
  app.innerHTML = `
  <div class="lock">
    <div class="lock-card">
      <h1 class="brand">${esc(CONFIG.appName)}</h1>
      ${pk?.canUnlock ? `<button class="btn primary wide" data-a="faceid">${icon('lock')} Unlock with Face ID</button><p class="or small soft">or</p>` : ''}
      <form class="stack" autocomplete="on">
        <input type="text" name="username" value="margins" autocomplete="username" hidden>
        <label class="lbl" for="pp">Passphrase</label>
        <input id="pp" class="input" type="password" name="password" autocomplete="current-password" required>
        <p class="err small" hidden></p>
        <button class="btn ${pk?.canUnlock ? '' : 'primary'} wide">Unlock</button>
      </form>
    </div>
  </div>`;
  const err = app.querySelector('.err');
  app.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button'); btn.disabled = true; btn.textContent = 'Unlocking…';
    try { await S.unlockWithPassphrase(app.querySelector('#pp').value); afterUnlock(); }
    catch (x) { err.hidden = false; err.textContent = x.message; btn.disabled = false; btn.textContent = 'Unlock'; }
  };
  app.querySelector('[data-a=faceid]')?.addEventListener('click', async () => {
    nativeUI.expect();
    try { await S.unlockWithPasskey(pk); afterUnlock(); }
    catch (x) { err.hidden = false; err.textContent = x.message || 'Face ID didn’t work. Use the passphrase.'; }
  });
  if (!pk?.canUnlock) setTimeout(() => app.querySelector('#pp')?.focus(), 100);
}

// iPhone keeps a Home Screen app's storage separate from Safari's, so setup happens in the Home Screen app.
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let setupInSafariAnyway = false;

function renderInstall() {
  app.innerHTML = `
  <div class="lock">
    <div class="lock-card">
      <h1 class="brand">${esc(CONFIG.appName)}</h1>
      <p>Add this to your Home Screen first, then set it up there.</p>
      <ol class="steps soft">
        <li>Tap the <b>Share</b> button in Safari.</li>
        <li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>
        <li>Open <b>${esc(CONFIG.shortName)}</b> from your Home Screen.</li>
      </ol>
      <p class="small soft">The Home Screen app keeps its own storage, separate from Safari. A journal set up here in Safari won’t appear there.</p>
      <button class="btn wide" data-a="anyway">Use it in Safari instead</button>
    </div>
  </div>`;
  app.querySelector('[data-a=anyway]').onclick = () => { setupInSafariAnyway = true; renderSetup(); };
}

function renderSetup() {
  if (isIOS && !isStandalone && !setupInSafariAnyway) return renderInstall();
  app.innerHTML = `
  <div class="lock">
    <div class="lock-card">
      <h1 class="brand">${esc(CONFIG.appName)}</h1>
      <p class="soft">Everything stays on this device, encrypted with one passphrase. Save it in Bitwarden. If it's lost, nobody can recover your entries.</p>
      <form class="stack" data-f="new" autocomplete="on">
        <input type="text" name="username" value="margins" autocomplete="username" hidden>
        <label class="lbl" for="p1">Create a passphrase</label>
        <input id="p1" class="input" type="password" name="new-password" autocomplete="new-password" minlength="8" required>
        <label class="lbl" for="p2">Type it again</label>
        <input id="p2" class="input" type="password" autocomplete="new-password" required>
        <p class="err small" hidden></p>
        <button class="btn primary wide">Create journal</button>
      </form>
      <div class="divider"><span class="small soft">Already using it on another device?</span></div>
      <button class="btn wide" data-a="restore">${icon('upload')} Restore from a backup or sync file</button>
    </div>
  </div>`;
  const err = app.querySelector('.err');
  app.querySelector('[data-f=new]').onsubmit = async (e) => {
    e.preventDefault();
    const a = app.querySelector('#p1').value, b = app.querySelector('#p2').value;
    if (a !== b) { err.hidden = false; err.textContent = 'The two passphrases don’t match.'; return; }
    if (a.length < 8) { err.hidden = false; err.textContent = 'Use at least 8 characters.'; return; }
    await S.createJournal(a);
    afterUnlock(true);
  };
  app.querySelector('[data-a=restore]').onclick = () => pickFile(async (file) => {
    try {
      const res = await B.openBackup(file, askBackupPassphrase, { useCurrentKey: false });
      await S.adoptMasterKey(res.key, res.passphrase);
      await B.replaceAll(res.payload);
      await db.meta.set('lastSyncAt', new Date().toISOString());
      await db.meta.set('lastBackupAt', res.payload.exportedAt);
      await S.lock(); await S.unlockWithPassphrase(res.passphrase);
      toast(`Restored ${res.payload.entries.length} entries`);
      afterUnlock(true);
    } catch (x) { if (x.message !== 'Import cancelled') toast(x.message); }
  });
}

const askBackupPassphrase = () => promptDialog('Backup passphrase', { label: 'Enter the passphrase this backup was made with.', type: 'password', ok: 'Open', autocomplete: 'current-password' });

async function afterUnlock(first = false) {
  requestPersistence();
  go('/');
  if (first) setTimeout(() => toast('Tip: turn on Face ID in Settings'), 800);
}

function pickFile(cb, accept = `.${CONFIG.backupExtension},.zip,application/octet-stream,application/zip`) {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = accept;
  inp.onchange = () => inp.files[0] && cb(inp.files[0]);
  nativeUI.expect();
  inp.click();
}

// ---------- dashboard ----------
function renderDashboard() {
  const pinned = S.liveEntries().filter((e) => e.pinned).sort(S.byNewest);
  // Recent = most recently edited, so an older entry you just reopened comes back to the front.
  const pinnedCols = S.sortedCollections().filter((c) => c.pinned);
  const byEdit = (a, b) => (a.updatedAt < b.updatedAt ? 1 : -1);
  const recent = S.liveEntries().filter((e) => e.type === 'journal').sort(byEdit).slice(0, CONFIG.recentCount);
  const recentLists = S.liveEntries().filter((e) => e.type === 'checklist').sort(byEdit).slice(0, CONFIG.recentCount);
  const otd = onThisDay();
  shell('/', CONFIG.appName, `
    <div class="cards2">
      <button class="bigcard" data-new="journal">${icon('journal', 28)}<span>New Entry</span></button>
      <button class="bigcard" data-new="checklist">${icon('checklist', 28)}<span>New Checklist</span></button>
    </div>
    ${pinnedCols.length ? `<div class="colrow">${pinnedCols.map((c) => `<a class="colchip" href="#/collection/${c.id}">${collIcon(c, 16)}<span>${esc(c.name)}</span></a>`).join('')}</div>` : ''}
    <div class="quiet-lines">
      ${otd.all.length ? `<button class="quiet" data-a="otd" aria-expanded="${otdOpen}">${icon('restore', 16)}<span class="grow">On this day: ${otd.shown.length ? `${otd.shown.length} entr${otd.shown.length === 1 ? 'y' : 'ies'} from past years` : 'only hidden entries'}</span>${icon(otdOpen ? 'chevL' : 'chevR', 16)}</button>
        ${otdOpen ? otdPanel(otd) : ''}` : ''}
    </div>
    ${recent.length ? `<h2 class="sec">Recent entries</h2><div class="hscroll">${recent.map(recentCard).join('')}</div>` : ''}
    ${recentLists.length ? `<h2 class="sec">Recent checklists</h2><div class="hscroll">${recentLists.map(recentCard).join('')}</div>` : ''}
    ${pinned.length ? `<h2 class="sec">Pinned</h2><div class="list">${pinned.map((e) => row(e)).join('')}</div>` : ''}
  `);
  app.querySelectorAll('[data-new]').forEach((b) => (b.onclick = async () => {
    const e = S.newEntry(b.dataset.new);
    await S.saveEntry(e, { touch: false });
    go('/entry/' + e.id);
  }));
  app.querySelector('[data-a=otd]')?.addEventListener('click', () => { otdOpen = !otdOpen; if (!otdOpen) otdPeek = false; renderDashboard(); });
  app.querySelector('[data-a=peek]')?.addEventListener('click', () => { otdPeek = !otdPeek; renderDashboard(); });
  app.querySelectorAll('[data-unhide]').forEach((b) => (b.onclick = async (ev) => {
    ev.preventDefault();
    const e = S.state.entries.get(b.dataset.unhide);
    e.hiddenFromOnThisDay = false; await S.saveEntry(e, { touch: false });
    toast('Showing in On This Day', { label: 'Undo', run: async () => { e.hiddenFromOnThisDay = true; await S.saveEntry(e, { touch: false }); } });
  }));
}

// ---------- On This Day ----------
// Entries from today's month and day in earlier years. Collapsed until tapped; hidden ones
// stay out unless you peek, and peeking changes nothing.
let otdOpen = false, otdPeek = false;
function onThisDay() {
  const now = new Date();
  const all = S.liveEntries().filter((e) => {
    const d = new Date(e.createdAt);
    return d.getMonth() === now.getMonth() && d.getDate() === now.getDate() && d.getFullYear() < now.getFullYear();
  }).sort(S.byNewest);
  return { all, shown: all.filter((e) => !e.hiddenFromOnThisDay), hidden: all.filter((e) => e.hiddenFromOnThisDay) };
}
function otdPanel(otd) {
  const yearsAgo = (e) => { const n = new Date().getFullYear() - new Date(e.createdAt).getFullYear(); return `${n} year${n === 1 ? '' : 's'} ago`; };
  return `<div class="otd">
    ${otd.shown.length ? `<div class="list">${otd.shown.map((e) => row(e).replace('<span class="ri-sub small soft">', `<span class="ri-sub small soft">${yearsAgo(e)} · `)).join('')}</div>` : ''}
    ${otd.hidden.length ? `<button class="btn small" data-a="peek">${icon(otdPeek ? 'eyeOff' : 'eye', 14)} ${otdPeek ? 'Stop peeking' : `Peek at ${otd.hidden.length} hidden`}</button>
      ${otdPeek ? `<div class="list peeked">${otd.hidden.map((e) => `<div class="peek-row">${row(e)}<button class="btn small" data-unhide="${e.id}">Unhide</button></div>`).join('')}</div>` : ''}` : ''}
  </div>`;
}

// ---------- Open Items ----------
// Every unchecked checklist item, grouped under its entry (newest entry first).
function openItems() {
  const groups = [];
  for (const e of S.liveEntries().sort(S.byNewest)) {
    if (!e.body.includes('checklist')) continue;
    const d = document.createElement('div'); d.innerHTML = e.body;
    const all = [...d.querySelectorAll('ul.checklist li')];
    const items = [];
    all.forEach((li, idx) => {
      if (li.hasAttribute('data-checked')) return;
      const own = [...li.childNodes].filter((n) => !(n.nodeType === 1 && /^(UL|OL)$/.test(n.tagName))).map((n) => n.textContent).join('').trim();
      if (own) items.push({ idx, text: own, depth: (() => { let k = 0, p = li.parentElement; while (p && p !== d) { if (p.tagName === 'LI') k++; p = p.parentElement; } return k; })() });
    });
    if (items.length) groups.push({ entry: e, items });
  }
  return groups;
}
async function setItemChecked(entry, idx, checked) {
  const d = document.createElement('div'); d.innerHTML = entry.body;
  const li = d.querySelectorAll('ul.checklist li')[idx];
  if (!li) return;
  if (checked) li.setAttribute('data-checked', ''); else li.removeAttribute('data-checked');
  entry.body = d.innerHTML;
  await S.saveEntry(entry);
}
// Checklists tab: open items first (newest list first, grouped by list), then every checklist.
function renderChecklists() {
  const groups = openItems().sort((a, b) => (a.entry.updatedAt < b.entry.updatedAt ? 1 : -1));
  const lists = S.liveEntries().filter((e) => e.type === 'checklist').sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  const reusable = lists.filter((e) => e.reusable), oneTime = lists.filter((e) => !e.reusable);
  shell('/checklists', 'Checklists', `
    <button class="btn wide newcol" data-new="checklist">${icon('plus')} New checklist</button>
    <h2 class="sec">Open items</h2>
    ${groups.length ? groups.map((g) => `<section class="og">
      <a class="og-title" href="#/entry/${g.entry.id}">${icon(g.entry.type === 'checklist' ? 'checklist' : 'journal', 16)}<span>${esc(g.entry.title || 'Untitled')}</span>${g.entry.reusable ? '<span class="tag">Reusable</span>' : ''}</a>
      <div class="list">${g.items.map((it) => `<label class="oi" style="padding-left:${0.9 + it.depth * 1.4}rem"><input type="checkbox" data-e="${g.entry.id}" data-i="${it.idx}"><span>${esc(it.text)}</span></label>`).join('')}</div>
    </section>`).join('') : '<p class="empty soft">Everything is checked off.</p>'}
    ${reusable.length ? `<h2 class="sec">Reusable lists</h2><div class="list">${reusable.map((e) => row(e)).join('')}</div>` : ''}
    ${oneTime.length ? `<h2 class="sec">All checklists</h2><div class="list">${oneTime.map((e) => row(e)).join('')}</div>` : ''}`);
  app.querySelector('[data-new]').onclick = async () => { const e = S.newEntry('checklist'); await S.saveEntry(e, { touch: false }); go('/entry/' + e.id); };
  app.querySelectorAll('.oi input').forEach((cb) => (cb.onchange = async () => {
    const e = S.state.entries.get(cb.dataset.e), i = +cb.dataset.i;
    cb.closest('.oi').classList.add('done');
    await setItemChecked(e, i, true);
    toast('Checked off', { label: 'Undo', run: async () => { await setItemChecked(e, i, false); } });
  }));
}

function recentCard(e) {
  const counts = e.type === 'checklist' ? checklistCounts(e.body) : null;
  const sub = counts ? `${counts.done}/${counts.total} done` : plainText(e.body).slice(0, 80);
  return `<a class="rcard" href="#/entry/${e.id}">
    <span class="rc-top">${icon(e.type === 'checklist' ? 'checklist' : 'journal', 16)}${e.pinned ? icon('pin', 13) : ''}</span>
    <span class="rc-title">${esc(e.title || 'Untitled')}</span>
    <span class="rc-snip small">${esc(sub)}</span>
    <span class="rc-date small faint">${esc(fmtDate(e.updatedAt, { month: 'short', day: 'numeric' }))} · ${esc(S.timeLabel(e.createdAt))}</span>
  </a>`;
}

// ---------- entry ----------
let editorId = null;
function renderEntry(id) {
  if (editorApi && editorId === id) return; // already open
  editorId = id;
  const entry = S.state.entries.get(id);
  if (!entry) { toast('That entry no longer exists'); return go('/'); }
  app.innerHTML = '';
  editorApi = openEditor(app, entry, {
    onBack: () => { editorApi = null; history.length > 1 ? history.back() : go('/'); },
    onMenu: (e, api) => entryMenu(e, api, menuHandlers),
    onCollections: (e, api) => entryCollections(e, api),
    onOpenEntry: async (id) => {
      if (!S.state.entries.get(id) || S.state.entries.get(id).deletedAt) return toast('That entry is in Trash or was deleted');
      if (editorApi) { await editorApi.flushAndLeave(); editorApi = null; }
      go('/entry/' + id);
    },
  });
  const coverBtn = h(`<button class="iconbtn" aria-label="Privacy cover">${icon('eyeOff')}</button>`);
  coverBtn.onclick = () => showCover();
  app.querySelector('.topbar .saved').after(coverBtn);
}

const menuHandlers = {
  collections(e, api) { entryCollections(e, api); },
  async pin(e, api) { e.pinned = !e.pinned; await S.saveEntry(e); api.refresh(); toast(e.pinned ? 'Pinned' : 'Unpinned'); },
  async hideOTD(e) { e.hiddenFromOnThisDay = !e.hiddenFromOnThisDay; await S.saveEntry(e); toast(e.hiddenFromOnThisDay ? 'Hidden from On This Day' : 'Showing in On This Day'); },
  async insertTemplate(e, api) {
    const list = [...S.state.templates.values()].sort((a, b) => a.name.localeCompare(b.name));
    if (!list.length) return toast('No templates yet. Use “Save as template” on any entry.');
    const id = await sheet('Insert template', (body, close) => {
      body.innerHTML = `<div class="menu">${list.map((t) => `<button class="menu-item" data-id="${t.id}">${icon('template')}<span>${esc(t.name)}</span></button>`).join('')}</div>`;
      body.querySelectorAll('[data-id]').forEach((b) => (b.onclick = () => close(b.dataset.id)));
    });
    if (id) api.insertTemplate(S.state.templates.get(id));
  },
  async saveTemplate(e) {
    const name = (await promptDialog('Save as template', { label: 'Template name', value: e.title, ok: 'Save' }))?.trim();
    if (!name) return;
    const d = document.createElement('div'); d.innerHTML = e.body;
    d.querySelectorAll('li[data-checked]').forEach((li) => li.removeAttribute('data-checked'));
    await S.saveTemplate({ id: S.uid(), kind: 'template', name, type: e.type, body: d.innerHTML, sourceEntryId: e.id, createdAt: S.nowISO() });
    toast('Template saved');
  },
  async duplicate(e) {
    const d = document.createElement('div'); d.innerHTML = e.body;
    if (e.type === 'checklist') d.querySelectorAll('li[data-checked]').forEach((li) => li.removeAttribute('data-checked'));
    const copy = S.newEntry(e.type, { title: e.title ? `${e.title} (copy)` : '', body: d.innerHTML, reusable: e.reusable });
    await S.saveEntry(copy, { touch: false });
    if (editorApi) { await editorApi.flushAndLeave(); editorApi = null; }
    go('/entry/' + copy.id); toast('Duplicated');
  },
  uncheck(e, api) { api.uncheckAll(); },
  async trash(e) {
    await S.trashEntry(e.id);
    editorApi = null;
    go('/');
    toast('Moved to Trash', { label: 'Undo', run: async () => { await S.restoreEntry(e.id); toast('Restored'); } });
  },
};

// ---------- browse ----------
function renderBrowse() {
  const all = S.liveEntries().filter((e) => browseFilter === 'all' || e.type === browseFilter).sort(S.byNewest);
  const top = `
    <div class="seg">${[['calendar', 'Calendar'], ['list', 'List'], ['patterns', 'Patterns']].map(([m, l]) => `<button class="${browseMode === m ? 'on' : ''}" data-m="${m}">${l}</button>`).join('')}</div>
    <div class="chips filter">${[['all', 'All'], ['journal', 'Entries'], ['checklist', 'Checklists']].map(([k, l]) =>
      `<button class="chip pick ${browseFilter === k ? 'on' : ''}" data-f="${k}">${l}</button>`).join('')}</div>`;
  if (browseMode === 'patterns') return renderPatterns();
  shell('/browse', 'Browse', top + (browseMode === 'list' ? listView(all) : '<div class="cal-wrap"></div>'));
  app.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => { browseMode = b.dataset.m; renderBrowse(); }));
  app.querySelectorAll('[data-f]').forEach((b) => (b.onclick = () => { browseFilter = b.dataset.f; renderBrowse(); }));
  if (browseMode === 'list') {
    const jump = app.querySelector('#jump');
    jump?.addEventListener('change', () => {
      const t = app.querySelector(`[data-ym="${jump.value}"]`);
      if (t) { t.closest('details')?.setAttribute('open', ''); t.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      else toast('No entries that month');
    });
  } else drawCalendar(all);
}

// Changes redraw only the calendar, not the whole screen, so nothing jumps.
function drawCalendar(all, zoom = '') {
  const wrap = app.querySelector('.cal-wrap'); if (!wrap) return;
  wrap.innerHTML = calView === 'year' ? yearView(all) : calendarView(all);
  if (zoom) { wrap.classList.remove('zoom-in', 'zoom-out'); void wrap.offsetWidth; wrap.classList.add(zoom); }
  const redraw = (z) => drawCalendar(all, z);
  const shift = (n) => {
    if (calView === 'year') calMonth.setFullYear(calMonth.getFullYear() + n);
    else { calMonth.setMonth(calMonth.getMonth() + n); calDay = null; }
    redraw();
  };
  wrap.querySelector('[data-a=prev]').onclick = () => shift(-1);
  wrap.querySelector('[data-a=next]').onclick = () => shift(1);
  wrap.querySelector('[data-a=today]').onclick = () => {
    calMonth = new Date(); calMonth.setDate(1);
    if (calView === 'month') calDay = localDay(new Date());
    redraw();
  };
  wrap.querySelector('[data-a=year]')?.addEventListener('click', () => { calView = 'year'; calDay = null; redraw('zoom-out'); });
  wrap.querySelectorAll('[data-month]').forEach((b) => (b.onclick = () => {
    calMonth = new Date(calMonth.getFullYear(), +b.dataset.month, 1); calView = 'month'; calDay = null; redraw('zoom-in');
  }));
  wrap.querySelectorAll('[data-day]').forEach((b) => (b.onclick = () => { calDay = calDay === b.dataset.day ? null : b.dataset.day; redraw(); }));
  // Swipe left/right to change months (or years in the year view).
  const grid = wrap.querySelector('.cal-grid, .year-grid');
  let x0 = null, y0 = null;
  grid.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  grid.addEventListener('touchend', (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    x0 = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) shift(dx < 0 ? 1 : -1);
  });
}

// Twelve small months. One dot under any day that has something.
function yearView(all) {
  const y = calMonth.getFullYear();
  const has = new Set(all.filter((e) => new Date(e.createdAt).getFullYear() === y).map((e) => localDay(new Date(e.createdAt))));
  const today = localDay(new Date());
  const months = [];
  for (let m = 0; m < 12; m++) {
    const first = new Date(y, m, 1).getDay(), days = new Date(y, m + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < first; i++) cells.push('<span></span>');
    for (let d = 1; d <= days; d++) {
      const k = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push(`<span class="md ${k === today ? 'today' : ''}">${d}${has.has(k) ? '<b></b>' : ''}</span>`);
    }
    const isNow = y === new Date().getFullYear() && m === new Date().getMonth();
    months.push(`<button class="mini ${isNow ? 'now' : ''}" data-month="${m}" aria-label="${new Date(y, m, 1).toLocaleDateString(undefined, { month: 'long' })}">
      <span class="mini-name">${new Date(y, m, 1).toLocaleDateString(undefined, { month: 'short' })}</span>
      <span class="mini-grid">${cells.join('')}</span></button>`);
  }
  return `
    <div class="cal-head"><button class="iconbtn" data-a="prev" aria-label="Previous year">${icon('chevL')}</button>
      <h2>${y}</h2>
      <button class="iconbtn" data-a="next" aria-label="Next year">${icon('chevR')}</button><div class="grow"></div><button class="btn small" data-a="today">This year</button></div>
    <div class="year-grid">${months.join('')}</div>`;
}

const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function listView(all) {
  if (!all.length) return `<p class="empty soft">No entries yet. Start one from Home.</p>`;
  const years = new Map();
  for (const e of all) {
    const d = new Date(e.createdAt);
    const y = d.getFullYear(), m = d.getMonth();
    if (!years.has(y)) years.set(y, new Map());
    const months = years.get(y);
    if (!months.has(m)) months.set(m, []);
    months.get(m).push(e);
  }
  const thisYear = new Date().getFullYear();
  return `<label class="jump small soft">Jump to <input id="jump" type="month" class="input small-input" value="${localDay(new Date()).slice(0, 7)}"></label>` +
    [...years].map(([y, months]) => `
    <details class="year" ${y === thisYear || years.size === 1 ? 'open' : ''}><summary><span>${y}</span><span class="soft small">${[...months.values()].reduce((s, l) => s + l.length, 0)}</span></summary>
      ${[...months].map(([m, list]) => `<h3 class="month" data-ym="${y}-${String(m + 1).padStart(2, '0')}">${new Date(y, m, 1).toLocaleDateString(undefined, { month: 'long' })}</h3>
        <div class="list">${list.map((e) => row(e)).join('')}</div>`).join('')}
    </details>`).join('');
}

function calendarView(all) {
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  const byDay = new Map();
  for (const e of all) { const k = localDay(new Date(e.createdAt)); byDay.set(k, (byDay.get(k) || []).concat(e)); }
  const first = new Date(y, m, 1).getDay();
  const days = new Date(y, m + 1, 0).getDate();
  const today = localDay(new Date());
  const cells = [];
  for (let i = 0; i < first; i++) cells.push('<span></span>');
  for (let d = 1; d <= days; d++) {
    const k = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const list = byDay.get(k) || [];
    // One dot per entry (up to 3): blue = entry, green = checklist.
    const dots = list.slice(0, 3).map((e) => `<b class="${e.type === 'checklist' ? 'dc' : 'dj'}"></b>`).join('');
    cells.push(`<button class="day ${k === today ? 'today' : ''} ${k === calDay ? 'sel' : ''}" data-day="${k}" aria-label="${d}, ${list.length} entr${list.length === 1 ? 'y' : 'ies'}">${d}<i class="dots">${dots}</i></button>`);
  }
  const sel = calDay ? (byDay.get(calDay) || []) : [];
  return `
    <button class="year-link small" data-a="year">${icon('chevL', 16)} ${calMonth.getFullYear()}</button>
    <div class="cal-head"><button class="iconbtn" data-a="prev" aria-label="Previous month">${icon('chevL')}</button>
      <h2>${calMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
      <button class="iconbtn" data-a="next" aria-label="Next month">${icon('chevR')}</button><div class="grow"></div><button class="btn small" data-a="today">Today</button></div>
    <div class="cal-grid">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => `<span class="dow small faint">${d}</span>`).join('')}${cells.join('')}</div>
    <div class="legend small faint"><span><b class="dj"></b> Entry</span><span><b class="dc"></b> Checklist</span></div>
    ${calDay ? `<h3 class="month">${esc(fmtDate(calDay + 'T12:00:00', { weekday: 'long', month: 'long', day: 'numeric' }))}</h3>
      ${sel.length ? `<div class="list">${sel.map((e) => row(e)).join('')}</div>` : '<p class="empty soft">No entries this day.</p>'}` : ''}`;
}

// ---------- collections ----------
const collColor = (c) => c.color || CONFIG.collectionColors[0];
const collIcon = (c, size = 20) => `<span class="cicon" style="color:${esc(collColor(c))}">${icon(c.icon || 'folder', size)}</span>`;

function renderCollections() {
  const list = S.sortedCollections();
  shell('/collections', 'Collections', `
    <button class="btn wide newcol" data-a="new">${icon('plus')} New collection</button>
    ${list.length ? `<div class="colgrid">${list.map((c) => {
      const n = S.collectionEntries(c.id).length;
      return `<a class="colcard" href="#/collection/${c.id}">${collIcon(c, 24)}
        <span class="cc-name">${esc(c.name)}${c.pinned ? ` <span class="faint">${icon('pin', 13)}</span>` : ''}</span>
        <span class="small faint">${n} entr${n === 1 ? 'y' : 'ies'}</span></a>`;
    }).join('')}</div>` : '<p class="empty soft">Group entries by person, project or anything else. Add an entry to a collection from its ⋯ menu.</p>'}`);
  app.querySelector('[data-a=new]').onclick = async () => {
    const r = await editCollection();
    if (!r) return;
    const c = { id: S.uid(), kind: 'collection', pinned: false, createdAt: S.nowISO(), schemaVersion: CONFIG.schemaVersion, ...r };
    await S.saveCollection(c);
    go('/collection/' + c.id);
  };
}

function renderCollection(id) {
  const c = S.state.collections.get(id);
  if (!c) { toast('That collection no longer exists'); return go('/collections'); }
  const list = S.collectionEntries(id);
  shell('/collections', 'Collections', `
    <a class="back-link small" href="#/collections">${icon('back', 16)} Collections</a>
    <div class="colhead">${collIcon(c, 30)}<div class="grow"><h2>${esc(c.name)}</h2><span class="small faint">${list.length} entr${list.length === 1 ? 'y' : 'ies'}</span></div>
      <button class="iconbtn" data-a="menu" aria-label="Collection options">${icon('more')}</button></div>
    <div class="cards2 slim">
      <button class="btn" data-new="journal">${icon('journal')} New entry</button>
      <button class="btn" data-new="checklist">${icon('checklist')} New checklist</button>
    </div>
    ${list.length ? `<div class="list">${list.map((e) => row(e)).join('')}</div>` : '<p class="empty soft">Nothing here yet. New entries made here are added automatically.</p>'}`);
  app.querySelectorAll('[data-new]').forEach((b) => (b.onclick = async () => {
    const e = S.newEntry(b.dataset.new, { collectionIds: [id], title: c.startTitle ? c.name : '' });
    await S.saveEntry(e, { touch: false });
    go('/entry/' + e.id);
  }));
  app.querySelector('[data-a=menu]').onclick = () => sheet(c.name, (body, close) => {
    body.innerHTML = `<div class="menu">
      <button class="menu-item" data-m="pin">${icon('pin')}<span>${c.pinned ? 'Unpin from Home' : 'Pin to Home'}</span></button>
      <button class="menu-item" data-m="edit">${icon('settings')}<span>Edit name and icon</span></button>
      <button class="menu-item danger-text" data-m="del">${icon('trash')}<span>Delete collection</span></button></div>`;
    body.querySelector('[data-m=pin]').onclick = async () => { close(); c.pinned = !c.pinned; await S.saveCollection(c); toast(c.pinned ? 'Pinned to Home' : 'Unpinned'); };
    body.querySelector('[data-m=edit]').onclick = async () => {
      close();
      const r = await editCollection(c);
      if (r) { Object.assign(c, r); await S.saveCollection(c); }
    };
    body.querySelector('[data-m=del]').onclick = async () => {
      close();
      const n = list.length;
      const choices = [{ label: 'Delete collection, keep entries', value: 'keep' }];
      if (n) choices.push({ label: `Delete and move its ${n} entr${n === 1 ? 'y' : 'ies'} to Trash`, value: 'trash', style: 'danger' });
      choices.push({ label: 'Cancel', value: null });
      const pick = await choiceDialog(`Delete “${c.name}”?`, n ? 'Entries in other collections stay there either way.' : 'This collection is empty.', choices);
      if (!pick) return;
      if (pick === 'trash') for (const e of list) await S.trashEntry(e.id);
      await S.deleteCollection(id);
      go('/collections');
      toast(pick === 'trash' ? `Deleted. ${n} moved to Trash.` : 'Collection deleted');
    };
  });
}

// Name + icon + color. Resolves { name, icon, color } or null.
function editCollection(c = {}) {
  let pickIcon = c.icon || 'folder', pickColor = c.color || CONFIG.collectionColors[0], startTitle = !!c.startTitle;
  return sheet(c.id ? 'Edit collection' : 'New collection', (body, close) => {
    const draw = (name) => {
      body.innerHTML = `<form class="stack"><input class="input" name="n" placeholder="Name" value="${esc(name)}" aria-label="Collection name" maxlength="60">
        <div class="icongrid">${CONFIG.collectionIcons.map((ic) => `<button type="button" class="ig ${ic === pickIcon ? 'on' : ''}" data-ic="${ic}" aria-label="${ic}" style="color:${esc(pickColor)}">${icon(ic, 22)}</button>`).join('')}</div>
        <label class="switch"><input type="checkbox" name="st" ${startTitle ? 'checked' : ''}><span></span> New entries here start with this name as the title</label>
        <div class="swatches">${CONFIG.collectionColors.map((col) => `<button type="button" class="sw ${col === pickColor ? 'on' : ''}" data-col="${col}" aria-label="Color ${col}" style="background:${col}"></button>`).join('')}</div>
        <div class="row end"><button type="button" class="btn" data-a="c">Cancel</button><button class="btn primary">${c.id ? 'Save' : 'Create'}</button></div></form>`;
      const inp = body.querySelector('[name=n]');
      body.querySelector('[name=st]').onchange = (e) => { startTitle = e.target.checked; };
      body.querySelectorAll('[data-ic]').forEach((b) => (b.onclick = () => { pickIcon = b.dataset.ic; draw(inp.value); }));
      body.querySelectorAll('[data-col]').forEach((b) => (b.onclick = () => { pickColor = b.dataset.col; draw(inp.value); }));
      body.querySelector('[data-a=c]').onclick = () => close(null);
      body.querySelector('form').onsubmit = (e) => {
        e.preventDefault();
        const n = inp.value.trim();
        if (!n) { inp.focus(); return toast('Give the collection a name'); }
        close({ name: n, icon: pickIcon, color: pickColor, startTitle });
      };
    };
    draw(c.name || '');
  });
}

// Add or remove an entry from collections (from its ⋯ menu or its collections line).
function entryCollections(entry, api) {
  return sheet('Collections', (body, close) => {
    const draw = () => {
      const list = S.sortedCollections();
      body.innerHTML = `<div class="menu">${list.map((c) => `<label class="menu-item colpick">${collIcon(c, 20)}<span class="grow">${esc(c.name)}</span>
          <input type="checkbox" data-c="${c.id}" ${entry.collectionIds?.includes(c.id) ? 'checked' : ''}></label>`).join('')}
        <button class="menu-item" data-a="new">${icon('plus')}<span>New collection</span></button></div>
        <div class="row end"><button class="btn" data-a="done">Done</button></div>`;
      body.querySelectorAll('[data-c]').forEach((cb) => (cb.onchange = async () => {
        const id = cb.dataset.c;
        if (cb.checked) {
          entry.collectionIds = [...new Set([...(entry.collectionIds || []), id])];
          await S.saveEntry(entry);
        } else {
          const c = S.state.collections.get(id);
          const pick = await choiceDialog(`Remove from “${c.name}”?`, 'Do you also want to move this entry to Trash?',
            [{ label: 'Just remove from collection', value: 'remove' }, { label: 'Remove and move to Trash', value: 'trash', style: 'danger' }, { label: 'Cancel', value: null }]);
          if (!pick) { cb.checked = true; return; }
          entry.collectionIds = (entry.collectionIds || []).filter((x) => x !== id);
          await S.saveEntry(entry);
          if (pick === 'trash') {
            close(); await S.trashEntry(entry.id); editorApi = null; go('/');
            return toast('Moved to Trash', { label: 'Undo', run: async () => { await S.restoreEntry(entry.id); toast('Restored'); } });
          }
        }
        api?.refresh();
      }));
      body.querySelector('[data-a=new]').onclick = async () => {
        const r = await editCollection();
        if (!r) return;
        const c = { id: S.uid(), kind: 'collection', pinned: false, createdAt: S.nowISO(), schemaVersion: CONFIG.schemaVersion, ...r };
        await S.saveCollection(c);
        entry.collectionIds = [...(entry.collectionIds || []), c.id];
        await S.saveEntry(entry);
        api?.refresh();
        draw();
      };
      body.querySelector('[data-a=done]').onclick = () => close();
    };
    draw();
  });
}

// ---------- patterns: mood and cycle day ----------
// Shows what you wrote at a point in your cycle and which moods come up then. No predictions.
let pat = { from: null, to: null };
function renderPatterns() {
  const entries = S.liveEntries().filter((e) => e.type === 'journal');
  const withCycle = entries.filter((e) => e.extras?.cycle);
  const maxDay = Math.max(28, ...withCycle.map((e) => e.extras.cycle));
  const perDay = new Map();
  withCycle.forEach((e) => perDay.set(e.extras.cycle, (perDay.get(e.extras.cycle) || 0) + 1));
  const peak = Math.max(1, ...perDay.values());
  const has = pat.from != null;
  const lo = has ? Math.min(pat.from, pat.to ?? pat.from) : null, hi = has ? Math.max(pat.from, pat.to ?? pat.from) : null;
  const picked = has ? withCycle.filter((e) => e.extras.cycle >= lo && e.extras.cycle <= hi).sort(S.byNewest) : [];
  const moodCounts = (list) => { const m = new Map(); list.forEach((e) => e.extras?.mood && m.set(e.extras.mood, (m.get(e.extras.mood) || 0) + 1)); return [...m].sort((a, b) => b[1] - a[1]); };
  const moodsHere = moodCounts(picked), moodsAll = moodCounts(entries);
  const chips = (list) => list.map(([w, n]) => `<span class="chip">${esc(w)} <b>${n}</b></span>`).join('');
  const days = Array.from({ length: maxDay }, (_, i) => i + 1);
  shell('/browse', 'Browse', `
    <div class="seg">${[['calendar', 'Calendar'], ['list', 'List'], ['patterns', 'Patterns']].map(([m, l]) => `<button class="${browseMode === m ? 'on' : ''}" data-m="${m}">${l}</button>`).join('')}</div>
    ${withCycle.length ? `
      <h2 class="sec">Cycle day</h2>
      <p class="small soft">Tap a day, or tap two days for a stretch. Darker squares mean more entries.</p>
      <div class="cyc">${days.map((d) => {
        const n = perDay.get(d) || 0;
        const inR = has && d >= lo && d <= hi;
        return `<button class="cd ${inR ? 'on' : ''}" data-d="${d}" style="--a:${n ? 0.25 + 0.75 * (n / peak) : 0}" aria-label="Day ${d}, ${n} entr${n === 1 ? 'y' : 'ies'}">${d}</button>`;
      }).join('')}</div>
      ${has ? `<div class="row"><span class="grow"><b>${lo === hi ? `Day ${lo}` : `Days ${lo}–${hi}`}</b> · ${picked.length} entr${picked.length === 1 ? 'y' : 'ies'}</span><button class="btn small" data-a="clear">Clear</button></div>
        ${moodsHere.length ? `<div class="chips pat-moods">${chips(moodsHere)}</div>` : '<p class="small faint">No moods recorded in these entries.</p>'}
        ${picked.length ? `<div class="list">${picked.map((e) => row(e)).join('')}</div>` : ''}` : ''}`
    : '<p class="empty soft">Add a cycle day to journal entries (tap + Cycle day under the date) and they’ll collect here.</p>'}
    <h2 class="sec">Moods overall</h2>
    ${moodsAll.length ? `<div class="chips pat-moods">${chips(moodsAll)}</div>` : '<p class="small faint">No moods recorded yet.</p>'}
  `);
  app.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => { browseMode = b.dataset.m; renderBrowse(); }));
  app.querySelectorAll('[data-d]').forEach((b) => (b.onclick = () => {
    const d = +b.dataset.d;
    if (pat.from == null || pat.to != null) pat = { from: d, to: null };
    else pat.to = d;
    renderPatterns();
  }));
  app.querySelector('[data-a=clear]')?.addEventListener('click', () => { pat = { from: null, to: null }; renderPatterns(); });
}

// ---------- search ----------
function renderSearch() {
  const years = [...new Set(S.liveEntries().map((e) => new Date(e.createdAt).getFullYear()))].sort((a, b) => b - a);
  shell('/search', 'Search', `
    <input class="input search-input" type="search" placeholder="Search titles, text, lists, dates" value="${esc(searchState.q)}" aria-label="Search">
    <div class="row filters">
      <select class="input" data-s="type"><option value="all">All types</option><option value="journal">Entries</option><option value="checklist">Checklists</option></select>
      <select class="input" data-s="year"><option value="all">All years</option>${years.map((y) => `<option>${y}</option>`).join('')}</select>
      ${S.state.collections.size ? `<select class="input" data-s="col"><option value="all">All collections</option>${S.sortedCollections().map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>` : ''}
    </div>
    <div class="results"></div>`);
  const inp = app.querySelector('.search-input');
  app.querySelector('[data-s=type]').value = searchState.type;
  app.querySelector('[data-s=year]').value = searchState.year;
  if (app.querySelector('[data-s=col]')) app.querySelector('[data-s=col]').value = searchState.col || 'all';
  const runSearch = () => {
    const q = searchState.q.trim();
    const out = app.querySelector('.results');
    if (!q) { out.innerHTML = ''; return; }
    // Words in "quotes" must appear together; other words can be anywhere.
    const phrases = [...q.toLowerCase().matchAll(/"([^"]+)"/g)].map((m) => m[1].trim()).filter(Boolean);
    const words = [...phrases, ...q.toLowerCase().replace(/"[^"]*"?/g, ' ').split(/\s+/).filter(Boolean)];
    const hits = S.liveEntries().filter((e) => {
      if (searchState.type !== 'all' && e.type !== searchState.type) return false;
      if (searchState.year !== 'all' && new Date(e.createdAt).getFullYear() !== +searchState.year) return false;
      if (searchState.col && searchState.col !== 'all' && !e.collectionIds?.includes(searchState.col)) return false;
      const hay = [e.title, plainText(e.body), fmtDate(e.createdAt, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
        S.timeLabel(e.createdAt), ...Object.values(e.extras || {}).filter((v) => typeof v === 'string'), e.extras?.cycle ? `cycle day ${e.extras.cycle}` : ''].join(' ').toLowerCase();
      return words.every((w) => hay.replace(/\s+/g, ' ').includes(w));
    }).sort(S.byNewest);
    out.innerHTML = hits.length ? `<p class="small soft">${hits.length} result${hits.length === 1 ? '' : 's'}</p><div class="list">${hits.map((e) => row(e, { q: words[0] })).join('')}</div>`
      : '<p class="empty soft">No matches.</p>';
  };
  let t;
  inp.oninput = () => { searchState.q = inp.value; clearTimeout(t); t = setTimeout(runSearch, 120); };
  app.querySelectorAll('[data-s]').forEach((s) => (s.onchange = () => { searchState[s.dataset.s] = s.value; runSearch(); }));
  runSearch();
  if (!searchState.q) inp.focus();
}

// ---------- trash ----------
function renderTrash() {
  const list = S.trashedEntries().sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : -1));
  shell('/settings', 'Trash', `
    <a class="back-link small" href="#/settings">${icon('back', 16)} Settings</a>
    <p class="soft small">Entries stay here for ${CONFIG.trashDays} days, then delete permanently.</p>
    ${list.length ? `<div class="list">${list.map((e) => {
      const left = Math.max(0, CONFIG.trashDays - Math.floor((Date.now() - Date.parse(e.deletedAt)) / 864e5));
      return `<div class="row-item static"><span class="ri-main"><span class="ri-title">${esc(e.title || 'Untitled')}</span>
        <span class="ri-sub small soft">${esc(fmtDate(e.createdAt))} · ${left} day${left === 1 ? '' : 's'} left</span></span>
        <button class="btn small" data-r="${e.id}">Restore</button><button class="btn small danger" data-d="${e.id}">Delete</button></div>`;
    }).join('')}</div>
    <button class="btn danger wide" data-a="empty">Empty Trash</button>` : '<p class="empty soft">Trash is empty.</p>'}`);
  app.querySelectorAll('[data-r]').forEach((b) => (b.onclick = async () => { await S.restoreEntry(b.dataset.r); toast('Restored'); }));
  app.querySelectorAll('[data-d]').forEach((b) => (b.onclick = async () => {
    if (await confirmDialog('Delete forever?', 'This entry will be permanently deleted. This can’t be undone.', { ok: 'Delete forever', danger: true })) await S.destroyEntry(b.dataset.d);
  }));
  app.querySelector('[data-a=empty]')?.addEventListener('click', async () => {
    if (await confirmDialog('Empty Trash?', `Permanently delete ${list.length} entr${list.length === 1 ? 'y' : 'ies'}. This can’t be undone.`, { ok: 'Empty Trash', danger: true })) { await S.emptyTrash(); toast('Trash emptied'); }
  });
}

// ---------- templates ----------
function renderTemplates() {
  const list = [...S.state.templates.values()].sort((a, b) => a.name.localeCompare(b.name));
  shell('/settings', 'Templates', `
    <a class="back-link small" href="#/settings">${icon('back', 16)} Settings</a>
    <p class="soft small">Insert a template from the ⋯ menu inside any entry. Save one from any entry with “Save as template”.</p>
    ${list.length ? `<div class="list">${list.map((t) => `<div class="row-item static"><span class="ri-icon">${icon('template', 18)}</span>
      <span class="ri-main"><span class="ri-title">${esc(t.name)}</span><span class="ri-snip small">${esc(plainText(t.body).slice(0, 90))}</span></span>
      <button class="btn small" data-rn="${t.id}">Rename</button><button class="btn small danger" data-del="${t.id}">Delete</button></div>`).join('')}</div>`
      : '<p class="empty soft">No templates yet.</p>'}`);
  app.querySelectorAll('[data-rn]').forEach((b) => (b.onclick = async () => {
    const t = S.state.templates.get(b.dataset.rn);
    const n = (await promptDialog('Rename template', { value: t.name }))?.trim();
    if (n) { t.name = n; await S.saveTemplate(t); }
  }));
  app.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => {
    const t = S.state.templates.get(b.dataset.del);
    if (await confirmDialog('Delete template?', `“${t.name}” will be deleted. Entries made from it stay as they are.`, { ok: 'Delete', danger: true })) await S.deleteTemplate(t.id);
  }));
}

// ---------- settings ----------
async function renderSettings() {
  const last = await db.meta.get('lastBackupAt');
  const lastSync = await db.meta.get('lastSyncAt');
  const pk = await S.passkeyInfo();
  await loadCoverPrefs();
  const method = coverPrefs.method;
  const autoCover = coverPrefs.auto;
  const snaps = await B.listSnapshots();
  const persisted = (await navigator.storage?.persisted?.()) || false;
  const est = await navigator.storage?.estimate?.().catch(() => null);
  const ex = S.state.settings.extrasEnabled || {};
  const canPasskey = C.passkeySupported() && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.().catch(() => false));

  const pinSet = !!(await db.meta.get('coverPin'));
  const moodWords = S.state.settings.moodWords || [];
  shell('/settings', 'Settings', `
    <h2 class="sec">Backup and sync</h2>
    <div class="card stack">
      <button class="btn wide" data-a="backup">${icon('download')}<span class="grow">Back up now</span><span class="small faint">${last ? esc(fmtDate(last, { month: 'short', day: 'numeric' })) : 'Never'}</span></button>
      <button class="btn wide" data-a="syncout">${icon('upload')}<span class="grow">Sync out</span>${lastSync ? `<span class="small faint">${esc(fmtDate(lastSync, { month: 'short', day: 'numeric' }))}</span>` : ''}</button>
      <button class="btn wide" data-a="syncin">${icon('download')}<span class="grow">Sync in</span></button>
      <button class="btn wide" data-a="restore">${icon('restore')}<span class="grow">Restore backup</span></button>
      <button class="btn wide" data-a="testbackup">${icon('check')}<span class="grow">Test a backup</span></button>
      <button class="btn wide" data-a="snimport">${icon('upload')}<span class="grow">Import from Standard Notes</span></button>
      <button class="btn wide" data-a="keepimport">${icon('upload')}<span class="grow">Import from Google Keep</span></button>
      ${snaps.length ? `<details><summary>Undo an import</summary>
        ${snaps.map((s) => `<div class="row"><span class="small soft grow">${esc(fmtDate(s.at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))} · ${esc(s.reason)}</span><button class="btn small" data-snap="${s.id}">Undo</button></div>`).join('')}</details>` : ''}
    </div>

    <h2 class="sec">Security</h2>
    <div class="card stack">
      ${canPasskey ? `<label class="switch"><input type="checkbox" data-a="facetoggle" ${pk ? 'checked' : ''}><span></span><span class="grow">Face ID</span>${pk ? `<span class="small faint">${pk.canUnlock ? 'Unlocks app' : 'Cover only'}</span>` : ''}</label>
        ${pk?.needsFinish ? `<button class="btn primary wide" data-a="finishpk">${icon('lock')} Finish Face ID setup</button>` : ''}` : ''}
      <div class="row"><span class="grow">Unlock cover with</span>
        <select class="input compact" data-a="method" aria-label="Unlock cover with">
          ${pk ? '<option value="faceid">Face ID</option>' : ''}
          <option value="passphrase">Passphrase</option><option value="pin">Passcode</option><option value="any">Any tap</option>
        </select></div>
      <label class="switch"><input type="checkbox" data-a="autocover" ${autoCover ? 'checked' : ''}><span></span> Cover when leaving app</label>
      <button class="btn wide" data-a="pin">${pinSet ? 'Change cover passcode' : 'Set cover passcode'}</button>
      <button class="btn wide" data-a="chpass">Change passphrase</button>
      <button class="btn wide" data-a="lock">${icon('lock')} Lock now</button>
    </div>

    <h2 class="sec">On every entry</h2>
    <div class="card stack">
      <label class="switch"><input type="checkbox" data-set="showWordCount" ${S.state.settings.showWordCount !== false ? 'checked' : ''}><span></span> Word count</label>
      <label class="switch"><input type="checkbox" data-set="autoLocation" ${S.state.settings.autoLocation !== false ? 'checked' : ''}><span></span> Location</label>
      <label class="switch"><input type="checkbox" data-set="autoWeather" ${S.state.settings.autoWeather !== false ? 'checked' : ''}><span></span> Weather</label>
    </div>

    <h2 class="sec">Default spacing</h2>
    <div class="card stack">
      <div class="row"><span class="grow">Line spacing</span><select class="input compact" data-sp="lineSpacing" aria-label="Default line spacing">${Object.entries(CONFIG.lineSpacing).map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select></div>
      <div class="row"><span class="grow">Paragraph spacing</span><select class="input compact" data-sp="paragraphSpacing" aria-label="Default paragraph spacing">${Object.entries(CONFIG.paragraphSpacing).map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select></div>
    </div>

    <h2 class="sec">Extras</h2>
    <div class="card stack">
      ${CONFIG.extras.map((k) => `<label class="switch"><input type="checkbox" data-ex="${k}" ${ex[k] !== false ? 'checked' : ''}><span></span> ${esc(CONFIG.extraLabels[k])}</label>`).join('')}
      ${moodWords.length ? `<div class="chips"><span class="small soft">Mood words</span>${moodWords.map((w) => `<button class="chip" data-mw="${esc(w)}">${esc(w)} ${icon('x', 12)}</button>`).join('')}</div>` : ''}
    </div>

    <h2 class="sec">More</h2>
    <div class="card menu">
      <a class="menu-item" href="#/templates">${icon('template')}<span>Templates</span></a>
      <a class="menu-item" href="#/trash">${icon('trash')}<span class="grow">Trash</span><span class="small faint">${S.trashedEntries().length || ''}</span></a>
      <button class="menu-item" data-a="share">${icon('share')}<span class="grow">Share this app</span></button>
    </div>
    <p class="small faint center">${S.liveEntries().length} entries${est ? ` · ${(est.usage / 1048576).toFixed(1)} MB` : ''} · v2.6.1</p>
  `);
  app.querySelector('[data-a=method]').value = method;

  const on = (a, fn) => app.querySelector(`[data-a=${a}]`)?.addEventListener('click', fn);
  on('backup', async () => { nativeUI.expect(); try { const n = await B.exportBackup('backup'); await refreshBackupInfo(); toast(`Saved ${n}`); renderSettings(); } catch (x) { toast(x.message); } });
  on('syncout', async () => { nativeUI.expect(); try { const n = await B.exportBackup('sync'); await refreshBackupInfo(); toast(`Saved ${n}. Open it on the other device with Sync in.`); renderSettings(); } catch (x) { toast(x.message); } });
  on('share', async () => {
    // Shares only the link. Whoever opens it gets their own empty, separate journal.
    const url = location.origin + location.pathname;
    nativeUI.expect();
    try {
      if (navigator.share) await navigator.share({ title: CONFIG.appName, text: 'A private journal that keeps everything on your own device.', url });
      else { await navigator.clipboard.writeText(url); toast('Link copied'); }
    } catch (x) { if (x.name !== 'AbortError') { try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch { toast(url); } } }
  });
  on('keepimport', () => pickFile(async (f) => {
    try {
      const plan = await readKeep(f);
      const s = plan.summary;
      if (!plan.entries.length) return toast(s.skippedAlready ? 'Those notes are already imported.' : 'No notes to import in that file.');
      const extra = [s.labels ? `${s.labels} label${s.labels === 1 ? '' : 's'} saved as collections.` : '',
        s.trashed ? `${s.trashed} trashed in Keep, skipped.` : '', s.skippedAlready ? `${s.skippedAlready} already imported, skipped.` : '',
        s.withMedia ? `${s.withMedia} had photos or recordings; their text comes in, the media doesn’t yet.` : ''].filter(Boolean).join(' ');
      if (!(await confirmDialog('Import from Google Keep?', `Adds ${s.notes} note${s.notes === 1 ? '' : 's'}, keeping their original dates. ${extra} A snapshot is saved first so you can undo this.`, { ok: 'Import' }))) return;
      await B.takeSnapshot('Google Keep import');
      await plan.apply();
      toast(`Imported ${s.notes} note${s.notes === 1 ? '' : 's'}`);
      renderSettings();
    } catch (x) { toast(x.message); }
  }, '.zip,application/zip'));
  // Opens a backup with the passphrase and reports what's inside. Changes nothing.
  on('testbackup', () => pickFile(async (f) => {
    try {
      const res = await B.openBackup(f, () => promptDialog('Test this backup', { label: 'Enter the passphrase to check it unlocks this file. Nothing will change.', type: 'password', ok: 'Test', autocomplete: 'current-password' }), { useCurrentKey: false });
      const p = res.payload;
      const live = p.entries.filter((e) => !e.deletedAt).length;
      const newest = p.entries.reduce((m, e) => (e.updatedAt > m ? e.updatedAt : m), '');
      await sheet('Backup works', (body, close) => {
        body.innerHTML = `<p>${icon('check', 18)} The passphrase unlocks <b>${esc(f.name)}</b>.</p>
          <div class="card stack"><div class="row"><span class="grow">Saved</span><span class="soft">${esc(fmtDate(p.exportedAt, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }))}</span></div>
          <div class="row"><span class="grow">Entries</span><span class="soft">${live}</span></div>
          <div class="row"><span class="grow">Collections</span><span class="soft">${(p.collections || []).length}</span></div>
          <div class="row"><span class="grow">Templates</span><span class="soft">${(p.templates || []).length}</span></div>
          ${newest ? `<div class="row"><span class="grow">Newest change</span><span class="soft">${esc(fmtDate(newest, { month: 'short', day: 'numeric', year: 'numeric' }))}</span></div>` : ''}</div>
          <p class="small soft">Nothing on this device was changed.</p><div class="row end"><button class="btn primary">Done</button></div>`;
        body.querySelector('button').onclick = () => close();
      });
    } catch (x) { if (x.message !== 'Import cancelled') toast(x.message); }
  }));
  on('syncin', () => pickFile((f) => doImport(f, 'merge')));
  on('restore', () => pickFile((f) => doImport(f, 'replace')));
  on('snimport', () => pickFile(async (f) => {
    try {
      const plan = await readStandardNotes(f);
      const s = plan.summary;
      if (!plan.entries.length) return toast(s.skippedAlready ? 'Those notes are already imported.' : 'No notes found in that file.');
      const parts = [`${s.notes} note${s.notes === 1 ? '' : 's'}`];
      if (s.tags) parts.push(`${s.tags} tag${s.tags === 1 ? '' : 's'} saved as collections`);
      const extra = [s.conflicts ? `${s.conflicts} conflict cop${s.conflicts === 1 ? 'y goes' : 'ies go'} to Trash.` : '',
        s.skippedAlready ? `${s.skippedAlready} already imported, skipped.` : '', s.skippedTrashed ? `${s.skippedTrashed} trashed in Standard Notes, skipped.` : ''].filter(Boolean).join(' ');
      if (!(await confirmDialog('Import from Standard Notes?', `Adds ${parts.join(' and ')}, keeping their original dates. ${extra} A snapshot is saved first so you can undo this.`, { ok: 'Import' }))) return;
      await B.takeSnapshot('Standard Notes import');
      await plan.apply();
      toast(`Imported ${s.notes} note${s.notes === 1 ? '' : 's'}`);
      renderSettings();
    } catch (x) { toast(x.message); }
  }, '.zip,.txt,application/zip,text/plain'));
  app.querySelectorAll('[data-snap]').forEach((b) => (b.onclick = async () => {
    if (!(await confirmDialog('Roll back?', 'Your journal goes back to how it was before that import. Changes made since then are lost.', { ok: 'Roll back', danger: true }))) return;
    await B.takeSnapshot('rollback'); await B.rollback(b.dataset.snap); toast('Rolled back');
  }));
  app.querySelector('[data-a=facetoggle]')?.addEventListener('change', async (e) => {
    if (!e.target.checked) {
      await S.removePasskey();
      if ((await db.meta.get('coverMethodChosen')) === 'faceid') await db.meta.set('coverMethodChosen', null);
      await loadCoverPrefs(); return renderSettings();
    }
    try {
      nativeUI.expect();
      const r = await S.enrollPasskey();
      await loadCoverPrefs();
      toast(r.canUnlock ? 'Face ID is on' : r.needsFinish ? 'Almost done. Tap Finish Face ID setup.' : 'Face ID is on for the cover');
    } catch (x) { toast(x.name === 'NotAllowedError' ? 'Face ID setup cancelled' : 'Couldn’t set up Face ID on this device'); }
    renderSettings();
  });
  on('finishpk', async () => {
    try {
      nativeUI.expect();
      const r = await S.finishPasskey(pk);
      toast(r.canUnlock ? 'Face ID is on' : 'Face ID works for the cover. This device can’t unlock with it, so keep using the passphrase.');
    } catch (x) { toast(x.name === 'NotAllowedError' ? 'Face ID cancelled' : 'Face ID didn’t work. Try again.'); }
    renderSettings();
  });
  app.querySelector('[data-a=method]').onchange = async (e) => {
    if (e.target.value === 'pin' && !(await db.meta.get('coverPin'))) { if (!(await setPin())) { e.target.value = method; return; } }
    await db.meta.set('coverMethodChosen', e.target.value); await loadCoverPrefs(); toast('Saved');
  };
  app.querySelector('[data-a=autocover]').onchange = async (e) => { await db.meta.set('autoCover', e.target.checked); await loadCoverPrefs(); };
  on('pin', async () => { if (await setPin()) renderSettings(); });
  on('chpass', async () => {
    const oldP = await promptDialog('Current passphrase', { type: 'password', ok: 'Next', autocomplete: 'current-password' }); if (!oldP) return;
    const newP = await promptDialog('New passphrase', { type: 'password', ok: 'Next', autocomplete: 'new-password' }); if (!newP) return;
    if (newP.length < 8) return toast('Use at least 8 characters.');
    const again = await promptDialog('Type the new passphrase again', { type: 'password', ok: 'Change', autocomplete: 'new-password' });
    if (again !== newP) return toast('The two passphrases don’t match.');
    try { await S.changePassphrase(oldP, newP); toast('Passphrase changed. Update it in Bitwarden, and make a new backup.'); } catch (x) { toast(x.message); }
  });
  on('lock', () => { S.lock(); route(); });
  app.querySelector('[data-sp=lineSpacing]').value = S.state.settings.lineSpacing || CONFIG.defaultLineSpacing;
  app.querySelector('[data-sp=paragraphSpacing]').value = S.state.settings.paragraphSpacing || CONFIG.defaultParagraphSpacing;
  app.querySelectorAll('[data-sp]').forEach((sel) => (sel.onchange = async () => { S.state.settings[sel.dataset.sp] = sel.value; await S.saveSettings(); applySpacingDefaults(); }));
  app.querySelectorAll('[data-set]').forEach((c) => (c.onchange = async () => { S.state.settings[c.dataset.set] = c.checked; await S.saveSettings(); }));
  app.querySelectorAll('[data-ex]').forEach((c) => (c.onchange = async () => {
    S.state.settings.extrasEnabled = { ...(S.state.settings.extrasEnabled || {}), [c.dataset.ex]: c.checked }; await S.saveSettings();
  }));
  app.querySelectorAll('[data-mw]').forEach((b) => (b.onclick = async () => {
    if (!(await confirmDialog('Remove mood word?', `“${b.dataset.mw}” will be removed from the list. Entries that use it keep it.`, { ok: 'Remove' }))) return;
    S.state.settings.moodWords = S.state.settings.moodWords.filter((w) => w !== b.dataset.mw); await S.saveSettings();
  }));
}

// Cover passcode: a short word, numbers, or a mix (4–12 letters/numbers). Capitals don't
// matter, so iPhone's auto-capital never gets in the way. Saved only as a salted hash.
const normPass = (v) => v.trim().toLowerCase();
async function setPin() {
  const a = await promptDialog('Set a cover passcode', { label: 'A short word, numbers, or both. 4 to 12 characters. Only for the privacy cover.', type: 'password', ok: 'Next' });
  if (!a) return false;
  if (!/^[a-z0-9]{4,12}$/i.test(a.trim())) { toast('Use 4 to 12 letters or numbers, no spaces.'); return false; }
  const b = await promptDialog('Type it again', { type: 'password', ok: 'Save' });
  if (normPass(a) !== normPass(b || '')) { toast('Those don’t match.'); return false; }
  await db.meta.set('coverPin', await C.hashPin(normPass(a)));
  await loadCoverPrefs();
  toast('Passcode saved');
  return true;
}

async function doImport(file, mode) {
  try {
    const res = await B.openBackup(file, askBackupPassphrase);
    if (mode === 'replace') {
      const ok = await confirmDialog('Replace everything?', `This replaces all ${S.liveEntries().length} entries on this device with the ${res.payload.entries.length} in the backup. A snapshot is saved first so you can roll back.`, { ok: 'Replace', danger: true });
      if (!ok) return;
      await B.takeSnapshot('restore');
      await B.replaceAll(res.payload);
      toast(`Restored ${res.payload.entries.length} entries`);
      return;
    }
    const plan = await B.planMerge(res.payload);
    const choices = {};
    for (let i = 0; i < plan.conflicts.length; i++) {
      const pick = await conflictDialog(plan.conflicts[i], i + 1, plan.conflicts.length);
      if (!pick) return toast('Sync cancelled. Nothing changed.');
      choices[plan.conflicts[i].local.id] = pick;
    }
    await B.takeSnapshot('sync');
    await plan.apply(choices);
    const c = plan.counts;
    toast(`Synced: ${c.added} new, ${c.updated + plan.conflicts.length} updated, ${c.removed} removed`);
  } catch (x) { if (x.message !== 'Import cancelled') toast(x.message); }
}

function conflictDialog({ local, remote }, n, total) {
  let showing = 'local';
  return sheet(`Edited on both devices (${n} of ${total})`, (body, close) => {
    const draw = () => {
      const e = showing === 'local' ? local : remote;
      body.innerHTML = `<p class="small soft">“${esc(local.title || 'Untitled')}” changed here and on the other device. Pick the version to save.</p>
        <div class="seg">${[['local', 'This device'], ['remote', 'Other device']].map(([k, l]) => `<button class="${showing === k ? 'on' : ''}" data-v="${k}">${l}</button>`).join('')}</div>
        <p class="small faint">Edited ${esc(fmtDate(e.updatedAt, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</p>
        <div class="preview"><h3>${esc(e.title || 'Untitled')}</h3><div class="body readonly">${e.body}</div></div>
        <div class="row end"><button class="btn" data-a="cancel">Cancel sync</button><button class="btn primary" data-a="keep">Save this version</button></div>`;
      body.querySelectorAll('[data-v]').forEach((b) => (b.onclick = () => { showing = b.dataset.v; draw(); }));
      body.querySelector('[data-a=cancel]').onclick = () => close(null);
      body.querySelector('[data-a=keep]').onclick = () => close(showing);
    };
    draw();
  });
}

// ---------- privacy cover ----------
// Settings are loaded ahead of time so the cover can appear instantly (no waiting on storage),
// and so a tap can start Face ID right away (Safari requires that).
let coverPrefs = { method: 'passphrase', pk: null, pinSet: false, auto: true };
async function loadCoverPrefs() {
  const pk = await S.passkeyInfo();
  const pinSet = !!(await db.meta.get('coverPin'));
  let method = await db.meta.get('coverMethodChosen');
  if (method === 'faceid' && !pk) method = null;
  if (method === 'pin' && !pinSet) method = null;
  // Default when nothing is chosen: Face ID if set up, else PIN if set, else the passphrase.
  if (!method) method = pk ? 'faceid' : pinSet ? 'pin' : 'passphrase';
  coverPrefs = { method, pk, pinSet, auto: (await db.meta.get('autoCover')) !== false };
}
S.onChange((what) => { if (what === 'unlock') loadCoverPrefs(); });

let coverEl = null;
function showCover() {
  if (coverEl || !S.isUnlocked()) return;
  document.activeElement?.blur?.();
  const { method, pk, pinSet } = coverPrefs;
  coverEl = h(`<div class="cover" role="button" tabindex="0" aria-label="Privacy cover. Tap to unlock."><div class="cover-box"></div></div>`);
  document.body.appendChild(coverEl);
  document.documentElement.classList.add('covered'); // freeze the page underneath
  coverEl.focus({ preventScroll: true });
  // Stop drags on the cover from scrolling the page behind it (iPhone).
  coverEl.addEventListener('touchmove', (e) => { if (!e.target.closest('form')) e.preventDefault(); }, { passive: false });
  const box = coverEl.querySelector('.cover-box');
  const clear = () => { coverEl?.remove(); coverEl = null; document.documentElement.classList.remove('covered'); };
  if (method === 'any') {
    const once = () => { ['pointerdown', 'keydown', 'mousemove'].forEach((ev) => window.removeEventListener(ev, once, true)); clear(); };
    setTimeout(() => ['pointerdown', 'keydown', 'mousemove'].forEach((ev) => window.addEventListener(ev, once, true)), 400);
    return;
  }
  const fallback = pinSet ? 'pin' : 'passphrase';
  let busy = false;

  function showField(kind, note = '') {
    const pin = kind === 'pin';
    box.innerHTML = `<form>${note ? `<p class="cover-note">${esc(note)}</p>` : ''}<input type="text" name="username" value="margins" autocomplete="username" hidden>
      <input class="input cover-input" type="password" ${pin ? 'autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="go"' : 'autocomplete="current-password" enterkeyhint="go"'}
        placeholder="${pin ? 'Passcode' : 'Passphrase'}" aria-label="${pin ? 'Passcode' : 'Passphrase'}"><button class="sr-only" tabindex="-1">Unlock</button></form>`;
    const input = box.querySelector('.cover-input');
    input.focus(); // inside the tap, so the iPhone keyboard opens
    const check = async () => {
      const v = input.value;
      if (pin) { const saved = await db.meta.get('coverPin'); return !!saved && (await C.hashPin(normPass(v), saved.salt)).hash === saved.hash; }
      return S.verifyPassphrase(v);
    };
    // The passcode unlocks as soon as it's typed right; the passphrase on Go/Enter.
    if (pin) input.addEventListener('input', async () => { if (input.value.length >= 4 && (await check())) clear(); });
    box.querySelector('form').onsubmit = async (ev) => {
      ev.preventDefault();
      if (await check()) clear(); else { input.value = ''; toast('That didn’t match'); }
    };
  }

  const FACE_ERR = {
    NotAllowedError: 'Face ID was cancelled or timed out.',
    InvalidStateError: 'This device can’t find the Face ID passkey.',
    SecurityError: 'Face ID isn’t allowed on this address.',
    NoPasskey: 'Face ID isn’t set up on this device.',
  };
  function act() {
    if (busy) return;
    if (method === 'faceid') {
      busy = true;
      nativeUI.expect();
      S.verifyPasskey(pk).then((r) => { // Face ID starts synchronously inside this tap
        busy = false;
        if (r.ok) return clear();
        if (coverEl && !box.querySelector('form')) {
          showField(fallback, `${FACE_ERR[r.error] || `Face ID didn’t work (${r.error}).`} Tap the blur to try again.`);
        }
      });
      return;
    }
    const field = box.querySelector('.cover-input');
    if (field) field.focus(); else showField(method);
  }
  // Prefer the click event (Safari treats it as the strongest "real tap" for Face ID). If a
  // touch never turns into a click, act on the touch instead.
  let touchTimer = null;
  coverEl.addEventListener('touchend', (e) => {
    if (e.target.closest?.('form')) return;
    clearTimeout(touchTimer);
    touchTimer = setTimeout(act, 450);
  });
  coverEl.addEventListener('click', (e) => {
    if (e.target.closest?.('form')) return;
    clearTimeout(touchTimer);
    act();
  });
  coverEl.addEventListener('keydown', (e) => { if (e.target === coverEl && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); act(); } });
}

// Cover as early as the browser tells us we're leaving. On iPhone, window blur fires when the
// app switcher starts opening, before the page is hidden.
function autoCover() { if (S.isUnlocked() && coverPrefs.auto) showCover(); }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') autoCover(); });
window.addEventListener('pagehide', autoCover);
if (isIOS) window.addEventListener('blur', () => { if (!nativeUI.active) autoCover(); });

// ---------- press and hold an entry anywhere in a list ----------
// Opens its options instead of the browser's link preview. (Web apps on iPhone can't make a
// haptic tap, so the menu itself is the feedback.)
function quickMenu(e) {
  return sheet(e.title || 'Untitled', (body, close) => {
    const items = [
      ['journal', 'Open', 'open'],
      ['pin', e.pinned ? 'Unpin' : 'Pin to dashboard', 'pin'],
      ['folder', 'Collections', 'collections'],
      ['copy', 'Duplicate', 'duplicate'],
      ...(e.type === 'checklist' ? [['check', 'Uncheck all', 'uncheck']] : []),
      [e.hiddenFromOnThisDay ? 'eye' : 'eyeOff', e.hiddenFromOnThisDay ? 'Show in On This Day' : 'Hide from On This Day', 'hideOTD'],
      ['trash', 'Move to Trash', 'trash'],
    ];
    body.innerHTML = `<div class="menu">${items.map(([ic, label, a]) => `<button class="menu-item ${a === 'trash' ? 'danger-text' : ''}" data-a="${a}">${icon(ic)}<span>${esc(label)}</span></button>`).join('')}</div>`;
    const act = {
      open: () => go('/entry/' + e.id),
      pin: async () => { e.pinned = !e.pinned; await S.saveEntry(e, { touch: false }); toast(e.pinned ? 'Pinned' : 'Unpinned'); },
      collections: () => entryCollections(e, null),
      duplicate: () => menuHandlers.duplicate(e),
      uncheck: async () => {
        const d = document.createElement('div'); d.innerHTML = e.body;
        const was = e.body;
        d.querySelectorAll('li[data-checked]').forEach((li) => li.removeAttribute('data-checked'));
        e.body = d.innerHTML; await S.saveEntry(e);
        toast('Unchecked all', { label: 'Undo', run: async () => { e.body = was; await S.saveEntry(e); } });
      },
      hideOTD: () => menuHandlers.hideOTD(e),
      trash: async () => {
        await S.trashEntry(e.id);
        toast('Moved to Trash', { label: 'Undo', run: async () => { await S.restoreEntry(e.id); toast('Restored'); } });
      },
    };
    body.querySelectorAll('[data-a]').forEach((b) => (b.onclick = () => { close(); act[b.dataset.a](); }));
  });
}
(function longPress() {
  let timer = null, startX = 0, startY = 0, fired = false;
  const target = (ev) => ev.target.closest?.('a[href^="#/entry/"]:not(.body a)');
  app.addEventListener('touchstart', (ev) => {
    const a = target(ev); if (!a) return;
    fired = false; startX = ev.touches[0].clientX; startY = ev.touches[0].clientY;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const e = S.state.entries.get(a.getAttribute('href').slice(8));
      if (!e) return;
      fired = true;
      quickMenu(e);
    }, 450);
  }, { passive: true });
  const cancel = (ev) => {
    if (!timer) return;
    if (ev?.type === 'touchmove') {
      const t = ev.touches[0];
      if (Math.abs(t.clientX - startX) < 10 && Math.abs(t.clientY - startY) < 10) return; // tiny wobble: still a hold
    }
    clearTimeout(timer); timer = null;
  };
  app.addEventListener('touchmove', cancel, { passive: true });
  app.addEventListener('touchend', cancel);
  app.addEventListener('touchcancel', cancel);
  // After a hold, swallow the tap that follows so the entry doesn't also open.
  // (The menu has opened under the finger by then, so catch the tap anywhere on the page.)
  document.addEventListener('click', (ev) => { if (fired) { ev.preventDefault(); ev.stopPropagation(); fired = false; } }, true);
  app.addEventListener('touchend', () => { if (fired) setTimeout(() => { fired = false; }, 600); });
  // Laptop: right-click an entry for the same menu.
  app.addEventListener('contextmenu', (ev) => {
    const a = target(ev); if (!a) return;
    ev.preventDefault();
    const e = S.state.entries.get(a.getAttribute('href').slice(8));
    if (e) quickMenu(e);
  });
})();

// ---------- start ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => {});
route();
