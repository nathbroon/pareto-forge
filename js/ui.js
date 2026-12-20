const UI = (() => {
/* ui.js — the small pieces of interface furniture: an icon set, hover
   tooltips and the menu bar.

   Everything here is deliberately plain: inline SVG drawn with the current
   text colour, so icons follow the theme without a second asset, and one
   tooltip element shared by the whole page rather than native title text,
   which is slow to appear and cannot be styled.

   The icons are 24×24 with a 1.6 stroke and no fill unless stated, so they
   sit together at any size. */

const SVG = 'http://www.w3.org/2000/svg';

/* name → inner markup of a 0 0 24 24 symbol */
const ICONS = {
  /* chart kinds */
  scatter: '<circle cx="7" cy="16" r="1.6"/><circle cx="11" cy="10" r="1.6"/><circle cx="15" cy="13" r="1.6"/><circle cx="18" cy="6" r="1.6"/><path d="M3 3v18h18"/>',
  scatter3d: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><circle cx="10" cy="10" r="1.3"/><circle cx="14" cy="14" r="1.3"/><circle cx="15" cy="8" r="1.3"/>',
  histogram: '<path d="M3 3v18h18"/><rect x="6" y="13" width="3" height="5"/><rect x="10.5" y="8" width="3" height="10"/><rect x="15" y="11" width="3" height="7"/>',
  box: '<path d="M3 3v18h18"/><path d="M8 7v10M8 9h8M8 15h8M16 7v10"/><path d="M12 5v2M12 17v2"/>',
  profile: '<path d="M3 3v18h18"/><path d="M5 17c3 0 3-9 7-9s4 9 7 9"/>',
  parallel: '<path d="M5 3v18M12 3v18M19 3v18"/><path d="M5 8l7 7 7-5"/>',
  modelfit: '<path d="M3 3v18h18"/><path d="M5 19L19 5"/><circle cx="9" cy="15" r="1.4"/><circle cx="13" cy="10" r="1.4"/><circle cx="16" cy="8" r="1.4"/>',
  /* structure panels */
  overlay: '<circle cx="9" cy="9" r="5"/><circle cx="15" cy="15" r="5"/>',
  poses: '<path d="M4 16c2-6 5-9 8-9s6 3 8 9"/><circle cx="12" cy="14" r="2.5"/><path d="M12 4v3"/>',
  pharm: '<circle cx="8" cy="8" r="2.5"/><circle cx="16" cy="9" r="2.5"/><circle cx="12" cy="16" r="2.5"/>',
  /* layouts */
  grid: '<rect x="3" y="3" width="8" height="8"/><rect x="13" y="3" width="8" height="8"/><rect x="3" y="13" width="8" height="8"/><rect x="13" y="13" width="8" height="8"/>',
  rows: '<rect x="3" y="4" width="18" height="6"/><rect x="3" y="14" width="18" height="6"/>',
  cols: '<rect x="4" y="3" width="6" height="18"/><rect x="14" y="3" width="6" height="18"/>',
  tabs: '<rect x="3" y="7" width="18" height="14"/><path d="M7 7V4h7v3"/>',
  free: '<rect x="3" y="4" width="11" height="9"/><rect x="10" y="11" width="11" height="9"/>',
  tidy: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 17.5h7M17.5 14v7"/>',
  /* window chrome */
  undock: '<rect x="3" y="5" width="12" height="12"/><path d="M11 3h10v10M21 3l-8 8"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  minimise: '<path d="M5 18h14"/>',
  maximise: '<rect x="4" y="4" width="16" height="16"/>',
  /* session */
  save: '<path d="M5 3h11l3 3v15H5z"/><path d="M8 3v6h8V4"/><rect x="8" y="13" width="8" height="8"/>',
  open: '<path d="M3 7h6l2 2h10v10H3z"/>',
  fresh: '<path d="M6 3h8l4 4v14H6z"/><path d="M12 10v7M8.5 13.5h7"/>',
  export: '<path d="M12 3v12M8 7l4-4 4 4"/><path d="M4 15v5h16v-5"/>',
  table: '<rect x="3" y="4" width="18" height="16"/><path d="M3 9h18M3 14.5h18M9 4v16"/>',
  series: '<rect x="3" y="4" width="7" height="7"/><rect x="14" y="4" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>',
  /* work */
  design: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 3v18M4 7.5l8 4.5 8-4.5"/>',
  stop: '<rect x="6" y="6" width="12" height="12"/>',
  model: '<circle cx="6" cy="7" r="2.5"/><circle cx="6" cy="17" r="2.5"/><circle cx="18" cy="12" r="2.5"/><path d="M8.3 8.4l7.4 2.6M8.3 15.6l7.4-2.6"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.2"/><path d="M12 1v3M12 20v3M1 12h3M20 12h3"/>',
  flask: '<path d="M9 3h6M10.5 3v6L5 19a2 2 0 002 2h10a2 2 0 002-2l-5.5-10V3"/><path d="M7.5 14h9"/>',
  sketch: '<path d="M3 21l4-1 11-11-3-3L4 17z"/><path d="M14 6l3 3"/>',
  /* general */
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><circle cx="12" cy="7.6" r="1.1" fill="currentColor" stroke="none"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.3 9.2a2.8 2.8 0 015.4 1c0 1.9-2.7 2.1-2.7 4"/><circle cx="12" cy="17.4" r="1.1" fill="currentColor" stroke="none"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14"/>',
  check: '<path d="M4 12.5l5 5L20 6.5"/>',
  chevron: '<path d="M8 10l4 4 4-4"/>',
  clear: '<path d="M3 6h18M8 6V3h8v3"/><path d="M9 11v7M15 11v7"/>',
  palette: '<circle cx="12" cy="12" r="9"/><circle cx="8.5" cy="10" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="7.8" r="1.3" fill="currentColor" stroke="none"/><circle cx="15.5" cy="10" r="1.3" fill="currentColor" stroke="none"/>',
  zoom: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l5 5M8.5 11h5M11 8.5v5"/>',
  keep: '<path d="M5 12.5l5 5L19 6"/><path d="M3 19h18"/>',
  prev: '<path d="M14 6l-6 6 6 6"/>',
  next: '<path d="M10 6l6 6-6 6"/>',
  fit: '<path d="M9 4H4v5M15 4h5v5M15 20h5v-5M9 20H4v-5"/>',
  sticks: '<path d="M4 16l5-8 6 4 5-6"/><circle cx="9" cy="8" r="1.5"/><circle cx="15" cy="12" r="1.5"/>',
  lines: '<path d="M3 17l5-9 6 5 7-8"/>',
  spheres: '<circle cx="8" cy="14" r="4.2"/><circle cx="16" cy="9" r="3.2"/>',
  menu: '<circle cx="12" cy="5.5" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="18.5" r="1.3" fill="currentColor" stroke="none"/>',
  theme: '<circle cx="12" cy="12" r="5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9L7 7M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"/>',
};

function icon(name, size) {
  const el = document.createElementNS(SVG, 'svg');
  el.setAttribute('viewBox', '0 0 24 24');
  el.setAttribute('width', size || 16);
  el.setAttribute('height', size || 16);
  el.setAttribute('fill', 'none');
  el.setAttribute('stroke', 'currentColor');
  el.setAttribute('stroke-width', '1.7');
  el.setAttribute('stroke-linecap', 'round');
  el.setAttribute('stroke-linejoin', 'round');
  el.setAttribute('aria-hidden', 'true');
  el.classList.add('ico');
  el.innerHTML = ICONS[name] || '';
  return el;
}

/* An icon-only button. The label is what a screen reader reads and what the
   tooltip shows, so nothing is lost by dropping the visible text. */
function iconButton(name, label, opts) {
  const o = opts || {};
  const b = document.createElement('button');
  b.className = 'ibtn' + (o.className ? ' ' + o.className : '');
  b.type = 'button';
  b.append(icon(name, o.size));
  if (o.text) b.append(Object.assign(document.createElement('span'), { textContent: o.text }));
  b.setAttribute('aria-label', label);
  b.dataset.tip = label;
  if (o.key) b.dataset.tipKey = o.key;
  if (o.id) b.id = o.id;
  if (o.disabled) b.disabled = true;
  if (o.onClick) b.addEventListener('click', o.onClick);
  return b;
}

/* ---------------------------------------------------------- tooltips */

let tipEl = null;
let tipTimer = null;
let tipFor = null;

function hideTip() {
  clearTimeout(tipTimer);
  tipFor = null;
  if (tipEl) tipEl.classList.remove('on');
}

function showTip(host) {
  const text = host.dataset.tip;
  if (!text) return;
  if (!tipEl) {
    tipEl = document.createElement('div');
    tipEl.className = 'tip';
    tipEl.setAttribute('role', 'tooltip');
    document.body.append(tipEl);
  }
  tipEl.textContent = '';
  tipEl.append(Object.assign(document.createElement('span'), { textContent: text }));
  if (host.dataset.tipKey) {
    tipEl.append(Object.assign(document.createElement('kbd'), { textContent: host.dataset.tipKey }));
  }
  tipEl.classList.add('on');
  const r = host.getBoundingClientRect();
  const t = tipEl.getBoundingClientRect();
  let x = r.left + r.width / 2 - t.width / 2;
  x = Math.max(6, Math.min(x, window.innerWidth - t.width - 6));
  let y = r.bottom + 7;
  let below = true;
  if (y + t.height > window.innerHeight - 6) { y = r.top - t.height - 7; below = false; }
  tipEl.style.left = `${Math.round(x)}px`;
  tipEl.style.top = `${Math.round(y)}px`;
  tipEl.classList.toggle('above', !below);
}

/* One delegated listener for the whole page: anything with data-tip gets a
   tooltip, including nodes added later. */
function startTooltips(delay) {
  const wait = delay == null ? 380 : delay;
  const find = (t) => (t && t.closest ? t.closest('[data-tip]') : null);
  document.addEventListener('pointerover', (e) => {
    const host = find(e.target);
    if (!host || host === tipFor) return;
    hideTip();
    tipFor = host;
    tipTimer = setTimeout(() => { if (tipFor === host && host.isConnected) showTip(host); }, wait);
  });
  document.addEventListener('pointerout', (e) => { if (find(e.target) === tipFor) hideTip(); });
  document.addEventListener('pointerdown', hideTip, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });
  /* keyboard users get it on focus, with no delay */
  document.addEventListener('focusin', (e) => {
    const host = find(e.target);
    if (host) { hideTip(); tipFor = host; showTip(host); }
  });
  document.addEventListener('focusout', hideTip);
  window.addEventListener('scroll', hideTip, true);
}

/* ---------------------------------------------------------- menu bar */

/* A menu is { label, icon, items }. An item is one of
     { label, icon, key, run, enabled(), tip }
     { label, check: () => boolean, run }
     { label, radio: () => boolean, run }
     { sep: true }
     { label, head: true }
   Items may also be produced on open by passing items as a function, which is
   how the live lists (saved profiles, open panels) stay current. */

let openMenu = null;

function closeMenu() {
  if (!openMenu) return;
  openMenu.btn.classList.remove('on');
  openMenu.btn.setAttribute('aria-expanded', 'false');
  openMenu.pop.remove();
  openMenu = null;
  document.removeEventListener('pointerdown', onAway, true);
  document.removeEventListener('keydown', onKey, true);
}

function onAway(e) {
  if (!openMenu) return;
  if (openMenu.pop.contains(e.target) || openMenu.btn.contains(e.target)) return;
  closeMenu();
}

function onKey(e) {
  if (!openMenu) return;
  if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); return; }
  const items = [...openMenu.pop.querySelectorAll('button:not([disabled])')];
  if (!items.length) return;
  const at = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') { e.preventDefault(); items[(at + 1) % items.length].focus(); }
  if (e.key === 'ArrowUp') { e.preventDefault(); items[(at - 1 + items.length) % items.length].focus(); }
}

function renderItems(pop, items) {
  pop.textContent = '';
  for (const it of (typeof items === 'function' ? items() : items)) {
    if (!it) continue;
    if (it.sep) { pop.append(Object.assign(document.createElement('div'), { className: 'msep' })); continue; }
    if (it.head) {
      pop.append(Object.assign(document.createElement('div'), { className: 'mhead', textContent: it.label }));
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'mitem';
    const mark = document.createElement('span');
    mark.className = 'mmark';
    const on = (it.check || it.radio) ? !!(it.check || it.radio)() : false;
    if (it.check) { if (on) mark.append(icon('check', 14)); }
    else if (it.radio) { b.classList.toggle('radio-on', on); if (on) mark.append(icon('check', 14)); }
    else if (it.icon) mark.append(icon(it.icon, 15));
    b.append(mark, Object.assign(document.createElement('span'), { className: 'mlabel', textContent: it.label }));
    if (it.key) b.append(Object.assign(document.createElement('kbd'), { textContent: it.key }));
    if (it.enabled && !it.enabled()) b.disabled = true;
    if (it.tip) b.dataset.tip = it.tip;
    b.addEventListener('click', () => {
      if (b.disabled) return;
      const keep = it.keepOpen;
      if (!keep) closeMenu();
      try { it.run(); } catch (err) { console.error(err); }
      if (keep && openMenu) renderItems(pop, items);
    });
    pop.append(b);
  }
}

function menuBar(host, menus) {
  host.textContent = '';
  host.setAttribute('role', 'menubar');
  for (const m of menus) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mbtn';
    btn.setAttribute('aria-haspopup', 'true');
    btn.setAttribute('aria-expanded', 'false');
    if (m.icon) btn.append(icon(m.icon, 15));
    btn.append(Object.assign(document.createElement('span'), { textContent: m.label }));
    if (m.tip) btn.dataset.tip = m.tip;
    btn.addEventListener('click', () => {
      const was = openMenu && openMenu.btn === btn;
      closeMenu();
      if (was) return;
      const pop = document.createElement('div');
      pop.className = 'menu';
      pop.setAttribute('role', 'menu');
      renderItems(pop, m.items);
      document.body.append(pop);
      const r = btn.getBoundingClientRect();
      pop.style.left = `${Math.round(Math.min(r.left, window.innerWidth - pop.offsetWidth - 8))}px`;
      pop.style.top = `${Math.round(r.bottom + 4)}px`;
      const h = pop.getBoundingClientRect().height;
      if (r.bottom + 4 + h > window.innerHeight - 8) {
        pop.style.maxHeight = `${Math.max(160, window.innerHeight - r.bottom - 16)}px`;
        pop.classList.add('scroll');
      }
      btn.classList.add('on');
      btn.setAttribute('aria-expanded', 'true');
      openMenu = { btn, pop };
      document.addEventListener('pointerdown', onAway, true);
      document.addEventListener('keydown', onKey, true);
    });
    /* hovering another title while one is open switches menus, as a desktop
       menu bar does */
    btn.addEventListener('pointerenter', () => {
      if (openMenu && openMenu.btn !== btn) btn.click();
    });
    host.append(btn);
  }
}

function closeMenus() { closeMenu(); }

/* ------------------------------------------------------ context menu */

/* The same popup, opened at a point — used for right-click on a panel. */
function popupMenu(x, y, items) {
  closeMenu();
  const pop = document.createElement('div');
  pop.className = 'menu';
  pop.setAttribute('role', 'menu');
  renderItems(pop, items);
  document.body.append(pop);
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  /* clamped on both sides: near the left edge or the bottom of a short
     window the old placement put part of the menu off the page */
  pop.style.left = `${Math.round(Math.max(8, Math.min(x, window.innerWidth - w - 8)))}px`;
  pop.style.top = `${Math.round(Math.max(8, Math.min(y, window.innerHeight - h - 8)))}px`;
  if (h > window.innerHeight - 16) {
    pop.style.maxHeight = `${window.innerHeight - 16}px`;
    pop.style.overflowY = 'auto';
  }
  const fake = document.createElement('span');
  openMenu = { btn: fake, pop };
  document.addEventListener('pointerdown', onAway, true);
  document.addEventListener('keydown', onKey, true);
  return pop;
}

/* Replace every <span data-icon="name"> in a subtree with the icon, so the
   markup stays readable and the icon set lives in one place. */
function paintIcons(root) {
  for (const host of (root || document).querySelectorAll('[data-icon]')) {
    if (host.dataset.painted) continue;
    host.dataset.painted = '1';
    host.append(icon(host.dataset.icon, host.dataset.iconSize || 15));
  }
}

  /* Swap the text of the small header buttons for icons, keeping their
     data-act hooks and turning each title into a styled tooltip. */
  function iconifyButtons(root, map) {
    for (const b of root.querySelectorAll('[data-act]')) {
      const name = map[b.dataset.act];
      if (!name) continue;
      if (b.title) { b.dataset.tip = b.title; b.setAttribute('aria-label', b.title); b.removeAttribute('title'); }
      b.textContent = '';
      b.append(icon(name, 14));
      b.classList.add('pico');
    }
  }

  /* Change which icon a button shows, and what its tooltip says. */
  function setButtonIcon(btn, name, tip) {
    btn.textContent = '';
    btn.append(icon(name, 14));
    if (tip) { btn.dataset.tip = tip; btn.setAttribute('aria-label', tip); }
  }

  return { ICONS, icon, iconButton, startTooltips, menuBar, closeMenus, popupMenu,
    paintIcons, iconifyButtons, setButtonIcon };
})();
globalThis.UI = UI;
