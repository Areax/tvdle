// Shared browser helpers for the movie game and the Make-your-own page: element builder,
// screen-reader announcements, copy and share, dialogs, and the search box with its list.

export const $ = (id) => document.getElementById(id);

export const SVG_X = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>';
export const SVG_CHECK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7"></path></svg>';

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'style') Object.assign(el.style, v);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export function makeAnnouncer(live) {
  let timer = 0;
  return (msg) => {
    clearTimeout(timer);
    live.textContent = '';
    timer = setTimeout(() => { live.textContent = msg; }, 60);
  };
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through */ }
  try {
    const ta = h('textarea', { readonly: true, style: { position: 'fixed', top: '-1000px', opacity: '0' } });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

// Shares through the system sheet where there is one, else copies. `say` gets the outcome.
export async function shareOrCopy(text, say) {
  if (navigator.share) {
    try {
      await navigator.share({ text });
      say('Shared.');
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  if (await copyText(text)) say('Copied to clipboard.');
  else {
    say('Could not copy. Here is the text to copy by hand.');
    window.prompt('Copy this:', text);
  }
}

export function displayUrl(url) {
  return String(url).split('#')[0].replace(/^https?:\/\//, '').replace(/\/index\.html/, '/').replace(/\/$/, '').replace(/\/\?/, '?');
}

/* ---------- dialogs ---------- */

// Wires every <dialog> on the page. onOpen(dialog) runs before it shows; onClosed(dialog)
// after it closes. Returns { open, close }.
export function setupDialogs({ onOpen, onClosed } = {}) {
  let lastFocus = null;
  let openDlg = null;
  const focusables = (d) => [...d.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')]
    .filter((el) => el.offsetParent !== null || el === document.activeElement);

  function closed(d) {
    if (openDlg !== d) return;
    openDlg = null;
    if (onClosed) onClosed(d);
    if (lastFocus && document.contains(lastFocus) && lastFocus !== document.body) lastFocus.focus();
  }
  function open(d) {
    if (d.open) return;
    if (onOpen) onOpen(d);
    lastFocus = document.activeElement;
    openDlg = d;
    if (typeof d.showModal === 'function') d.showModal();
    else d.setAttribute('open', '');
    const title = d.querySelector('h2');
    if (title) { title.setAttribute('tabindex', '-1'); title.focus(); }
  }
  function close(d) {
    if (typeof d.close === 'function' && d.open) d.close();
    else d.removeAttribute('open');
    closed(d); // some embedded browsers deliver the close event late or not at all
  }
  for (const d of document.querySelectorAll('dialog')) {
    d.addEventListener('close', () => closed(d));
    d.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]')) { close(d); return; }
      if (e.target === d) {
        const r = d.getBoundingClientRect();
        const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
        if (!inside) close(d);
      }
    });
    d.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(d); return; }
      if (e.key !== 'Tab') return;
      const f = focusables(d);
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || !d.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !d.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    });
  }
  return { open, close };
}

/* ---------- search box with a list ---------- */

export const docked = () => document.body.classList.contains('docked');

// A combobox: `search(query)` returns the items to offer, `label(item)` gives
// { title, note? } for a row, `onPick(item)` runs when one is chosen.
// Returns { close, refresh }.
export function createCombo({ input, list, noMatch, search, label, onPick, announce }) {
  const state = { opts: [], active: -1, pointer: false };
  let countTimer = 0;

  function close() {
    list.hidden = true;
    noMatch.hidden = true;
    list.replaceChildren();
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    state.opts = [];
    state.active = -1;
  }

  // On phones the box is docked to the bottom of the screen (body.docked): the list opens
  // upward, so the page never has to scroll to make room for it.
  function fit() {
    const vv = window.visualViewport;
    const rect = input.getBoundingClientRect();
    const avail = docked()
      ? rect.top - (vv ? vv.offsetTop : 0) - 18
      : (vv ? vv.offsetTop + vv.height : window.innerHeight) - rect.bottom - 18;
    list.style.maxHeight = Math.max(132, Math.min(264, Math.floor(avail))) + 'px';
  }

  // Scrolls the list (and only the list) so `li` is visible.
  function keep(li) {
    const top = li.offsetTop;
    const bottom = top + li.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }

  function setActive(i) {
    state.active = i;
    const items = list.querySelectorAll('li');
    items.forEach((li, k) => li.setAttribute('aria-selected', k === i ? 'true' : 'false'));
    if (i >= 0 && items[i]) {
      input.setAttribute('aria-activedescendant', items[i].id);
      keep(items[i]);
    } else input.removeAttribute('aria-activedescendant');
  }

  function refresh() {
    const q = input.value;
    if (!q.trim()) return close();
    state.opts = search(q);
    state.active = -1;
    input.removeAttribute('aria-activedescendant');
    clearTimeout(countTimer);
    if (!state.opts.length) {
      list.hidden = true;
      list.replaceChildren();
      input.setAttribute('aria-expanded', 'false');
      noMatch.hidden = false;
      countTimer = setTimeout(() => announce('No match in the list.'), 400);
      return;
    }
    noMatch.hidden = true;
    list.replaceChildren(...state.opts.map((item, i) => {
      const { title, note } = label(item);
      return h('li', { role: 'option', id: list.id + '-opt-' + i, 'data-i': String(i), 'aria-selected': 'false' },
        h('span', null, title), note ? h('span', { class: 'alias' }, note) : null);
    }));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    fit();
    setActive(0); // the best match is highlighted straight away, so Enter picks it
    const k = state.opts.length;
    const top = label(state.opts[0]).title;
    countTimer = setTimeout(() => announce(k + (k === 1 ? ' match. ' : ' matches. ') + top + ' is highlighted. Press Enter to choose it, or use the arrow keys.'), 400);
  }

  function choose(i) {
    const item = state.opts[i];
    if (item) onPick(item);
  }

  input.addEventListener('input', refresh);
  input.addEventListener('focus', () => { if (input.value.trim()) refresh(); });
  input.addEventListener('blur', () => setTimeout(() => {
    if (document.activeElement !== input && !state.pointer) close();
  }, 150));
  input.addEventListener('keydown', (e) => {
    const open = !list.hidden && state.opts.length > 0;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        if (!open) { refresh(); return; }
        setActive((state.active + 1) % state.opts.length);
        return;
      case 'ArrowUp':
        e.preventDefault();
        if (open) setActive(state.active <= 0 ? state.opts.length - 1 : state.active - 1);
        return;
      case 'Enter':
        e.preventDefault();
        if (open) choose(state.active >= 0 ? state.active : 0);
        return;
      case 'Escape':
        if (open || !noMatch.hidden) { e.preventDefault(); close(); }
        else if (input.value) { e.preventDefault(); input.value = ''; }
        return;
      case 'Tab':
        close();
        return;
      default:
    }
  });
  list.addEventListener('pointerdown', (e) => { state.pointer = true; e.preventDefault(); });
  list.addEventListener('mousedown', (e) => e.preventDefault());
  const release = () => setTimeout(() => {
    state.pointer = false;
    if (document.activeElement !== input) close();
  }, 400);
  document.addEventListener('pointerup', () => { if (state.pointer) release(); });
  document.addEventListener('pointercancel', () => { if (state.pointer) release(); });
  list.addEventListener('click', (e) => {
    const li = e.target.closest('li[data-i]');
    state.pointer = false;
    if (li) choose(Number(li.dataset.i));
  });

  // Keeps a docked box just above the on-screen keyboard. Browsers that shrink only the
  // visual viewport (iOS Safari) would otherwise leave a bottom-fixed bar under the keyboard.
  if (window.visualViewport) {
    const follow = () => {
      const vv = window.visualViewport;
      const gap = docked() ? Math.max(0, document.documentElement.clientHeight - vv.height - vv.offsetTop) : 0;
      document.documentElement.style.setProperty('--kb', Math.round(gap) + 'px');
      if (!list.hidden) fit();
    };
    window.visualViewport.addEventListener('resize', follow);
    window.visualViewport.addEventListener('scroll', follow);
  }

  return { close, refresh };
}
