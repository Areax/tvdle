// Navigation shared by every page: the two daily games and Make your own.
// Wide screens get a sidebar; phones get two tabs and a plus button in the top bar.
import { CONFIG } from './config.js';

const ITEMS = [
  { key: 'movies', label: 'Movies', sub: 'Daily film', href: CONFIG.moviesPage },
  { key: 'tv', label: 'TV shows', sub: 'Daily show', href: CONFIG.tvPage },
];
const PLUS = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>';

function link(item, current, withSub) {
  const a = document.createElement('a');
  a.href = item.href;
  if (item.key === current) a.setAttribute('aria-current', 'page');
  const b = document.createElement('span');
  b.className = 'nav-label';
  b.textContent = item.label;
  a.append(b);
  if (withSub) {
    const s = document.createElement('span');
    s.className = 'nav-sub';
    s.textContent = item.sub;
    a.append(s);
  }
  return a;
}

// current: 'movies' | 'tv' | 'make'
export function mountNav(current) {
  const rail = document.getElementById('rail');
  if (rail) {
    const head = (text) => { const p = document.createElement('p'); p.className = 'rail-head'; p.textContent = text; return p; };
    const make = link({ key: 'make', label: 'Make your own', sub: 'Pick a title, send a link', href: CONFIG.makePage }, current, true);
    make.classList.add('rail-make');
    rail.replaceChildren(head('Daily games'), ...ITEMS.map((i) => link(i, current, true)), head('With friends'), make);
  }
  const top = document.querySelector('.top');
  if (!top) return;
  const tabs = document.createElement('nav');
  tabs.className = 'tabs';
  tabs.setAttribute('aria-label', 'Games');
  tabs.append(...ITEMS.map((i) => link(i, current, false)));
  top.prepend(tabs);
  const tools = top.querySelector('.tools');
  if (tools && current !== 'make') {
    const plus = document.createElement('a');
    plus.className = 'icon-btn nav-plus';
    plus.href = CONFIG.makePage;
    plus.setAttribute('aria-label', 'Make your own puzzle');
    plus.innerHTML = PLUS;
    tools.prepend(plus);
  }
}
