/* 3D windows.

   Two kinds, deliberately kept apart:

     overlay  structures posed against the 3D query by the shape overlay. Every
              structure in such a window sits in the same frame, so they can be
              read on top of each other.
     poses    docked poses in the receptor's frame. These are different
              conformers, found by a different method, in different coordinates
              - putting them in the same window as a shape overlay would invite
              a comparison that does not mean anything.

   A window can be opened, moved, resized and closed; several can be open at
   once; each lists exactly what it is showing and where each structure came
   from. Classic script, loaded by the page.
   Copyright (c) 2026 Nathan Brown, Croftware. MIT. */

const VIEWER_COLOURS = [
  { name: 'orangeCarbon', hex: '#e0a33c' },
  { name: 'cyanCarbon', hex: '#45c8bf' },
  { name: 'magentaCarbon', hex: '#e06fb4' },
  { name: 'purpleCarbon', hex: '#9b8cf0' },
  { name: 'yellowCarbon', hex: '#d8d05a' },
  { name: 'whiteCarbon', hex: '#dfe6ef' },
];
const REFERENCE_COLOUR = { name: 'greenCarbon', hex: '#6fcf88' };

const KINDS = {
  overlay: {
    label: 'Shape overlay',
    blurb: 'Everything here is posed against the 3D query, so the structures '
      + 'can be read on top of each other.',
  },
  poses: {
    label: 'Docked poses',
    blurb: 'Poses in the receptor frame. These conformers come from docking, '
      + 'not from the shape overlay, so they are kept in their own window.',
  },
};

const Viewers = (() => {
  const windows = [];
  let seq = 0;
  let host = null;
  let zTop = 20;
  let onRequest = () => {};   // the page handles "add the selection"

  function init(hostEl, handlers) {
    host = hostEl;
    onRequest = (handlers && handlers.onRequest) || onRequest;
  }

  function colourFor(win) {
    const used = win.items.filter((i) => i.role === 'hit').length;
    return VIEWER_COLOURS[used % VIEWER_COLOURS.length];
  }

  /** The window a new structure should land in: the one last touched of that
   *  kind, or a new one. */
  function target(kind, openIfNone) {
    const open = windows.filter((w) => w.kind === kind);
    if (open.length) return open.sort((a, b) => b.touched - a.touched)[0];
    return openIfNone === false ? null : open3D(kind);
  }

  function open3D(kind) {
    seq += 1;
    const win = {
      id: `w${seq}`,
      kind,
      n: windows.filter((w) => w.kind === kind).length + 1,
      items: [],
      touched: Date.now(),
      style: 'stick',
      showHs: false,
      viewer: null,
      el: null,
    };
    build(win);
    windows.push(win);
    cascade(win);
    focus(win);
    return win;
  }

  function build(win) {
    const el = document.createElement('div');
    el.className = 'vwin';
    el.innerHTML = `
      <header class="vhead">
        <span class="vkind ${win.kind}">${KINDS[win.kind].label} ${win.n}</span>
        <span class="vcount"></span>
        <span class="vspace"></span>
        <button class="vbtn" data-act="style" title="Drawing style">sticks</button>
        <button class="vbtn" data-act="hs" title="Show hydrogens">H</button>
        <button class="vbtn" data-act="fit" title="Fit the view to what is shown">fit</button>
        <button class="vbtn" data-act="close" title="Close this window">✕</button>
      </header>
      <div class="vbody"></div>
      <div class="vlist"></div>
      <div class="vgrip" title="Resize"></div>`;
    host.appendChild(el);
    win.el = el;
    el.addEventListener('pointerdown', () => focus(win));

    el.querySelector('[data-act=close]').onclick = () => close(win);
    el.querySelector('[data-act=fit]').onclick = () => { draw(win); };
    el.querySelector('[data-act=style]').onclick = (e) => {
      const order = ['stick', 'line', 'sphere'];
      win.style = order[(order.indexOf(win.style) + 1) % order.length];
      e.target.textContent = { stick: 'sticks', line: 'lines', sphere: 'spheres' }[win.style];
      draw(win);
    };
    el.querySelector('[data-act=hs]').onclick = (e) => {
      win.showHs = !win.showHs;
      e.target.classList.toggle('on', win.showHs);
      draw(win);
    };

    /* drag by the header, resize by the grip */
    const head = el.querySelector('.vhead');
    head.onpointerdown = (e) => {
      if (e.target.closest('.vbtn')) return;
      const r = el.getBoundingClientRect();
      const hr = host.getBoundingClientRect();
      const dx = e.clientX - r.left;
      const dy = e.clientY - r.top;
      const move = (ev) => {
        el.style.left = `${Math.max(0, Math.min(hr.width - 80, ev.clientX - hr.left - dx))}px`;
        el.style.top = `${Math.max(0, Math.min(hr.height - 40, ev.clientY - hr.top - dy))}px`;
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    };
    const grip = el.querySelector('.vgrip');
    grip.onpointerdown = (e) => {
      e.stopPropagation();
      const r = el.getBoundingClientRect();
      const move = (ev) => {
        el.style.width = `${Math.max(280, ev.clientX - r.left)}px`;
        el.style.height = `${Math.max(220, ev.clientY - r.top)}px`;
        if (win.viewer) { win.viewer.resize(); win.viewer.render(); }
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        if (win.viewer) { win.viewer.resize(); win.viewer.render(); }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    };
  }

  function cascade(win) {
    const n = windows.length;
    const hostRect = host.getBoundingClientRect();
    const w = Math.min(560, Math.max(320, hostRect.width * 0.46));
    const h = Math.min(460, Math.max(260, hostRect.height * 0.62));
    win.el.style.width = `${w}px`;
    win.el.style.height = `${h}px`;
    win.el.style.left = `${Math.min(hostRect.width - w - 8, 16 + (n % 4) * 28)}px`;
    win.el.style.top = `${Math.min(Math.max(8, hostRect.height - h - 8), 14 + (n % 4) * 26)}px`;
  }

  function focus(win) {
    zTop += 1;
    win.el.style.zIndex = String(zTop);
    win.touched = Date.now();
    windows.forEach((w) => w.el.classList.toggle('focused', w === win));
  }

  function close(win) {
    const at = windows.indexOf(win);
    if (at >= 0) windows.splice(at, 1);
    if (win.viewer) { try { win.viewer.clear(); } catch (err) { /* gone */ } }
    win.el.remove();
  }

  function closeAll() {
    windows.slice().forEach(close);
  }

  /** Lay the open windows out side by side, which is how two of them are
   *  usually compared. */
  function tile() {
    const r = host.getBoundingClientRect();
    const n = windows.length;
    if (!n) return;
    const cols = n === 1 ? 1 : 2;
    const rows = Math.ceil(n / cols);
    windows.forEach((win, i) => {
      const w = r.width / cols - 10;
      const h = r.height / rows - 10;
      win.el.style.left = `${6 + (i % cols) * (w + 8)}px`;
      win.el.style.top = `${6 + Math.floor(i / cols) * (h + 8)}px`;
      win.el.style.width = `${w}px`;
      win.el.style.height = `${h}px`;
      if (win.viewer) { win.viewer.resize(); win.viewer.render(); }
    });
  }

  /** item: { key, label, sub, role: 'reference'|'hit'|'receptor',
   *          data, format } */
  function add(win, item) {
    if (!win) return null;
    if (win.items.some((i) => i.key === item.key)) {
      focus(win);
      return win;
    }
    const colour = item.role === 'reference' || item.role === 'receptor'
      ? REFERENCE_COLOUR : colourFor(win);
    win.items.push(Object.assign({ visible: true, colour }, item));
    draw(win);
    focus(win);
    return win;
  }

  function removeItem(win, key) {
    win.items = win.items.filter((i) => i.key !== key);
    draw(win);
  }

  function has(kind, key) {
    return windows.some((w) => w.kind === kind && w.items.some((i) => i.key === key));
  }

  function draw(win) {
    const body = win.el.querySelector('.vbody');
    if (!win.viewer) {
      win.viewer = $3Dmol.createViewer(body, { backgroundColor: '#0b0f14' });
    }
    const v = win.viewer;
    v.clear();
    let drew = 0;
    const ligands = [];
    win.items.filter((i) => i.visible).forEach((item) => {
      let model = null;
      try {
        model = v.addModel(item.data, item.format);
      } catch (err) {
        return;
      }
      drew += 1;
      if (item.role !== 'receptor') ligands.push(model);
      if (item.role === 'receptor') {
        model.setStyle({}, { cartoon: { color: 'spectrum', opacity: 0.55 } });
        return;
      }
      const sel = win.showHs ? {} : { elem: 'H', invert: true };
      const style = {};
      if (win.style === 'stick') {
        style.stick = { radius: item.role === 'reference' ? 0.11 : 0.16, colorscheme: item.colour.name };
      } else if (win.style === 'line') {
        style.line = { linewidth: item.role === 'reference' ? 2 : 3, colorscheme: item.colour.name };
      } else {
        style.sphere = { scale: 0.32, colorscheme: item.colour.name };
      }
      model.setStyle(sel, style);
    });
    if (drew) {
      /* zoom to the ligands, not the protein: a receptor cartoon would
         otherwise shrink the pose you opened the window to look at */
      let zoomed = false;
      if (ligands.length) {
        try { v.zoomTo({ model: ligands }); zoomed = true; } catch (err) { zoomed = false; }
      }
      if (!zoomed) v.zoomTo();
      v.render();
    }
    body.classList.toggle('empty', !drew);
    legend(win);
  }

  function legend(win) {
    const list = win.el.querySelector('.vlist');
    const count = win.el.querySelector('.vcount');
    count.textContent = win.items.length
      ? `${win.items.filter((i) => i.visible).length} of ${win.items.length} shown`
      : 'nothing added yet';
    if (!win.items.length) {
      list.innerHTML = `<div class="vempty">${KINDS[win.kind].blurb}<br>`
        + `Use the <b>${win.kind === 'overlay' ? '3D' : 'pose'}</b> button on a row of the`
        + ' table to put a structure in here.</div>';
      return;
    }
    list.innerHTML = '';
    win.items.forEach((item) => {
      const row = document.createElement('div');
      row.className = `vitem${item.visible ? '' : ' off'}`;
      row.innerHTML = `<i class="vdot" style="background:${item.colour.hex}"></i>
        <span class="vlabel">${item.label}</span>
        <span class="vsub">${item.sub || ''}</span>
        <button class="vx" title="Remove from this window">✕</button>`;
      row.querySelector('.vlabel').onclick = () => {
        item.visible = !item.visible;
        draw(win);
      };
      row.querySelector('.vdot').onclick = () => {
        item.visible = !item.visible;
        draw(win);
      };
      row.querySelector('.vx').onclick = (e) => {
        e.stopPropagation();
        removeItem(win, item.key);
      };
      list.appendChild(row);
    });
  }

  /** Rename an item wherever it is open - ranks move when a profile changes,
   *  and a window labelled with a stale rank is worse than no label. */
  function relabel(key, label, sub) {
    windows.forEach((win) => {
      const item = win.items.find((i) => i.key === key);
      if (!item) return;
      item.label = label;
      if (sub !== undefined) item.sub = sub;
      legend(win);
    });
  }

  return {
    init, open: open3D, add, removeItem, close, closeAll, tile, target, has, draw, relabel,
    list: () => windows,
    KINDS,
  };
})();

globalThis.Viewers = Viewers;
