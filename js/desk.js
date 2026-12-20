/* desk.js — one place for everything you look at.

   Charts, structure panels and the hits table used to live in three stacked
   decks, each with its own bar and its own idea of a layout. They are now
   panes on a single desk: the same tiling, the same free-form windows, the
   same drag to reorder, whatever is inside them.

   The desk also owns the chrome. Every pane gets the same header — an icon for
   what it is, a line saying what it shows, and nothing else until you reach
   for it. Everything that was a row of buttons and dropdowns is in a menu
   behind the icon, so the pane is mostly the thing you came to look at.

   A pane's owner supplies what it is called and what its menu holds; the desk
   supplies the frame, the layout and the window behaviour. */

const Desk = (() => {
  let host = null;
  let hooks = {};
  let layout = 'grid';
  let active = null;
  const panes = [];

  function init(el, opts) {
    host = el;
    hooks = opts || {};
    Windows.register(host, {
      child: '.pane',
      handle: 'header',
      onChange: () => {
        if (hooks.onGeometry) hooks.onGeometry();
        resizeAll();
      },
    });
    let saved = 'grid';
    try { saved = localStorage.getItem('edgeworth-desk-layout') || 'grid'; } catch (err) { /* fine */ }
    setLayout(saved);
  }

  /* ----------------------------------------------------------- panes */

  function add(spec) {
    const el = document.createElement('section');
    el.className = `pane ${spec.kind}`;
    el.dataset.id = spec.id;
    /* the window layer remembers geometry against this, so it has to be the
       pane's own id and not its position in the desk */
    el.dataset.winId = spec.id;
    el.innerHTML = `
      <header>
        <button class="pico ptype" aria-haspopup="true"></button>
        <span class="ptitle"></span>
        <span class="psub"></span>
        <span class="pspace"></span>
        <button class="pico pmore" aria-haspopup="true" data-tip="What this pane can do"></button>
        <button class="pico pclose" data-tip="Close this pane"></button>
      </header>
      <div class="pbody"></div>`;
    host.appendChild(el);

    const pane = {
      id: spec.id,
      kind: spec.kind,
      spec,
      el,
      body: el.querySelector('.pbody'),
      head: el.querySelector('header'),
    };
    panes.push(pane);

    el.querySelector('.pmore').append(UI.icon('menu', 14));
    el.querySelector('.pclose').append(UI.icon('close', 14));
    el.querySelector('.pclose').onclick = () => close(pane.id);
    const openMenu = (e) => {
      const r = (e.currentTarget || e.target).getBoundingClientRect();
      UI.popupMenu(Math.max(8, r.left - 40), r.bottom + 4, items(pane));
    };
    el.querySelector('.pmore').onclick = openMenu;
    el.querySelector('.ptype').onclick = openMenu;
    el.addEventListener('pointerdown', () => focus(pane), true);
    /* right-clicking anywhere in the header is the same menu */
    pane.head.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      UI.popupMenu(e.clientX, e.clientY, items(pane));
    });

    /* dragging a header onto another pane swaps the two */
    pane.head.setAttribute('draggable', 'true');
    pane.head.addEventListener('dragstart', (e) => {
      if (Windows.isFree(host)) { e.preventDefault(); return; }
      e.dataTransfer.setData('text/plain', pane.id);
      el.classList.add('dragging');
    });
    pane.head.addEventListener('dragend', () => el.classList.remove('dragging'));
    el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('dragover'); });
    el.addEventListener('dragleave', () => el.classList.remove('dragover'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('dragover');
      swap(e.dataTransfer.getData('text/plain'), pane.id);
    });

    if (window.ResizeObserver) {
      let queued = null;
      pane.ro = new ResizeObserver(() => {
        if (queued) cancelAnimationFrame(queued);
        queued = requestAnimationFrame(() => {
          queued = null;
          if (spec.onResize) spec.onResize();
        });
      });
      pane.ro.observe(pane.body);
    }

    refresh(pane);
    reflow();
    focus(pane);
    if (hooks.onCount) hooks.onCount(panes.length);
    return pane;
  }

  /* The menu behind a pane's icon: what the pane itself offers, then the
     things every pane can do. */
  function items(pane) {
    const own = pane.spec.menu ? pane.spec.menu() : [];
    const mine = panes.indexOf(pane);
    const windowItems = Windows.menuItems(host, pane.el);
    return [
      ...own,
      ...(own.length ? [{ sep: true }] : []),
      { label: 'Move earlier', icon: 'prev', enabled: () => mine > 0, run: () => move(pane.id, -1) },
      { label: 'Move later', icon: 'next', enabled: () => mine < panes.length - 1, run: () => move(pane.id, 1) },
      ...windowItems,
      { sep: true },
      { label: 'Close this pane', icon: 'close', run: () => close(pane.id) },
    ];
  }

  /* Headers are re-read rather than written to: an owner changes its state and
     calls refresh, and the title, icon and tooltip follow. */
  function refresh(pane) {
    const p = typeof pane === 'string' ? get(pane) : pane;
    if (!p) return;
    const icon = p.spec.icon ? p.spec.icon() : 'scatter';
    const btn = p.el.querySelector('.ptype');
    btn.textContent = '';
    btn.append(UI.icon(icon, 14));
    const title = p.spec.title ? p.spec.title() : '';
    p.el.querySelector('.ptitle').textContent = title;
    p.el.querySelector('.psub').textContent = p.spec.subtitle ? (p.spec.subtitle() || '') : '';
    btn.dataset.tip = `${title} — what this pane can do`;
    if (layout === 'tabs') strip();
  }

  function refreshAll() { panes.forEach(refresh); }

  function get(id) { return panes.find((p) => p.id === id) || null; }

  function close(id) {
    const at = panes.findIndex((p) => p.id === id);
    if (at < 0) return;
    const pane = panes[at];
    if (pane.spec.onClose) pane.spec.onClose();
    if (pane.ro) pane.ro.disconnect();
    pane.el.remove();
    panes.splice(at, 1);
    if (active === pane) active = panes[Math.min(at, panes.length - 1)] || null;
    reflow();
    if (hooks.onCount) hooks.onCount(panes.length);
  }

  function closeKind(kind) {
    for (const p of panes.filter((x) => x.kind === kind)) close(p.id);
  }

  function move(id, delta) {
    const at = panes.findIndex((p) => p.id === id);
    const to = at + delta;
    if (at < 0 || to < 0 || to >= panes.length) return;
    const t = panes[at];
    panes[at] = panes[to];
    panes[to] = t;
    reflow();
  }

  function swap(fromId, toId) {
    const a = panes.findIndex((p) => p.id === fromId);
    const b = panes.findIndex((p) => p.id === toId);
    if (a < 0 || b < 0 || a === b) return;
    const t = panes[a];
    panes[a] = panes[b];
    panes[b] = t;
    reflow();
  }

  function focus(pane) {
    /* Pressing inside a pane focuses it, so this runs at the start of every
       drag, click and rotate. Laying the desk out again from here would pull
       the pane's element out of the document and put it back, which cancels
       the gesture in progress: the canvas sees the pointerdown and nothing
       after it. Only a real change of pane is worth a reflow. */
    const changed = active !== pane;
    active = pane;
    for (const p of panes) p.el.classList.toggle('active', p === pane);
    if (layout === 'tabs' && changed) reflow();
  }

  /* ---------------------------------------------------------- layout */

  function setLayout(mode) {
    layout = mode;
    host.className = `desk ${mode}`;
    try { localStorage.setItem('edgeworth-desk-layout', mode); } catch (err) { /* fine */ }
    Windows.sync(host);
    reflow();
    if (hooks.onLayout) hooks.onLayout(mode);
  }

  function currentLayout() { return layout; }

  function reflow() {
    /* only touch the document when the order is actually wrong: moving a node
       that is already in place still interrupts anything the pointer is doing
       inside it */
    const want = panes.map((p) => p.el);
    const have = [...host.children].filter((el) => el.classList.contains('pane'));
    if (want.length !== have.length || want.some((el, i) => have[i] !== el)) {
      for (const el of want) host.appendChild(el);
    }
    if (layout === 'tabs' && panes.length && !panes.includes(active)) active = panes[0];
    for (const p of panes) p.el.classList.toggle('hidden', layout === 'tabs' && p !== active);
    strip();
    Windows.sync(host);
    resizeAll();
    if (hooks.onChange) hooks.onChange();
  }

  /* In tabs mode one pane is shown at a time and the rest become a strip of
     chips, which is the only layout that needs any chrome of its own. */
  function strip() {
    const bar = document.querySelector('#pstrip');
    if (!bar) return;
    bar.hidden = layout !== 'tabs' || panes.length < 2;
    if (bar.hidden) { bar.textContent = ''; return; }
    bar.textContent = '';
    for (const p of panes) {
      const chip = document.createElement('button');
      chip.className = `chip${p === active ? ' on' : ''}`;
      chip.append(UI.icon(p.spec.icon ? p.spec.icon() : 'scatter', 13));
      chip.append(Object.assign(document.createElement('span'),
        { textContent: p.spec.title ? p.spec.title() : p.kind }));
      chip.onclick = () => { focus(pane(p.id)); reflow(); };
      bar.append(chip);
    }
  }

  function pane(id) { return get(id); }

  function resizeAll() {
    for (const p of panes) if (p.spec.onResize) p.spec.onResize();
  }

  function list() { return panes.slice(); }

  function order() { return panes.map((p) => p.id); }

  /* Reopening a bench: the panes are rebuilt by their owners in whatever order
     they come, then put back into the order they were saved in. */
  function applyOrder(ids) {
    if (!ids || !ids.length) return;
    panes.sort((a, b) => {
      const ia = ids.indexOf(a.id);
      const ib = ids.indexOf(b.id);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    });
    reflow();
  }

  return {
    init, add, close, closeKind, move, refresh, refreshAll, get, list, order,
    applyOrder, setLayout, currentLayout, reflow, resizeAll, host: () => host,
    focus: (what) => {
      const target = typeof what === 'string' ? get(what) : what;
      if (target) focus(target);
    },
  };
})();

globalThis.Desk = Desk;
