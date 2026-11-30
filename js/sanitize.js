// Keeps entry bodies to a small, predictable set of tags so old entries always render the same.
const ALLOWED = {
  P: ['data-lh', 'data-ps'], BR: [], B: [], STRONG: [], I: [], EM: [], U: [], S: [], STRIKE: [], MARK: [],
  A: ['href'], H2: ['data-lh', 'data-ps'], H3: ['data-lh', 'data-ps'], UL: ['class'], OL: [], LI: ['data-checked', 'data-lh', 'data-ps'], BLOCKQUOTE: ['data-lh', 'data-ps'],
};
const RENAME = { STRONG: 'B', EM: 'I', STRIKE: 'S', DEL: 'S', H1: 'H2', H4: 'H3', H5: 'H3', H6: 'H3', DIV: 'P' };

export function sanitize(html) {
  const src = document.createElement('div');
  src.innerHTML = html;
  const out = document.createElement('div');
  copyChildren(src, out);
  // Never save a completely empty body.
  if (!out.innerHTML.trim()) out.innerHTML = '<p><br></p>';
  return out.innerHTML;
}

function copyChildren(from, to) {
  for (const n of [...from.childNodes]) {
    if (n.nodeType === 3) { to.appendChild(document.createTextNode(n.textContent)); continue; }
    if (n.nodeType !== 1) continue;
    let tag = RENAME[n.tagName] || n.tagName;
    // Chrome/Safari sometimes express formatting as styled spans; keep the meaning.
    if (tag === 'SPAN' || tag === 'FONT') {
      const st = n.getAttribute('style') || '';
      let target = to;
      const wraps = [];
      if (/font-weight:\s*(bold|[6-9]00)/.test(st)) wraps.push('B');
      if (/font-style:\s*italic/.test(st)) wraps.push('I');
      if (/underline/.test(st)) wraps.push('U');
      if (/line-through/.test(st)) wraps.push('S');
      if (/background-color/.test(st)) wraps.push('MARK');
      for (const w of wraps) { const e = document.createElement(w); target.appendChild(e); target = e; }
      copyChildren(n, target);
      continue;
    }
    if (!ALLOWED[tag]) { copyChildren(n, to); continue; }
    const e = document.createElement(tag);
    for (const attr of ALLOWED[tag]) {
      const v = n.getAttribute(attr);
      if (v == null) continue;
      if (attr === 'href' && !/^(https?:|mailto:|tel:)/i.test(v) && !/^#\/entry\/[\w-]+$/.test(v)) continue;
      if (attr === 'class' && v !== 'checklist') continue;
      if (attr === 'data-lh' && !['1', '1.15', '1.5', '2'].includes(v)) continue;
      if (attr === 'data-ps' && !['0', 's', 'm', 'l'].includes(v)) continue;
      e.setAttribute(attr, v);
    }
    if (tag === 'A' && !e.getAttribute('href')?.startsWith('#/entry/')) { e.setAttribute('target', '_blank'); e.setAttribute('rel', 'noopener'); }
    to.appendChild(e);
    copyChildren(n, e);
  }
}
