// Entry editor: title, rich text body, two-row toolbar, extras bar, autosave, 24-hour undo.
import { CONFIG } from '../config.js';
import * as S from './store.js';
import { sanitize } from './sanitize.js';
import { icon } from './icons.js';
import { esc, h, sheet, promptDialog, confirmDialog, toast, fmtDate, plainText, nativeUI } from './ui.js';

const LABELS = {
  bold: 'Bold', italic: 'Italic', underline: 'Underline', strike: 'Strikethrough', highlight: 'Highlight', link: 'Link',
  heading: 'Heading', subheading: 'Subheading', body: 'Body text', bullets: 'Bulleted list', numbers: 'Numbered list',
  checklist: 'Checklist', indent: 'Indent', outdent: 'Unindent', undo: 'Undo', redo: 'Redo',
};

const WEATHER = { 0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Fog', 51: 'Drizzle', 53: 'Drizzle', 55: 'Drizzle',
  61: 'Rain', 63: 'Rain', 65: 'Heavy rain', 71: 'Snow', 73: 'Snow', 75: 'Heavy snow', 80: 'Showers', 81: 'Showers', 82: 'Heavy showers', 95: 'Thunderstorm', 96: 'Thunderstorm', 99: 'Thunderstorm' };

export function openEditor(root, entry, { onBack, onMenu }) {
  let history = { steps: [], index: -1 };
  let saveTimer = null;
  let openExtra = null;
  let savedRange = null;
  const extrasOn = () => CONFIG.extras.filter((k) => state().extrasEnabled?.[k] !== false);
  const state = () => S.state.settings;

  root.innerHTML = `
  <div class="editor">
    <header class="topbar">
      <button class="iconbtn" data-a="back" aria-label="Back">${icon('back')}</button>
      <div class="grow"></div>
      <span class="saved soft small" aria-live="polite"></span>
      <button class="iconbtn" data-a="menu" aria-label="Entry options">${icon('more')}</button>
    </header>
    <div class="editor-scroll">
      <textarea class="title-input" rows="1" placeholder="${entry.type === 'checklist' ? 'Checklist title' : 'Title'}" aria-label="Title">${esc(entry.title)}</textarea>
      <div class="meta-line small soft"></div>
      <div class="reusable-row"></div>
      <div class="extras-chips"></div>
      <div class="body" contenteditable="true" spellcheck="true" aria-label="Entry text"></div>
    </div>
    <div class="dock">
      <div class="toolbar">${CONFIG.toolbar.map((row) => `<div class="tb-row">${row.map((c) =>
        `<button class="tb" data-cmd="${c}" aria-label="${LABELS[c]}" title="${LABELS[c]}">${icon(c)}</button>`).join('')}</div>`).join('')}</div>
      <div class="extra-panel" hidden></div>
      <div class="extras-bar"></div>
    </div>
  </div>`;

  const $ = (s) => root.querySelector(s);
  const body = $('.body');
  const title = $('.title-input');
  body.innerHTML = entry.body;
  normalize();

  // ---------- meta line + reusable switch ----------
  function renderMeta() {
    const d = new Date(entry.createdAt);
    $('.meta-line').innerHTML = `${esc(fmtDate(entry.createdAt))} · ${esc(S.timeLabel(entry.createdAt))}${entry.pinned ? ` · ${icon('pin', 14)} Pinned` : ''}${locked() ? ' · Read-only' : ''}`;
    $('.reusable-row').innerHTML = entry.type === 'checklist' ? `
      <label class="switch"><input type="checkbox" ${entry.reusable ? 'checked' : ''}><span></span> Reusable checklist</label>
      ${entry.reusable ? '<button class="btn small" data-a="uncheck">Uncheck all</button>' : ''}` : '';
    const sw = $('.reusable-row input');
    if (sw) sw.onchange = () => { entry.reusable = sw.checked; save(true); renderMeta(); };
    const un = $('[data-a=uncheck]');
    if (un) un.onclick = () => uncheckAll();
    void d;
  }
  // Soft lock arrives in v2; the hook is here so it plugs in without editor changes.
  const locked = () => false;

  // ---------- extras ----------
  function renderExtras() {
    const ex = entry.extras || {};
    const chips = [];
    if (ex.mood) chips.push(ex.mood);
    if (ex.weather) chips.push(ex.weather);
    if (ex.cycle) chips.push(`Cycle day ${ex.cycle}`);
    if (ex.location) chips.push(ex.location);
    if (ex.words) chips.push(`${wordCount()} words`);
    $('.extras-chips').innerHTML = chips.map((c) => `<span class="chip">${esc(c)}</span>`).join('');
    $('.extras-bar').innerHTML = extrasOn().map((k) =>
      `<button class="xb ${openExtra === k ? 'on' : ''} ${ex[k] ? 'set' : ''}" data-x="${k}">${esc(CONFIG.extraLabels[k])}</button>`).join('');
    $('.extras-bar').querySelectorAll('[data-x]').forEach((b) => {
      b.onpointerdown = keepFocus;
      b.onclick = () => { openExtra = openExtra === b.dataset.x ? null : b.dataset.x; renderExtras(); renderPanel(); };
    });
  }

  function renderPanel() {
    const p = $('.extra-panel');
    if (!openExtra) { p.hidden = true; p.innerHTML = ''; return; }
    p.hidden = false;
    const ex = entry.extras || (entry.extras = {});
    const setEx = (k, v) => { if (v) ex[k] = v; else delete ex[k]; save(true); renderExtras(); renderPanel(); };

    if (openExtra === 'mood') {
      const words = state().moodWords || [];
      p.innerHTML = `<div class="chips">${words.map((w) => `<button class="chip pick ${ex.mood === w ? 'on' : ''}" data-w="${esc(w)}">${esc(w)}</button>`).join('')}
        <button class="chip add" data-a="add">${icon('plus', 14)} Add word</button></div>`;
      p.querySelectorAll('[data-w]').forEach((b) => (b.onclick = () => setEx('mood', ex.mood === b.dataset.w ? null : b.dataset.w)));
      p.querySelector('[data-a=add]').onclick = async () => {
        const w = (await promptDialog('Add a mood word', { placeholder: 'Content', ok: 'Add' }))?.trim();
        if (!w) return;
        if (!words.includes(w)) { state().moodWords = [...words, w]; await S.saveSettings(); }
        setEx('mood', w);
      };
    }
    if (openExtra === 'weather') {
      p.innerHTML = `<div class="row"><input class="input" placeholder="72°F, Partly cloudy" value="${esc(ex.weather || '')}">
        <button class="btn" data-a="get">Get current</button>${ex.weather ? '<button class="btn" data-a="clr">Clear</button>' : ''}</div>`;
      const inp = p.querySelector('input');
      inp.onchange = () => setEx('weather', inp.value.trim());
      p.querySelector('[data-a=get]').onclick = async () => {
        try {
          const { latitude, longitude } = await geo();
          const r = await (await fetch(CONFIG.weatherUrl(latitude, longitude))).json();
          setEx('weather', `${Math.round(r.current.temperature_2m)}°F, ${WEATHER[r.current.weather_code] || 'Mixed'}`);
        } catch { toast('Couldn’t get the weather. Type it in instead.'); }
      };
      p.querySelector('[data-a=clr]')?.addEventListener('click', () => setEx('weather', null));
    }
    if (openExtra === 'location') {
      p.innerHTML = `<div class="row"><input class="input" placeholder="Jacksonville, FL" value="${esc(ex.location || '')}">
        <button class="btn" data-a="get">Use current</button>${ex.location ? '<button class="btn" data-a="clr">Clear</button>' : ''}</div>`;
      const inp = p.querySelector('input');
      inp.onchange = () => setEx('location', inp.value.trim());
      p.querySelector('[data-a=get]').onclick = async () => {
        try {
          const { latitude, longitude } = await geo();
          const r = await (await fetch(CONFIG.placeUrl(latitude, longitude))).json();
          const place = [r.city || r.locality, r.principalSubdivisionCode?.split('-')[1] || r.principalSubdivision].filter(Boolean).join(', ');
          setEx('location', place || `${latitude.toFixed(3)}, ${longitude.toFixed(3)}`);
        } catch { toast('Couldn’t get your location. Type it in instead.'); }
      };
      p.querySelector('[data-a=clr]')?.addEventListener('click', () => setEx('location', null));
    }
    if (openExtra === 'cycle') {
      // Type the day. Day 1 also marks a period start, so later entries can suggest the right day.
      const day = (iso) => { const d = new Date(iso); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5; };
      const entryDay = day(entry.createdAt);
      const d0 = new Date(entry.createdAt);
      const entryISO = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}T12:00:00`;
      const starts = (state().cycleStarts || []).filter((st) => day(st) <= entryDay && day(st) !== entryDay).sort();
      const last = starts[starts.length - 1];
      const suggested = last ? entryDay - day(last) + 1 : null;
      const showSuggest = suggested && suggested <= CONFIG.cycleSuggestMaxDays && suggested !== ex.cycle;
      p.innerHTML = `<div class="row">
          <input class="input cycle-input" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="2" placeholder="Day" value="${ex.cycle || ''}" aria-label="Cycle day">
          ${showSuggest ? `<button class="btn small" data-a="suggest">Day ${suggested}</button>` : ''}
          ${ex.cycle ? '<button class="btn small" data-a="clr">Clear</button>' : ''}
        </div>`;
      const inp = p.querySelector('input');
      const setDay = async (n) => {
        n = n > 0 ? Math.min(99, Math.round(n)) : null;
        const others = (state().cycleStarts || []).filter((st) => day(st) !== entryDay);
        const next = n === 1 ? [...others, entryISO].sort() : others;
        if (next.length !== (state().cycleStarts || []).length || n === 1) { state().cycleStarts = next; await S.saveSettings(); }
        setEx('cycle', n);
      };
      // Save as you type; redraw only when you're done so the keyboard stays open.
      let t;
      inp.oninput = () => {
        inp.value = inp.value.replace(/\D/g, '').slice(0, 2);
        clearTimeout(t);
        t = setTimeout(() => {
          const n = +inp.value || null;
          ex.cycle = n || undefined; if (!n) delete ex.cycle;
          save(true);
        }, 400);
      };
      inp.onchange = () => { clearTimeout(t); setDay(+inp.value); };
      inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } };
      p.querySelector('[data-a=suggest]')?.addEventListener('click', () => setDay(suggested));
      p.querySelector('[data-a=clr]')?.addEventListener('click', () => setDay(0));
    }
    if (openExtra === 'words') {
      p.innerHTML = `<div class="row"><span>${wordCount()} words</span><div class="grow"></div>
        <label class="switch"><input type="checkbox" ${ex.words ? 'checked' : ''}><span></span> Show on entry</label></div>`;
      p.querySelector('input').onchange = (e) => setEx('words', e.target.checked);
    }
  }
  const geo = () => new Promise((res, rej) => (nativeUI.expect(), navigator.geolocation)
    ? navigator.geolocation.getCurrentPosition((p) => res(p.coords), rej, { timeout: 10000, maximumAge: 600000 })
    : rej(new Error('no geo')));
  const wordCount = () => (plainText(body.innerHTML).match(/\S+/g) || []).length;

  // ---------- saving + history ----------
  function snapshot() { return { t: Date.now(), html: body.innerHTML, title: title.value }; }

  function scheduleSave() {
    $('.saved').textContent = '';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => save(), CONFIG.autosaveDelayMs);
  }

  async function save(metaOnly = false) {
    clearTimeout(saveTimer);
    if (!metaOnly) {
      normalize();
      const html = sanitize(body.innerHTML);
      if (html === entry.body && title.value === entry.title) return;
      entry.body = html;
      entry.title = title.value;
      pushHistory();
    }
    await S.saveEntry(entry);
    $('.saved').textContent = 'Saved';
    if (openExtra === 'words') renderPanel();
    if (entry.extras?.words) renderExtras();
  }

  function pushHistory() {
    const snap = snapshot();
    snap.html = entry.body;
    history.steps = history.steps.slice(0, history.index + 1);
    history.steps.push(snap);
    history.index = history.steps.length - 1;
    S.saveHistory(entry.id, history);
  }

  function applyStep(i) {
    if (i < 0 || i >= history.steps.length) { toast(i < 0 ? 'Nothing older to undo (24-hour limit)' : 'Nothing to redo'); return; }
    history.index = i;
    const st = history.steps[i];
    body.innerHTML = st.html; title.value = st.title; fitTitle();
    entry.body = st.html; entry.title = st.title;
    S.saveEntry(entry); S.saveHistory(entry.id, history);
    placeCaretEnd();
  }
  const undo = () => { flushPending(); applyStep(history.index - 1); };
  const redo = () => applyStep(history.index + 1);
  function flushPending() {
    if (!saveTimer) return;
    clearTimeout(saveTimer); saveTimer = null;
    normalize();
    const html = sanitize(body.innerHTML);
    if (html !== entry.body || title.value !== entry.title) {
      entry.body = html; entry.title = title.value; pushHistory(); S.saveEntry(entry);
    }
  }

  // ---------- formatting ----------
  const exec = (cmd, val) => document.execCommand(cmd, false, val);
  function keepFocus(e) { e.preventDefault(); }
  function rememberRange() {
    const sel = getSelection();
    if (sel.rangeCount && body.contains(sel.anchorNode)) savedRange = sel.getRangeAt(0).cloneRange();
  }
  function restoreRange() {
    if (document.activeElement !== body) body.focus();
    if (savedRange && !body.contains(getSelection().anchorNode)) { const s = getSelection(); s.removeAllRanges(); s.addRange(savedRange); }
  }
  const closest = (sel) => {
    const n = getSelection().anchorNode;
    const elx = n && (n.nodeType === 1 ? n : n.parentElement);
    return elx && body.contains(elx) ? elx.closest(sel) : null;
  };

  async function run(cmd) {
    if (cmd === 'undo') return undo();
    if (cmd === 'redo') return redo();
    restoreRange();
    switch (cmd) {
      case 'bold': exec('bold'); break;
      case 'italic': exec('italic'); break;
      case 'underline': exec('underline'); break;
      case 'strike': exec('strikeThrough'); break;
      case 'highlight': toggleMark(); break;
      case 'link': {
        rememberRange();
        const existing = closest('a');
        const url = await promptDialog(existing ? 'Edit link' : 'Add link', { value: existing?.getAttribute('href') || 'https://', type: 'url', ok: 'Save' });
        restoreRange();
        if (url === null) return;
        if (!url.trim() || url === 'https://') exec('unlink');
        else if (getSelection().isCollapsed && !existing) exec('insertHTML', `<a href="${esc(url)}">${esc(url)}</a>`);
        else exec('createLink', url.trim());
        break;
      }
      case 'heading': exec('formatBlock', closest('h2') ? 'p' : 'h2'); break;
      case 'subheading': exec('formatBlock', closest('h3') ? 'p' : 'h3'); break;
      case 'body': exec('formatBlock', 'p'); break;
      case 'bullets': {
        const ul = closest('ul');
        if (ul?.classList.contains('checklist')) { ul.classList.remove('checklist'); ul.querySelectorAll('li').forEach((li) => li.removeAttribute('data-checked')); }
        else exec('insertUnorderedList');
        break;
      }
      case 'numbers': exec('insertOrderedList'); break;
      case 'checklist': {
        const ul = closest('ul');
        if (ul?.classList.contains('checklist')) { exec('insertUnorderedList'); }
        else if (ul) ul.classList.add('checklist');
        else { exec('insertUnorderedList'); closest('ul')?.classList.add('checklist'); }
        break;
      }
      case 'indent': exec('indent'); break;
      case 'outdent': exec('outdent'); break;
    }
    // Inline styles on a bare caret are "pending" until you type; moving the selection would drop them.
    if (!['bold', 'italic', 'underline', 'strike'].includes(cmd)) normalize();
    updateToolbarState();
    scheduleSave();
  }

  function toggleMark() {
    const m = closest('mark');
    if (m) { m.replaceWith(...m.childNodes); return; }
    const sel = getSelection();
    if (!sel.rangeCount || sel.isCollapsed) { toast('Select text to highlight'); return; }
    const r = sel.getRangeAt(0);
    const mark = document.createElement('mark');
    mark.appendChild(r.extractContents());
    r.insertNode(mark);
    sel.removeAllRanges();
    const nr = document.createRange(); nr.selectNodeContents(mark); sel.addRange(nr);
  }

  // Lists nested inside a checklist stay checklists; stray wrappers become paragraphs.
  function normalize() {
    const sel = getSelection();
    const keep = sel.rangeCount && body.contains(sel.anchorNode) ? [sel.anchorNode, sel.anchorOffset, sel.focusNode, sel.focusOffset] : null;
    const before = body.innerHTML;
    normalizeDom();
    if (body.innerHTML === before) return; // nothing moved: leave the caret (and pending bold/italic) alone
    if (keep && keep[0].isConnected && keep[2].isConnected) { try { sel.setBaseAndExtent(...keep); } catch { /* caret stays */ } }
  }
  function normalizeDom() {
    // Lists and headings never sit inside a paragraph.
    body.querySelectorAll('p > ul, p > ol, p > h2, p > h3, p > blockquote').forEach((blk) => {
      const p = blk.parentElement;
      const after = document.createElement('p');
      let n = blk.nextSibling;
      while (n) { const next = n.nextSibling; after.appendChild(n); n = next; }
      p.after(blk);
      if (after.textContent.trim()) blk.after(after);
      if (!p.textContent.trim() && !p.querySelector('img')) p.remove();
    });
    body.querySelectorAll('ul.checklist ul, ul.checklist ol').forEach((l) => {
      if (l.tagName === 'OL') { const u = document.createElement('ul'); u.append(...l.childNodes); l.replaceWith(u); l = u; }
      l.classList.add('checklist');
    });
    body.querySelectorAll('ul:not(.checklist) li[data-checked]').forEach((li) => li.removeAttribute('data-checked'));
    [...body.childNodes].forEach((n) => {
      if (n.nodeType === 3 && n.textContent.trim()) { const p = document.createElement('p'); n.replaceWith(p); p.appendChild(n); }
      if (n.nodeType === 1 && n.tagName === 'DIV') { const p = document.createElement('p'); p.append(...n.childNodes); n.replaceWith(p); }
    });
    if (!body.innerHTML.trim()) body.innerHTML = '<p><br></p>';
  }

  function uncheckAll() {
    const n = body.querySelectorAll('li[data-checked]').length;
    if (!n) { toast('Nothing is checked'); return; }
    body.querySelectorAll('li[data-checked]').forEach((li) => li.removeAttribute('data-checked'));
    save(); toast(`Unchecked ${n} item${n === 1 ? '' : 's'} — Undo brings them back`);
  }

  function updateToolbarState() {
    const q = (c) => { try { return document.queryCommandState(c); } catch { return false; } };
    const on = { bold: q('bold'), italic: q('italic'), underline: q('underline'), strike: q('strikeThrough'),
      highlight: !!closest('mark'), link: !!closest('a'), heading: !!closest('h2'), subheading: !!closest('h3'),
      checklist: !!closest('ul.checklist'), bullets: !!closest('ul:not(.checklist)'), numbers: !!closest('ol') };
    root.querySelectorAll('.tb').forEach((b) => b.classList.toggle('on', !!on[b.dataset.cmd]));
  }

  function placeCaretEnd() {
    body.focus();
    const r = document.createRange(); r.selectNodeContents(body); r.collapse(false);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  }

  // ---------- events ----------
  root.querySelectorAll('.tb').forEach((b) => {
    b.addEventListener('pointerdown', keepFocus);
    b.addEventListener('mousedown', keepFocus);
    b.addEventListener('click', () => run(b.dataset.cmd));
  });

  body.addEventListener('input', scheduleSave);
  // Long titles wrap onto more lines instead of being cut off.
  const fitTitle = () => { title.style.height = 'auto'; title.style.height = title.scrollHeight + 'px'; };
  title.addEventListener('input', () => { title.value = title.value.replace(/\n/g, ' '); fitTitle(); scheduleSave(); });
  requestAnimationFrame(fitTitle);
  title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); placeCaretEnd(); } });
  body.addEventListener('keyup', () => { rememberRange(); updateToolbarState(); });
  body.addEventListener('mouseup', () => { rememberRange(); updateToolbarState(); });
  document.addEventListener('selectionchange', onSel);
  function onSel() { if (body.isConnected && body.contains(getSelection().anchorNode)) { rememberRange(); updateToolbarState(); } }

  body.addEventListener('beforeinput', (e) => {
    if (e.inputType === 'historyUndo') { e.preventDefault(); undo(); }
    if (e.inputType === 'historyRedo') { e.preventDefault(); redo(); }
    if (e.inputType === 'insertParagraph') {
      // A new checklist line starts unchecked.
      setTimeout(() => { const li = closest('li'); if (li) li.removeAttribute('data-checked'); }, 0);
    }
  });

  body.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    else if (e.key === 'Tab') { e.preventDefault(); run(e.shiftKey ? 'outdent' : 'indent'); }
  });

  // Tapping the checkbox area of a checklist line toggles it.
  body.addEventListener('click', (e) => {
    const li = e.target.closest?.('ul.checklist > li');
    if (!li || !body.contains(li)) return;
    const rect = li.getBoundingClientRect();
    if (e.clientX - rect.left > 30) return;
    e.preventDefault();
    li.toggleAttribute('data-checked');
    if (li.hasAttribute('data-checked')) li.setAttribute('data-checked', '');
    save();
  });

  // Paste as plain text so outside formatting never sneaks in.
  body.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain');
    exec('insertText', text);
  });

  $('[data-a=back]').onclick = async () => { await flushAndLeave(); onBack(); };
  $('[data-a=menu]').onclick = async () => { flushPending(); onMenu(entry, api); };

  async function flushAndLeave() {
    flushPending();
    document.removeEventListener('selectionchange', onSel);
    if (vv) { vv.removeEventListener('resize', dockToKeyboard); vv.removeEventListener('scroll', dockToKeyboard); }
    document.documentElement.classList.remove('editing');
    // An untouched blank entry is not worth keeping.
    if (!entry.title.trim() && !plainText(entry.body) && !Object.keys(entry.extras || {}).length) {
      await S.destroyEntry(entry.id);
    }
  }

  // iPhone keyboard handling. The editor is pinned to the *visible* part of the screen, so when
  // the keyboard opens the editor shrinks to fit above it: the toolbar sits on the keyboard, the
  // title bar stays at the top, and only the writing area scrolls. Without this, iPhone scrolls
  // the whole page and the toolbar ends up floating over the text.
  const vv = window.visualViewport;
  const ed = root.querySelector('.editor');
  const scroller = $('.editor-scroll');
  document.documentElement.classList.add('editing');
  function dockToKeyboard() {
    if (!vv || !ed.isConnected) return;
    ed.style.height = vv.height + 'px';
    ed.style.transform = `translateY(${vv.offsetTop}px)`;
    ed.classList.toggle('kb', window.innerHeight - vv.height > 80);
    if (window.scrollY) window.scrollTo(0, 0);
    keepCaretVisible();
  }
  // Scroll the writing area (not the page) so the line you're typing on stays in view.
  function keepCaretVisible() {
    const sel = getSelection();
    if (!sel.rangeCount || !scroller.contains(sel.anchorNode)) return;
    let r = sel.getRangeAt(0).getClientRects()[0];
    if (!r) { const n = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement; r = n?.getBoundingClientRect(); }
    if (!r) return;
    const box = scroller.getBoundingClientRect();
    const pad = 24;
    if (r.bottom > box.bottom - pad) scroller.scrollTop += r.bottom - box.bottom + pad;
    else if (r.top < box.top + pad) scroller.scrollTop -= box.top + pad - r.top;
  }
  if (vv) { vv.addEventListener('resize', dockToKeyboard); vv.addEventListener('scroll', dockToKeyboard); }
  body.addEventListener('input', () => requestAnimationFrame(keepCaretVisible));
  dockToKeyboard();

  const api = {
    insertTemplate(t) {
      restoreRange();
      if (!plainText(body.innerHTML)) body.innerHTML = t.body; else exec('insertHTML', t.body);
      normalize(); save();
    },
    refresh() { renderMeta(); renderExtras(); },
    uncheckAll,
    flushAndLeave,
  };

  // Load history, seeding it with the current state as the oldest step.
  S.loadHistory(entry.id).then((hh) => {
    history = hh;
    if (!history.steps.length) { history.steps.push({ t: Date.now(), html: entry.body, title: entry.title }); history.index = 0; }
  });

  renderMeta(); renderExtras();
  if (!entry.title && !plainText(entry.body)) title.focus();
  return api;
}

// Menu shown from the ⋯ button.
export function entryMenu(entry, api, handlers) {
  return sheet(entry.title || 'Entry options', (body, close) => {
    const items = [
      ['pin', entry.pinned ? 'Unpin' : 'Pin to dashboard', 'pin'],
      ['template', 'Insert template', 'insertTemplate'],
      ['template', 'Save as template', 'saveTemplate'],
      ['copy', 'Duplicate', 'duplicate'],
      ...(entry.type === 'checklist' ? [['check', 'Uncheck all', 'uncheck']] : []),
      [entry.hiddenFromOnThisDay ? 'eye' : 'eyeOff', entry.hiddenFromOnThisDay ? 'Show in On This Day' : 'Hide from On This Day', 'hideOTD'],
      ['trash', 'Move to Trash', 'trash'],
    ];
    body.innerHTML = `<div class="menu">${items.map(([ic, label, a]) =>
      `<button class="menu-item ${a === 'trash' ? 'danger-text' : ''}" data-a="${a}">${icon(ic)}<span>${esc(label)}</span></button>`).join('')}</div>`;
    body.querySelectorAll('[data-a]').forEach((b) => (b.onclick = () => { close(); handlers[b.dataset.a]?.(entry, api); }));
  });
}

export { confirmDialog };
