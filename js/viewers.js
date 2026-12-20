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

  /* Structure panels are panes on the desk, like the charts and the table;
     the desk owns the layout and the frame. */
  function init(handlers) {
    hooks = handlers || {};
  }

  function bg() {
    return getComputedStyle(document.documentElement)
      .getPropertyValue('--viewer-bg').trim() || '#0b0f14';
  }

  function setLayout(mode) { Desk.setLayout(mode); }

  function currentLayout() { return Desk.currentLayout(); }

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
    const pane = Desk.add({
      id: panel.id,
      kind: 'structure',
      icon: () => (panel.kind === 'poses' ? 'poses' : 'overlay'),
      title: () => `${PANEL_KINDS[panel.kind].label} ${panel.n}`,
      subtitle: () => {
        if (panel.popup) return 'in its own window';
        const shown = panel.items.filter((i) => i.visible && i.role === 'hit');
        if (!shown.length) return '';
        const names = shown.map((i) => i.label).slice(0, 3).join(' · ');
        return shown.length > 3 ? `${names} +${shown.length - 3}` : names;
      },
      menu: () => menuItems(panel),
      onResize: () => {
        if (panel.el && panel.viewer && !panel.popup) {
          try { panel.viewer.resize(); panel.viewer.render(); } catch (err) { /* fine */ }
        }
      },
      onClose: () => {
        if (panel.ping) clearInterval(panel.ping);
        if (panel.popup) { try { panel.popup.close(); } catch (err) { /* gone */ } }
        if (panel.viewer) { try { panel.viewer.clear(); } catch (err) { /* gone */ } }
        const at = panels.indexOf(panel);
        if (at >= 0) panels.splice(at, 1);
        if (active === panel) active = panels[0] || null;
        if (hooks.onCount) hooks.onCount(panels.length);
      },
    });
    panel.pane = pane;
    panel.el = pane.el;
    pane.body.innerHTML = '<div class="pviewer"></div><div class="pnote"></div><div class="plist"></div>';
  }

  /* Everything the panel used to carry as a row of buttons. */
  function menuItems(panel) {
    const styles = { stick: 'sticks', line: 'lines', sphere: 'spheres' };
    return [
      ...(panel.kind === 'overlay' ? [{
        label: 'Dock what is shown here',
        icon: 'poses',
        enabled: () => panel.items.some((i) => i.visible && i.role === 'hit'),
        run: () => hooks.onDockPanel && hooks.onDockPanel(panel),
      }] : []),
      { label: 'Add structures…', icon: 'plus',
        run: () => { if (hooks.onAdd) hooks.onAdd(panel, panel.el.querySelector('.ptype')); } },
      { label: `Drawn as ${styles[panel.style]}`, icon: styles[panel.style], keepOpen: true,
        run: () => {
          const order = ['stick', 'line', 'sphere'];
          panel.style = order[(order.indexOf(panel.style) + 1) % order.length];
          draw(panel);
        } },
      { label: 'Hydrogens', check: () => panel.showHs, keepOpen: true,
        run: () => { panel.showHs = !panel.showHs; draw(panel); } },
      { label: 'Pharmacophore features', check: () => panel.showFeat, keepOpen: true,
        run: () => { panel.showFeat = !panel.showFeat; draw(panel); } },
      { label: 'Fit the view to what is shown', icon: 'fit', run: () => draw(panel) },
      { sep: true },
      { label: panel.popup ? 'Bring it back into the desk' : 'Open in its own window',
        icon: 'undock', run: () => (panel.popup ? redock(panel) : undock(panel)) },
    ];
  }

  function reflow() { Desk.reflow(); }

  function move(panel, by) { Desk.move(panel.id, by); }

  function focus(panel) {
    panel.touched = Date.now();
    if (panel.pane) Desk.focus(panel.pane);
  }

  function close(panel) { Desk.close(panel.id); }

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
    const body = panel.el.querySelector(".pviewer");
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

  /* What is on screen is the point of this pane, so the list of structures
     lives behind one small chip in the corner rather than taking a third of
     the height. The chip still says how many are shown and in what colour,
     and the ids are in the pane's own subtitle, so nothing has to be opened
     to know what is being looked at. */
  function legend(panel) {
    const list = panel.el.querySelector('.plist');
    const note = panel.el.querySelector('.pnote');
    const kind = PANEL_KINDS[panel.kind];
    panel.el.classList.toggle('bare', !panel.items.length);
    closeKey(panel);
    if (!panel.items.length) {
      const missing = hooks.whatIsMissing ? hooks.whatIsMissing(panel.kind) : '';
      note.hidden = false;
      note.innerHTML = missing || kind.empty;
      list.innerHTML = '';
      return;
    }
    note.hidden = true;
    note.innerHTML = '';
    const shown = panel.items.filter((i) => i.visible);
    const dots = panel.items.slice(0, 6).map((i) => `<i class="pdot${i.visible ? '' : ' off'}"
      style="background:${i.colour.hex}"></i>`).join('');
    list.innerHTML = `<button class="pkey" type="button"
        data-tip="What is in this view">${dots}<span>${shown.length}</span></button>`;
    list.querySelector('.pkey').onclick = (e) => {
      e.stopPropagation();
      togglePop(panel, e.currentTarget);
    };
    /* the header carries the ids, so redraw it whenever the contents change */
    Desk.refresh(panel.id);
  }

  function closeKey(panel) {
    const open = panel.el.querySelector('.ppop');
    if (open) open.remove();
  }

  function togglePop(panel, anchor) {
    if (panel.el.querySelector('.ppop')) { closeKey(panel); return; }
    const pop = document.createElement('div');
    pop.className = 'ppop';
    pop.innerHTML = panel.showFeat ? featureKey(panel) : '';
    panel.items.forEach((item) => {
      const row = document.createElement('div');
      row.className = `pitem${item.visible ? '' : ' off'}`;
      row.innerHTML = `<i class="pdot" style="background:${item.colour.hex}"></i>
        <span class="plabel">${item.label}</span>
        <span class="pisub">${item.sub || ''}</span>
        <button class="px" title="Remove from this panel">✕</button>`;
      row.onclick = (e) => {
        if (e.target.closest('.px')) return;
        item.visible = !item.visible;
        draw(panel);
        Desk.refresh(panel.id);
      };
      row.querySelector('.px').onclick = (e) => {
        e.stopPropagation();
        removeItem(panel, item.key);
      };
      pop.appendChild(row);
    });
    anchor.parentNode.appendChild(pop);
    const away = (e) => {
      if (pop.contains(e.target) || e.target === anchor) return;
      closeKey(panel);
      document.removeEventListener('pointerdown', away, true);
    };
    setTimeout(() => document.addEventListener('pointerdown', away, true), 0);
  }

  function renderStrip() { /* the desk draws the tab strip for every pane */ }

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
    Desk.refresh(panel.id);
    if (panel.viewer) { try { panel.viewer.clear(); } catch (err) { /* fine */ } }
    panel.viewer = null;
    panel.el.querySelector(".pviewer").innerHTML = '';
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
    Desk.refresh(panel.id);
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
