// Entry editor: title, rich text body, two-row toolbar, extras bar, autosave, 24-hour undo.
import { CONFIG } from '../config.js';
import * as S from './store.js';
import { sanitize } from './sanitize.js';
import { icon } from './icons.js';
import { esc, h, sheet, promptDialog, confirmDialog, toast, fmtDate, plainText, nativeUI } from './ui.js';

const LABELS = {
  bold: 'Bold', italic: 'Italic', underline: 'Underline', strike: 'Strikethrough', highlight: 'Highlight', link: 'Link',
  heading: 'Heading', subheading: 'Subheading', body: 'Body text', bullets: 'Bulleted list', numbers: 'Numbered list',
  checklist: 'Checklist', indent: 'Indent', outdent: 'Unindent', undo: 'Undo', redo: 'Redo', entrylink: 'Link to another entry', spacing: 'Spacing',
};

const WEATHER = { 0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Fog', 51: 'Drizzle', 53: 'Drizzle', 55: 'Drizzle',
  61: 'Rain', 63: 'Rain', 65: 'Heavy rain', 71: 'Snow', 73: 'Snow', 75: 'Heavy snow', 80: 'Showers', 81: 'Showers', 82: 'Heavy showers', 95: 'Thunderstorm', 96: 'Thunderstorm', 99: 'Thunderstorm' };

export function openEditor(root, entry, { onBack, onMenu, onCollections, onOpenEntry }) {
  let history = { steps: [], index: -1 };
  let saveTimer = null;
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
      <div class="lock-bar small" hidden></div>
      <div class="meta-line small soft"></div>
      <button class="meta-line2 small soft" hidden aria-label="Edit location and weather"></button>
      <div class="meta-extras small" hidden></div>
      <button class="meta-cols small" hidden aria-label="Collections"></button>
      <div class="reusable-row"></div>
      <div class="body" contenteditable="true" spellcheck="true" aria-label="Entry text"></div>
      <div class="backlinks"></div>
    </div>
    <div class="dock">
      <div class="toolbar">${CONFIG.toolbar.map((row) => `<div class="tb-row">${row.map((c) =>
        `<button class="tb" data-cmd="${c}" aria-label="${LABELS[c]}" title="${LABELS[c]}">${icon(c)}</button>`).join('')}</div>`).join('')}</div>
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
    // Date and time on the left (cut off with … if space runs out); word count on the right.
    $('.meta-line').innerHTML = `<span class="meta-left">${esc(fmtDate(entry.createdAt))} · ${esc(S.timeLabel(entry.createdAt))}${entry.pinned ? ` · ${icon('pin', 14)} Pinned` : ''}</span>${state().showWordCount !== false ? '<span class="meta-words"></span>' : ''}`;
    updateWordCount();
    renderPlace();
    renderCols();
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
  // Soft lock: journal entries older than CONFIG.softLockYears open read-only. Reusable
  // checklists never lock. "Edit anyway" unlocks just this visit.
  let unlockedNow = false;
  const locked = () => !unlockedNow && entry.type === 'journal' && !entry.reusable &&
    Date.now() - Date.parse(entry.createdAt) > CONFIG.softLockYears * 365.25 * 864e5;
  function applyLock() {
    const l = locked();
    body.contentEditable = l ? 'false' : 'true';
    title.readOnly = l;
    root.querySelector('.editor').classList.toggle('locked', l);
    const bar = $('.lock-bar');
    bar.hidden = !l;
    if (l) {
      bar.innerHTML = `<span>${icon('lock', 14)} Read-only · over ${CONFIG.softLockYears} years old</span><button class="btn small" data-a="unlock">Edit anyway</button>`;
      bar.querySelector('[data-a=unlock]').onclick = () => { unlockedNow = true; applyLock(); renderMeta(); body.focus(); };
    }
  }

  // ---------- extras ----------
  // Mood and cycle day: a quiet line under location/weather. "+ Mood" until set, then the value.
  function renderExtras() {
    const ex = entry.extras || {};
    // Checklists are practical lists, so they skip mood and cycle day.
    const on = entry.type === 'checklist' ? [] : extrasOn();
    const parts = [];
    if (on.includes('mood')) parts.push(`<button class="mx ${ex.mood ? 'set' : ''}" data-x="mood">${ex.mood ? esc(ex.mood) : '+ Mood'}</button>`);
    if (on.includes('cycle')) parts.push(`<button class="mx ${ex.cycle ? 'set' : ''}" data-x="cycle">${ex.cycle ? `Cycle day ${ex.cycle}` : '+ Cycle day'}</button>`);
    const el = $('.meta-extras');
    el.innerHTML = parts.join('<span class="faint"> · </span>');
    el.hidden = !parts.length;
    el.querySelectorAll('[data-x]').forEach((b) => (b.onclick = () => (b.dataset.x === 'mood' ? pickMood() : pickCycle())));
  }
  const setEx = (k, v) => { const ex = entry.extras || (entry.extras = {}); if (v) ex[k] = v; else delete ex[k]; save(true); renderExtras(); };

  function pickMood() {
    const ex = entry.extras || {};
    return sheet('Mood', (b, close) => {
      const draw = () => {
        const words = state().moodWords || [];
        b.innerHTML = `<div class="chips">${words.map((w) => `<button class="chip pick ${ex.mood === w ? 'on' : ''}" data-w="${esc(w)}">${esc(w)}</button>`).join('')}
          <button class="chip add" data-a="add">${icon('plus', 14)} Add word</button></div>
          <div class="row end">${ex.mood ? '<button class="btn" data-a="clr">Clear</button>' : ''}<button class="btn" data-a="done">Done</button></div>`;
        b.querySelectorAll('[data-w]').forEach((x) => (x.onclick = () => { setEx('mood', ex.mood === x.dataset.w ? null : x.dataset.w); close(); }));
        b.querySelector('[data-a=add]').onclick = async () => {
          const w = (await promptDialog('Add a mood word', { placeholder: 'Content', ok: 'Add' }))?.trim();
          if (!w) return;
          if (!words.includes(w)) { state().moodWords = [...words, w]; await S.saveSettings(); }
          setEx('mood', w); close();
        };
        b.querySelector('[data-a=clr]')?.addEventListener('click', () => { setEx('mood', null); close(); });
        b.querySelector('[data-a=done]').onclick = () => close();
      };
      draw();
    });
  }

  function pickCycle() {
    const ex = entry.extras || {};
    return sheet('Cycle day', (b, close) => {
      b.innerHTML = `<form class="row"><input class="input cycle-input" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="2" placeholder="0" value="${ex.cycle || ''}" aria-label="Cycle day">
        <div class="grow"></div>${ex.cycle ? '<button type="button" class="btn" data-a="clr">Clear</button>' : ''}<button class="btn primary">Save</button></form>`;
      const inp = b.querySelector('input');
      inp.oninput = () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 2); };
      b.querySelector('form').onsubmit = (e) => { e.preventDefault(); setEx('cycle', +inp.value || null); close(); };
      b.querySelector('[data-a=clr]')?.addEventListener('click', () => { setEx('cycle', null); close(); });
      setTimeout(() => inp.focus(), 50);
    });
  }
  const geo = () => new Promise((res, rej) => (nativeUI.expect(), navigator.geolocation)
    ? navigator.geolocation.getCurrentPosition((p) => res(p.coords), rej, { timeout: 10000, maximumAge: 600000 })
    : rej(new Error('no geo')));
  const wordCount = () => (plainText(body.innerHTML).match(/\S+/g) || []).length;
  function updateWordCount() {
    const el = $('.meta-words'); if (!el) return;
    const n = wordCount();
    el.textContent = `${n.toLocaleString()} word${n === 1 ? '' : 's'}`;
  }

  // ---------- saving + history ----------
  function snapshot() { return { t: Date.now(), html: body.innerHTML, title: title.value }; }

  function scheduleSave() {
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
    const flag = $('.saved');
    try {
      await S.saveEntry(entry);
      if (flag.textContent) { flag.textContent = ''; flag.onclick = null; }
    } catch (e) {
      flag.textContent = 'Not saved · retry';
      flag.onclick = () => save(true);
      return;
    }
    updateWordCount();
    renderPlace();
  }

  // Spacing for the selected text (or the paragraph the cursor is in).
  function pickSpacing() {
    return sheet('Spacing', (b, close) => {
      const chips = (map, kind) => Object.entries(map).map(([v, l]) => `<button class="chip pick" data-${kind}="${v}">${esc(l)}</button>`).join('');
      b.innerHTML = `<p class="small soft">For the selected text, or the paragraph your cursor is in.</p>
        <label class="lbl">Line spacing</label><div class="chips">${chips(CONFIG.lineSpacing, 'lh')}</div>
        <label class="lbl" style="margin-top:.8rem;display:block">Paragraph spacing</label><div class="chips">${chips(CONFIG.paragraphSpacing, 'ps')}</div>
        <div class="row end"><button class="btn" data-a="reset">Back to default</button><button class="btn" data-a="done">Done</button></div>`;
      b.querySelectorAll('[data-lh]').forEach((x) => (x.onclick = () => close({ lh: x.dataset.lh })));
      b.querySelectorAll('[data-ps]').forEach((x) => (x.onclick = () => close({ ps: x.dataset.ps })));
      b.querySelector('[data-a=reset]').onclick = () => close({ reset: true });
      b.querySelector('[data-a=done]').onclick = () => close(null);
    });
  }
  function applySpacing(range, pick) {
    const blocks = [...body.querySelectorAll('p,h2,h3,li,blockquote')].filter((el) => {
      if (!range) return false;
      try { return range.intersectsNode(el); } catch { return false; }
    });
    // Caret only: just its own paragraph (the innermost block holding it).
    let targets = blocks;
    if (range?.collapsed) {
      const n = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
      const own = n?.closest('p,h2,h3,li,blockquote');
      targets = own && body.contains(own) ? [own] : [];
    }
    if (!targets.length) { toast('Put the cursor in a paragraph first'); return; }
    for (const el of targets) {
      if (pick.reset) { el.removeAttribute('data-lh'); el.removeAttribute('data-ps'); }
      if (pick.lh) el.setAttribute('data-lh', pick.lh);
      if (pick.ps) el.setAttribute('data-ps', pick.ps);
    }
  }

  // Link to another entry: pick it from a searchable list (no special typing to remember).
  function pickEntry() {
    return sheet('Link to an entry', (b, close) => {
      b.innerHTML = `<input class="input" type="search" placeholder="Search titles" aria-label="Search entries"><div class="menu pick-list"></div>`;
      const inp = b.querySelector('input'), out = b.querySelector('.pick-list');
      const draw = () => {
        const q = inp.value.trim().toLowerCase();
        const list = S.liveEntries().filter((e) => e.id !== entry.id && (!q || (e.title || '').toLowerCase().includes(q))).sort(S.byNewest).slice(0, 40);
        out.innerHTML = list.length ? list.map((e) => `<button class="menu-item" data-id="${e.id}">${icon(e.type === 'checklist' ? 'checklist' : 'journal', 18)}<span class="grow">${esc(e.title || 'Untitled')}</span><span class="small faint">${esc(fmtDate(e.createdAt, { month: 'short', day: 'numeric', year: '2-digit' }))}</span></button>`).join('') : '<p class="small faint">No matching entries.</p>';
        out.querySelectorAll('[data-id]').forEach((x) => (x.onclick = () => close(S.state.entries.get(x.dataset.id))));
      };
      inp.oninput = draw; draw();
      setTimeout(() => inp.focus(), 50);
    });
  }
  // "Linked from": every entry that links here.
  function renderBacklinks() {
    const from = S.liveEntries().filter((e) => e.id !== entry.id && e.body.includes(`#/entry/${entry.id}"`)).sort(S.byNewest);
    $('.backlinks').innerHTML = from.length ? `<h2 class="sec">Linked from</h2><div class="list">${from.map((e) =>
      `<a class="row-item" href="#/entry/${e.id}">${icon(e.type === 'checklist' ? 'checklist' : 'journal', 18)}<span class="ri-main"><span class="ri-title">${esc(e.title || 'Untitled')}</span><span class="ri-sub small soft">${esc(fmtDate(e.createdAt))}</span></span></a>`).join('')}</div>` : '';
    $('.backlinks').querySelectorAll('a').forEach((a) => (a.onclick = (ev) => { ev.preventDefault(); onOpenEntry?.(a.getAttribute('href').slice(8)); }));
  }
  // Tapping a link to another entry opens it.
  body.addEventListener('click', (ev) => {
    const a = ev.target.closest?.('a[href^="#/entry/"]');
    if (!a) return;
    ev.preventDefault();
    onOpenEntry?.(a.getAttribute('href').slice(8));
  });

  // Collections this entry is in, as a quiet line. Tap to change.
  function renderCols() {
    const el = $('.meta-cols');
    const names = (entry.collectionIds || []).map((id) => S.state.collections.get(id)?.name).filter(Boolean);
    el.hidden = !names.length;
    el.innerHTML = names.length ? `${icon('folder', 14)}<span>${esc(names.join(', '))}</span>` : '';
  }
  $('.meta-cols').onclick = () => onCollections?.(entry, api);

  // Location and weather: a plain line under the date, filled in automatically for new entries.
  function renderPlace() {
    const ex = entry.extras || {};
    const el = $('.meta-line2');
    const text = [ex.location, ex.weather].filter(Boolean).join(' · ');
    el.hidden = !text;
    el.textContent = text;
  }
  $('.meta-line2').onclick = () => editPlace();
  async function editPlace() {
    const ex = entry.extras || (entry.extras = {});
    const res = await sheet('Location and weather', (b, close) => {
      b.innerHTML = `<form class="stack"><label class="lbl">Location</label><input class="input" name="loc" placeholder="Jacksonville, FL" value="${esc(ex.location || '')}">
        <label class="lbl">Weather</label><input class="input" name="wx" placeholder="72°F, Partly cloudy" value="${esc(ex.weather || '')}">
        <div class="row end"><button type="button" class="btn" data-a="c">Cancel</button><button class="btn primary">Save</button></div></form>`;
      b.querySelector('[data-a=c]').onclick = () => close(null);
      b.querySelector('form').onsubmit = (e) => { e.preventDefault(); close({ loc: b.querySelector('[name=loc]').value.trim(), wx: b.querySelector('[name=wx]').value.trim() }); };
    });
    if (!res) return;
    if (res.loc) ex.location = res.loc; else delete ex.location;
    if (res.wx) ex.weather = res.wx; else delete ex.weather;
    ex.placeEdited = true;
    renderPlace(); save(true);
  }
  async function autoPlace() {
    const set = state();
    const wantLoc = set.autoLocation !== false, wantWx = set.autoWeather !== false;
    const ex = entry.extras || (entry.extras = {});
    const fresh = Date.now() - Date.parse(entry.createdAt) < 5 * 60000 && !entry.sourceId;
    if (!fresh || ex.placeEdited || (!wantLoc || ex.location) && (!wantWx || ex.weather)) return;
    try {
      const { latitude, longitude } = await geo();
      const jobs = [];
      if (wantLoc && !ex.location) jobs.push(fetch(CONFIG.placeUrl(latitude, longitude)).then((r) => r.json()).then((r) => {
        const place = [r.city || r.locality, r.principalSubdivisionCode?.split('-')[1] || r.principalSubdivision].filter(Boolean).join(', ');
        if (place) ex.location = place;
      }).catch(() => {}));
      if (wantWx && !ex.weather) jobs.push(fetch(CONFIG.weatherUrl(latitude, longitude)).then((r) => r.json()).then((r) => {
        ex.weather = `${Math.round(r.current.temperature_2m)}°F, ${WEATHER[r.current.weather_code] || 'Mixed'}`;
      }).catch(() => {}));
      await Promise.all(jobs);
      if (!body.isConnected) return;
      renderPlace();
      if (ex.location || ex.weather) S.saveEntry(entry, { touch: false });
    } catch { /* no permission or offline: leave it blank */ }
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
  // Put the caret back where it was before a dialog took focus (focusing alone jumps to the start).
  function restoreRange() {
    const wasHere = document.activeElement === body && body.contains(getSelection().anchorNode);
    if (document.activeElement !== body) body.focus();
    if (savedRange && !wasHere) { const s = getSelection(); s.removeAllRanges(); s.addRange(savedRange); }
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
      case 'spacing': {
        rememberRange();
        const range = savedRange;
        const pick = await pickSpacing();
        restoreRange();
        if (!pick) return;
        applySpacing(range, pick);
        break;
      }
      case 'entrylink': {
        rememberRange();
        const target = await pickEntry();
        restoreRange();
        if (!target) return;
        exec('insertHTML', `<a href="#/entry/${target.id}">${esc(target.title || 'Untitled')}</a>&nbsp;`);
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
  // Drop the right-edge fade once the toolbar is scrolled to the end.
  root.querySelectorAll('.tb-row').forEach((r) => r.addEventListener('scroll', () => r.classList.toggle('at-end', r.scrollLeft + r.clientWidth >= r.scrollWidth - 4), { passive: true }));
  root.querySelectorAll('.tb').forEach((b) => {
    b.addEventListener('pointerdown', keepFocus);
    b.addEventListener('mousedown', keepFocus);
    b.addEventListener('click', () => run(b.dataset.cmd));
  });

  // Toolbar shows only while you're typing in the entry text (not the title, not while reading).
  const edEl = root.querySelector('.editor');
  let hideTimer;
  body.addEventListener('focus', () => { clearTimeout(hideTimer); edEl.classList.add('typing'); });
  body.addEventListener('blur', () => { hideTimer = setTimeout(() => { if (document.activeElement !== body) edEl.classList.remove('typing'); }, 150); });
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
    // Laptop shortcuts (Ctrl on Windows, ⌘ on Mac). Ctrl+B / Ctrl+I / Ctrl+U are built in.
    else if (mod && e.shiftKey && e.key === '7') { e.preventDefault(); run('numbers'); }
    else if (mod && e.shiftKey && e.key === '8') { e.preventDefault(); run('bullets'); }
    else if (mod && e.shiftKey && e.key === '9') { e.preventDefault(); run('checklist'); }
    else if (mod && e.shiftKey && e.key.toLowerCase() === 'x') { e.preventDefault(); run('strike'); }
    else if (mod && e.shiftKey && e.key.toLowerCase() === 'h') { e.preventDefault(); run('highlight'); }
    else if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); run('link'); }
    else if (mod && e.altKey && (e.key === '1' || e.code === 'Digit1')) { e.preventDefault(); run('heading'); }
    else if (mod && e.altKey && (e.key === '2' || e.code === 'Digit2')) { e.preventDefault(); run('subheading'); }
    else if (mod && e.altKey && (e.key === '0' || e.code === 'Digit0')) { e.preventDefault(); run('body'); }
  });

  // Tapping the checkbox area of a checklist line toggles it.
  body.addEventListener('click', (e) => {
    const li = e.target.closest?.('ul.checklist > li');
    if (!li || !body.contains(li) || locked()) return;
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
    // Location and weather are filled in automatically, so they don't count as something you wrote.
    const yours = Object.keys(entry.extras || {}).filter((k) => !['location', 'weather', 'placeEdited'].includes(k));
    if (!entry.title.trim() && !plainText(entry.body) && !yours.length) {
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

  renderMeta(); renderExtras(); renderBacklinks();
  applyLock();
  autoPlace();
  if (!entry.title && !plainText(entry.body) && !locked()) title.focus();
  return api;
}

// Menu shown from the ⋯ button.
export function entryMenu(entry, api, handlers) {
  return sheet(entry.title || 'Entry options', (body, close) => {
    const items = [
      ['pin', entry.pinned ? 'Unpin' : 'Pin to dashboard', 'pin'],
      ['folder', 'Collections', 'collections'],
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
