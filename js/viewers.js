/* Structure panels.

   Panels live in a dock across the middle of the page, so what you are looking
   at sits beside the table rather than on top of it. They can be rearranged
   (grid, rows, columns or one at a time), moved around, and undocked into a
   window of their own when a second screen is more use than a split one.

   Two kinds, deliberately kept apart:

     overlay  structures posed against the 3D query by the shape overlay. One
              frame, so they can be read on top of each other.
     poses    docked poses in the receptor's frame. Different conformers, found
              by a different method, in different coordinates - putting them in
              with a shape overlay would invite a comparison that means nothing.

   Classic script. Copyright (c) 2026 Nathan Brown, Croftware. MIT. */

const VIEWER_COLOURS = [
  { name: 'orangeCarbon', hex: '#e0a33c' },
  { name: 'cyanCarbon', hex: '#2bb3ab' },
  { name: 'magentaCarbon', hex: '#d2569f' },
  { name: 'purpleCarbon', hex: '#8a79e8' },
  { name: 'yellowCarbon', hex: '#c3b53f' },
  { name: 'blueCarbon', hex: '#5a8dde' },
];
const REFERENCE_COLOUR = { name: 'greenCarbon', hex: '#44a86a' };

/* Pharmacophore features, in the order js/chem.js types them. These are what
   the Colour score is scoring, so the viewer can draw them: the reference's as
   open spheres, a hit's as solid ones, and overlapping pairs read at a glance. */
const FEATURE_STYLE = [
  { name: 'donor', hex: '#4f8cff', radius: 0.55 },
  { name: 'acceptor', hex: '#e2695f', radius: 0.55 },
  { name: 'cation', hex: '#9b8cf0', radius: 0.6 },
  { name: 'anion', hex: '#f2a35c', radius: 0.6 },
  { name: 'ring', hex: '#56c878', radius: 0.8 },
];

const PANEL_KINDS = {
  overlay: {
    label: 'Shape overlay',
    frame: 'posed against the 3D query',
    empty: 'Nothing here yet. Add the query and any hit with the <b>3D</b> button '
      + 'on a row of the table, or <b>add</b> above.',
  },
  poses: {
    label: 'Docked poses',
    frame: 'in the receptor frame',
    empty: 'Nothing here yet. Dock a hit with the <b>dock</b> button on a row of '
      + 'the table, or <b>add</b> above.',
  },
};

const Viewers = (() => {
  const panels = [];
  let seq = 0;
  let dock = null;
  let strip = null;
  let layout = 'grid';
  let active = null;
  let hooks = {};

  function init(dockEl, stripEl, handlers) {
    dock = dockEl;
    strip = stripEl;
    hooks = handlers || {};
    let saved = 'grid';
    try { saved = localStorage.getItem('edgeworth-layout') || 'grid'; } catch (err) { /* fine */ }
    Windows.register(dock, {
      child: '.panel',
      handle: '.phead',
      onChange: () => { if (hooks.onGeometry) hooks.onGeometry(); resizeAll(); },
    });
    setLayout(saved);
  }

  function bg() {
    return getComputedStyle(document.documentElement)
      .getPropertyValue('--viewer-bg').trim() || '#0b0f14';
  }

  function setLayout(mode) {
    layout = mode;
    dock.className = `dock ${mode}`;
    try { localStorage.setItem('edgeworth-layout', mode); } catch (err) { /* fine */ }
    Windows.sync(dock);
    if (mode === 'tabs' && (!active || !panels.includes(active))) active = panels[0] || null;
    panels.forEach((p) => {
      p.el.classList.toggle('hidden', mode === 'tabs' && p !== active);
    });
    Windows.sync(dock);
    renderStrip();
    resizeAll();
    if (hooks.onLayout) hooks.onLayout(mode);
  }

  function currentLayout() { return layout; }

  function resizeAll() {
    panels.forEach((p) => {
      if (p.viewer && !p.popup) {
        try { p.viewer.resize(); p.viewer.render(); } catch (err) { /* fine */ }
      }
    });
  }

  function colourFor(panel) {
    const used = panel.items.filter((i) => i.role === 'hit').length;
    return VIEWER_COLOURS[used % VIEWER_COLOURS.length];
  }

  /** The panel a structure should land in: the one last touched of that kind,
   *  or a new one. */
  function target(kind, openIfNone) {
    const open = panels.filter((p) => p.kind === kind);
    if (open.length) return open.slice().sort((a, b) => b.touched - a.touched)[0];
    return openIfNone === false ? null : openPanel(kind);
  }

  function openPanel(kind) {
    seq += 1;
    const panel = {
      id: `p${seq}`,
      kind,
      n: panels.filter((p) => p.kind === kind).length + 1,
      items: [],
      touched: Date.now(),
      style: 'stick',
      showHs: false,
      showFeat: false,
      viewer: null,
      popup: null,
      ping: null,
      el: null,
    };
    build(panel);
    panels.push(panel);
    if (layout === 'tabs') active = panel;
    setLayout(layout);
    legend(panel);
    if (hooks.onCount) hooks.onCount(panels.length);
    focus(panel);
    return panel;
  }

  function build(panel) {
    const el = document.createElement('section');
    el.className = 'panel';
    el.dataset.id = panel.id;
    el.innerHTML = `
      <header class="phead" draggable="true">
        <span class="pkind ${panel.kind}">${PANEL_KINDS[panel.kind].label} ${panel.n}</span>
        <span class="pframe">${PANEL_KINDS[panel.kind].frame}</span>
        <span class="pspace"></span>
        <button class="pbtn" data-act="add" title="Add structures to this panel">add</button>
        <button class="pbtn" data-act="style" title="Drawing style">sticks</button>
        <button class="pbtn pico" data-act="hs" title="Show hydrogens">H</button>
        <button class="pbtn" data-act="feat" title="Show the pharmacophore features">pharm</button>
        <button class="pbtn" data-act="fit" title="Fit the view to what is shown">fit</button>
        <button class="pbtn" data-act="left" title="Move this panel earlier">◀</button>
        <button class="pbtn" data-act="right" title="Move this panel later">▶</button>
        <button class="pbtn" data-act="pop" title="Open this panel in its own window">⇱</button>
        <button class="pbtn" data-act="close" title="Close this panel">✕</button>
      </header>
      <div class="pbody"></div>
      <div class="pnote"></div>
      <div class="plist"></div>`;
    UI.iconifyButtons(el, {
      add: 'plus', style: 'sticks', feat: 'pharm', fit: 'fit',
      left: 'prev', right: 'next', pop: 'undock', close: 'close',
    });
    dock.appendChild(el);
    panel.el = el;
    el.addEventListener('pointerdown', () => focus(panel));

    const act = (name, fn) => { el.querySelector(`[data-act=${name}]`).onclick = fn; };
    act('close', () => close(panel));
    act('fit', () => draw(panel));
    act('style', (e) => {
      const order = ['stick', 'line', 'sphere'];
      panel.style = order[(order.indexOf(panel.style) + 1) % order.length];
      const look = { stick: ['sticks', 'Drawing style: sticks'],
        line: ['lines', 'Drawing style: lines'],
        sphere: ['spheres', 'Drawing style: spheres'] }[panel.style];
      UI.setButtonIcon(e.currentTarget, look[0], look[1]);
      draw(panel);
    });
    act('hs', (e) => {
      panel.showHs = !panel.showHs;
      e.target.classList.toggle('on', panel.showHs);
      draw(panel);
    });
    act('feat', (e) => {
      panel.showFeat = !panel.showFeat;
      e.target.classList.toggle('on', panel.showFeat);
      draw(panel);
    });
    act('left', () => move(panel, -1));
    act('right', () => move(panel, 1));
    act('pop', () => (panel.popup ? redock(panel) : undock(panel)));
    act('add', (e) => { if (hooks.onAdd) hooks.onAdd(panel, e.target); });

    if (window.ResizeObserver) {
      let pending = null;
      const ro = new ResizeObserver(() => {
        if (pending) cancelAnimationFrame(pending);
        pending = requestAnimationFrame(() => {
          pending = null;
          if (panel.viewer && !panel.popup) {
            try { panel.viewer.resize(); panel.viewer.render(); } catch (err) { /* fine */ }
          }
        });
      });
      ro.observe(el.querySelector('.pbody'));
      panel.ro = ro;
    }

    /* drag one panel's header onto another to swap their places */
    const head = el.querySelector('.phead');
    head.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', panel.id);
      el.classList.add('dragging');
    });
    head.addEventListener('dragend', () => el.classList.remove('dragging'));
    el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('dragover'); });
    el.addEventListener('dragleave', () => el.classList.remove('dragover'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('dragover');
      const from = panels.find((p) => p.id === e.dataTransfer.getData('text/plain'));
      if (!from || from === panel) return;
      const a = panels.indexOf(from);
      const b = panels.indexOf(panel);
      panels[a] = panel;
      panels[b] = from;
      reflow();
    });
  }

  function reflow() {
    panels.forEach((p) => dock.appendChild(p.el));
    setLayout(layout);
  }

  function move(panel, by) {
    const at = panels.indexOf(panel);
    const to = at + by;
    if (to < 0 || to >= panels.length) return;
    panels[at] = panels[to];
    panels[to] = panel;
    reflow();
  }

  function focus(panel) {
    panel.touched = Date.now();
    panels.forEach((p) => p.el.classList.toggle('focused', p === panel));
    if (layout === 'tabs' && panel !== active) {
      active = panel;
      setLayout(layout);
    }
  }

  function close(panel) {
    if (panel.ro) panel.ro.disconnect();
    if (panel.ping) clearInterval(panel.ping);
    if (panel.popup) { try { panel.popup.close(); } catch (err) { /* gone */ } }
    const at = panels.indexOf(panel);
    if (at >= 0) panels.splice(at, 1);
    if (panel.viewer) { try { panel.viewer.clear(); } catch (err) { /* gone */ } }
    panel.el.remove();
    if (active === panel) active = panels[0] || null;
    setLayout(layout);
    if (hooks.onCount) hooks.onCount(panels.length);
  }

  function closeAll() {
    panels.slice().forEach(close);
  }

  /* ------------------------------------------------------------- items */

  function add(panel, item) {
    if (!panel) return null;
    if (panel.items.some((i) => i.key === item.key)) { focus(panel); return panel; }
    const colour = item.role === 'reference' || item.role === 'receptor'
      ? REFERENCE_COLOUR : colourFor(panel);
    panel.items.push(Object.assign({ visible: true, colour }, item));
    draw(panel);
    focus(panel);
    return panel;
  }

  function removeItem(panel, key) {
    panel.items = panel.items.filter((i) => i.key !== key);
    draw(panel);
  }

  function has(kind, key) {
    return panels.some((p) => p.kind === kind && p.items.some((i) => i.key === key));
  }

  function relabel(key, label, sub) {
    panels.forEach((panel) => {
      const item = panel.items.find((i) => i.key === key);
      if (!item) return;
      item.label = label;
      if (sub !== undefined) item.sub = sub;
      legend(panel);
      if (panel.popup) pushToPopup(panel);
    });
  }

  /* ------------------------------------------------------------ drawing */

  function draw(panel) {
    if (panel.popup) { pushToPopup(panel); legend(panel); return; }
    const body = panel.el.querySelector('.pbody');
    if (!panel.viewer) {
      panel.viewer = $3Dmol.createViewer(body, { backgroundColor: bg() });
    }
    const v = panel.viewer;
    try { v.setBackgroundColor(bg()); } catch (err) { /* fine */ }
    v.clear();
    let drew = 0;
    const ligandIds = [];
    panel.items.filter((i) => i.visible).forEach((item) => {
      let model = null;
      try {
        model = v.addModel(item.data, item.format);
      } catch (err) {
        return;
      }
      drew += 1;
      if (item.role === 'receptor') {
        model.setStyle({}, { cartoon: { color: 'spectrum', opacity: 0.5 } });
        return;
      }
      try { ligandIds.push(model.getID()); } catch (err) { /* older build */ }
      model.setStyle(selectionFor(panel), styleFor(panel, item));
      if (panel.showFeat && item.points) drawFeatures(v, item);
    });
    if (drew) {
      /* fit to the ligands when there is also a receptor, which would
         otherwise shrink the pose to a speck inside a ribbon diagram */
      let zoomed = false;
      if (ligandIds.length && ligandIds.length < drew) {
        try { v.zoomTo({ model: ligandIds }); zoomed = true; } catch (err) { zoomed = false; }
      }
      if (!zoomed) { try { v.zoomTo(); } catch (err) { /* nothing to fit */ } }
      /* a shade closer than the exact fit: a wide, short panel otherwise
         leaves the molecule small in the middle */
      try { v.zoom(1.15); } catch (err) { /* fine */ }
      v.render();
    }
    legend(panel);
  }

  /** Feature spheres: hollow for the reference, solid for a hit, so an overlap
   *  shows as a solid sphere sitting inside an open one. */
  function drawFeatures(v, item) {
    const open = item.role === 'reference' || item.role === 'receptor';
    item.points.forEach((pt) => {
      const def = FEATURE_STYLE[pt.t] || FEATURE_STYLE[0];
      try {
        v.addSphere({
          center: { x: pt.x, y: pt.y, z: pt.z },
          radius: open ? def.radius * 1.25 : def.radius,
          color: def.hex,
          alpha: open ? 0.22 : 0.6,
          wireframe: open,
        });
      } catch (err) { /* older 3Dmol */ }
    });
  }

  function featureKey(panel) {
    const seen = new Map();
    panel.items.filter((i) => i.visible && i.points).forEach((i) => {
      i.points.forEach((pt) => seen.set(pt.t, (seen.get(pt.t) || 0) + 1));
    });
    if (!seen.size) return '';
    return `<div class="pfeat">${[...seen.entries()].sort((a, b) => a[0] - b[0])
      .map(([t, n]) => {
        const def = FEATURE_STYLE[t] || FEATURE_STYLE[0];
        return `<span><i style="background:${def.hex}"></i>${def.name} ${n}</span>`;
      }).join('')}</div>`;
  }

  function selectionFor(panel) {
    return panel.showHs ? {} : { elem: 'H', invert: true };
  }

  function styleFor(panel, item) {
    const thin = item.role === 'reference';
    if (panel.style === 'line') {
      return { line: { linewidth: thin ? 2 : 3.5, colorscheme: item.colour.name } };
    }
    if (panel.style === 'sphere') {
      return { sphere: { scale: thin ? 0.26 : 0.33, colorscheme: item.colour.name } };
    }
    return { stick: { radius: thin ? 0.1 : 0.16, colorscheme: item.colour.name } };
  }

  function legend(panel) {
    const list = panel.el.querySelector('.plist');
    const note = panel.el.querySelector('.pnote');
    const kind = PANEL_KINDS[panel.kind];
    panel.el.classList.toggle('bare', !panel.items.length);
    if (!panel.items.length) {
      const missing = hooks.whatIsMissing ? hooks.whatIsMissing(panel.kind) : '';
      note.hidden = false;
      note.innerHTML = missing || kind.empty;
      list.innerHTML = '';
      return;
    }
    note.hidden = true;
    note.innerHTML = '';
    const shown = panel.items.filter((i) => i.visible).length;
    list.innerHTML = `<div class="pcount">${shown} of ${panel.items.length} shown`
      + `${panel.popup ? ' · in its own window' : ''}</div>`
      + (panel.showFeat ? featureKey(panel) : '');
    panel.items.forEach((item) => {
      const row = document.createElement('div');
      row.className = `pitem${item.visible ? '' : ' off'}`;
      row.innerHTML = `<i class="pdot" style="background:${item.colour.hex}"></i>
        <span class="plabel">${item.label}</span>
        <span class="psub">${item.sub || ''}</span>
        <button class="px" title="Remove from this panel">✕</button>`;
      row.onclick = (e) => {
        if (e.target.closest('.px')) return;
        item.visible = !item.visible;
        draw(panel);
      };
      row.querySelector('.px').onclick = (e) => {
        e.stopPropagation();
        removeItem(panel, item.key);
      };
      list.appendChild(row);
    });
  }

  function renderStrip() {
    if (!strip) return;
    const show = layout === 'tabs' && panels.length > 0;
    strip.hidden = !show;
    strip.innerHTML = '';
    if (!show) return;
    panels.forEach((p) => {
      const b = document.createElement('button');
      b.className = `ptab${p === active ? ' on' : ''}`;
      b.textContent = `${PANEL_KINDS[p.kind].label} ${p.n}`;
      b.onclick = () => { active = p; setLayout(layout); };
      strip.appendChild(b);
    });
  }

  /* --------------------------------------------------------- undocking */

  /* An undocked panel runs viewer-window.html from this origin in a window of
     its own. Its contents go across by postMessage: nothing is serialised into
     a URL, and the window closes with the page that opened it. */
  function undock(panel) {
    const w = window.open('viewer-window.html', `edgeworth-${panel.id}`,
      'width=760,height=680,menubar=no,toolbar=no,location=no,status=no');
    if (!w) {
      if (hooks.onBlocked) hooks.onBlocked();
      return;
    }
    panel.popup = w;
    panel.el.classList.add('popped');
    const btn = panel.el.querySelector('[data-act=pop]');
    btn.textContent = '⇲';
    btn.title = 'Bring this panel back into the page';
    if (panel.viewer) { try { panel.viewer.clear(); } catch (err) { /* fine */ } }
    panel.viewer = null;
    panel.el.querySelector('.pbody').innerHTML = '';
    legend(panel);
    panel.ping = setInterval(() => {
      if (!panel.popup || panel.popup.closed) redock(panel);
    }, 700);
  }

  function pushToPopup(panel) {
    if (!panel.popup || panel.popup.closed) return;
    try {
      panel.popup.postMessage({
        type: 'panel',
        title: `${PANEL_KINDS[panel.kind].label} ${panel.n}`,
        frame: PANEL_KINDS[panel.kind].frame,
        kind: panel.kind,
        style: panel.style,
        showHs: panel.showHs,
        showFeat: panel.showFeat,
        background: bg(),
        theme: document.documentElement.dataset.theme || 'dark',
        items: panel.items.map((i) => ({
          key: i.key, label: i.label, sub: i.sub, role: i.role,
          colour: i.colour, data: i.data, format: i.format, visible: i.visible,
          points: i.points || null,
        })),
      }, window.location.origin);
    } catch (err) { /* the window went away */ }
  }

  function redock(panel) {
    if (panel.ping) { clearInterval(panel.ping); panel.ping = null; }
    if (panel.popup && !panel.popup.closed) {
      try { panel.popup.close(); } catch (err) { /* fine */ }
    }
    panel.popup = null;
    if (!panel.el) return;
    panel.el.classList.remove('popped');
    const btn = panel.el.querySelector('[data-act=pop]');
    btn.textContent = '⇱';
    btn.title = 'Open this panel in its own window';
    draw(panel);
  }

  /** The undocked window asks for its contents when it loads, and tells the
   *  page when something is hidden, removed or the window is closing. */
  window.addEventListener('message', (e) => {
    if (e.origin !== window.location.origin || !e.data) return;
    const panel = panels.find((p) => p.popup && !p.popup.closed && e.source === p.popup);
    if (!panel) return;
    if (e.data.type === 'ready') pushToPopup(panel);
    if (e.data.type === 'visibility') {
      const item = panel.items.find((i) => i.key === e.data.key);
      if (item) { item.visible = e.data.visible; legend(panel); }
    }
    if (e.data.type === 'remove') removeItem(panel, e.data.key);
    if (e.data.type === 'closing') redock(panel);
  });

  function themeChanged() {
    panels.forEach((p) => {
      if (p.popup) pushToPopup(p);
      else if (p.viewer) {
        try { p.viewer.setBackgroundColor(bg()); p.viewer.render(); } catch (err) { /* fine */ }
      }
    });
  }

  /* Enough to rebuild the panels when a bench is reopened: what each one is,
     how it is drawn, and which structures it was showing. The geometry itself
     comes back from the hits, so nothing is duplicated here. */
  function describe() {
    return panels.filter((p) => !p.popup).map((p) => ({
      id: p.id,
      kind: p.kind,
      style: p.style,
      showHs: p.showHs,
      showFeat: p.showFeat,
      items: p.items.map((i) => ({ key: i.key, role: i.role, label: i.label })),
    }));
  }

  return {
    init,
    describe,
    open: openPanel,
    add,
    removeItem,
    close,
    closeAll,
    target,
    has,
    draw,
    legend,
    relabel,
    setLayout,
    currentLayout,
    resizeAll,
    themeChanged,
    undock,
    redock,
    list: () => panels,
    KINDS: PANEL_KINDS,
  };
})();

globalThis.Viewers = Viewers;
