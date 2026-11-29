// Small UI helpers: escaping, dialogs, toasts. No browser alert/confirm/prompt.
export const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

// Generic sheet dialog. `build(body, close)` fills the body; resolves with whatever close() receives.
export function sheet(title, build) {
  return new Promise((resolve) => {
    const wrap = h(`<div class="sheet-wrap" role="dialog" aria-modal="true">
      <div class="sheet"><div class="sheet-head"><h2>${esc(title)}</h2></div><div class="sheet-body"></div></div></div>`);
    const close = (v) => { wrap.remove(); resolve(v); };
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(undefined); });
    document.body.appendChild(wrap);
    build(wrap.querySelector('.sheet-body'), close);
    wrap.querySelector('input,button')?.focus?.();
  });
}

export function confirmDialog(title, message, { ok = 'Confirm', cancel = 'Cancel', danger = false } = {}) {
  return sheet(title, (body, close) => {
    body.innerHTML = `<p class="soft">${esc(message)}</p>
      <div class="row end"><button class="btn" data-a="c">${esc(cancel)}</button>
      <button class="btn ${danger ? 'danger' : 'primary'}" data-a="o">${esc(ok)}</button></div>`;
    body.querySelector('[data-a=c]').onclick = () => close(false);
    body.querySelector('[data-a=o]').onclick = () => close(true);
  });
}

// Three-way choice, e.g. "Remove from collection" / "Also send to Trash".
export function choiceDialog(title, message, choices) {
  return sheet(title, (body, close) => {
    body.innerHTML = `<p class="soft">${esc(message)}</p><div class="stack"></div>`;
    const st = body.querySelector('.stack');
    choices.forEach((c) => {
      const b = h(`<button class="btn ${c.style || ''}">${esc(c.label)}</button>`);
      b.onclick = () => close(c.value);
      st.appendChild(b);
    });
  });
}

export function promptDialog(title, { label = '', value = '', placeholder = '', type = 'text', ok = 'Save', autocomplete = 'off' } = {}) {
  return sheet(title, (body, close) => {
    body.innerHTML = `<form><label class="lbl">${esc(label)}</label>
      <input class="input" type="${type}" value="${esc(value)}" placeholder="${esc(placeholder)}" autocomplete="${autocomplete}">
      <div class="row end"><button type="button" class="btn" data-a="c">Cancel</button><button class="btn primary">${esc(ok)}</button></div></form>`;
    const input = body.querySelector('input');
    body.querySelector('[data-a=c]').onclick = () => close(null);
    body.querySelector('form').onsubmit = (e) => { e.preventDefault(); close(input.value); };
    setTimeout(() => input.focus(), 50);
  });
}

let toastTimer;
// A slim banner along the bottom. Optional action, e.g. { label: 'Undo', run: fn }.
export function toast(msg, action) {
  let t = document.querySelector('.toast');
  if (!t) { t = h('<div class="toast" role="status"><span class="toast-msg"></span><button class="toast-act"></button></div>'); document.body.appendChild(t); }
  t.querySelector('.toast-msg').textContent = msg;
  const btn = t.querySelector('.toast-act');
  btn.hidden = !action;
  if (action) { btn.textContent = action.label; btn.onclick = () => { t.classList.remove('show'); action.run(); }; }
  // Sit just above the tab bar (or the editor toolbar) so nothing is covered.
  const place = () => {
    const under = document.querySelector('.tabbar') || document.querySelector('.editor .dock');
    t.style.bottom = under ? `${Math.max(0, window.innerHeight - under.getBoundingClientRect().top)}px` : '';
    t.classList.toggle('above-tabs', !!under);
  };
  place(); setTimeout(place, 120); // again after a screen change has drawn
  t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), action ? 5000 : 2600);
}

export const fmtDate = (iso, opts = { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) =>
  new Date(iso).toLocaleDateString(undefined, opts);

export function plainText(html) {
  const d = document.createElement('div');
  d.innerHTML = html;
  // Space before and after every block, so "Hiking boots" + nested "Extra socks" don't run together.
  d.querySelectorAll('li,p,h2,h3,br,blockquote,ul,ol').forEach((n) => { n.before(' '); n.after(' '); });
  return d.textContent.replace(/\s+/g, ' ').trim();
}

// iPhone fires window "blur" for system sheets too (Face ID, share sheet, file picker, permission
// prompts). Call nativeUI.expect() right before opening one so the privacy cover doesn't pop up.
export const nativeUI = {
  active: false,
  expect() {
    this.active = true;
    const off = () => setTimeout(() => { this.active = false; }, 300);
    window.addEventListener('focus', off, { once: true });
    setTimeout(() => { this.active = false; }, 120000);
  },
};
