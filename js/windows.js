/* windows.js — free-form panel layout.

   A dock in "free" mode behaves like a small desktop: every panel is a window
   that can be dragged by its header, resized from any edge, raised by
   clicking, rolled up to its title bar, or filled to the whole desk. Windows
   snap to the desk edges and to each other, which is what makes a hand-made
   layout look deliberate rather than approximate.

   The tiled layouts are untouched; this module only takes over while the host
   carries the `free` class, and it remembers each panel's geometry so that
   switching to a tiled layout and back returns things where they were.

   Geometry is kept per panel id in fractions of the desk, so a window that was
   placed on a wide screen is still sensible on a narrow one, and so a saved
   bench can be reopened on a different machine. */

const Windows = (() => {
  const TITLE = 30;          /* a rolled-up window is this tall */
  const MIN_W = 180;
  const MIN_H = 110;
  const SNAP = 9;            /* pixels of pull towards an edge */

  const desks = new Map();   /* host element -> desk record */

  function deskOf(host) {
    return desks.get(host) || null;
  }

  function kids(d) {
    return [...d.host.querySelectorAll(`:scope > ${d.child}`)];
  }

  function box(d) {
    const r = d.host.getBoundingClientRect();
    return { w: Math.max(240, r.width), h: Math.max(200, r.height) };
  }

  /* ------------------------------------------------------- geometry */

  function geomFor(d, el, index) {
    const id = el.id || el.dataset.winId || `w${index}`;
    el.dataset.winId = id;
    let g = d.geom.get(id);
    if (!g) {
      g = cascade(d, index);
      d.geom.set(id, g);
    }
    return g;
  }

  /* New windows step down and across, the way a window manager opens them, so
     nothing lands exactly on top of what is already there. */
  function cascade(d, index) {
    const n = index == null ? kids(d).length : index;
    const step = 0.045;
    const w = 0.52;
    const h = 0.56;
    const slot = n % 6;
    return {
      x: Math.min(0.46, 0.03 + slot * step),
      y: Math.min(0.40, 0.03 + slot * step),
      w, h, z: ++d.z, rolled: false, full: false,
    };
  }

  function apply(d, el, g) {
    const b = box(d);
    const w = Math.max(MIN_W, g.w * b.w);
    const h = Math.max(MIN_H, g.h * b.h);
    const x = Math.max(0, Math.min(g.x * b.w, b.w - 40));
    const y = Math.max(0, Math.min(g.y * b.h, b.h - TITLE));
    el.style.left = `${Math.round(x)}px`;
    el.style.top = `${Math.round(y)}px`;
    el.style.width = `${Math.round(Math.min(w, b.w - x))}px`;
    el.style.height = g.rolled ? '' : `${Math.round(Math.min(h, b.h - y))}px`;
    el.style.zIndex = String(g.z);
    el.classList.toggle('rolled', !!g.rolled);
  }

  function layOut(d) {
    kids(d).forEach((el, i) => apply(d, el, geomFor(d, el, i)));
  }

  function raise(d, el) {
    const g = d.geom.get(el.dataset.winId);
    if (!g) return;
    g.z = ++d.z;
    el.style.zIndex = String(g.z);
    for (const other of kids(d)) other.classList.toggle('active', other === el);
  }

  /* --------------------------------------------------------- snapping */

  /* Candidate lines to snap to: the desk's own edges, and the edges of every
     other window. */
  function guides(d, el) {
    const b = box(d);
    const xs = [0, b.w];
    const ys = [0, b.h];
    for (const other of kids(d)) {
      if (other === el) continue;
      const g = d.geom.get(other.dataset.winId);
      if (!g) continue;
      xs.push(g.x * b.w, (g.x + g.w) * b.w);
      ys.push(g.y * b.h, (g.y + g.h) * b.h);
    }
    return { xs, ys, b };
  }

  function pull(value, lines) {
    let best = value;
    let gap = SNAP;
    for (const line of lines) {
      const dist = Math.abs(line - value);
      if (dist < gap) { gap = dist; best = line; }
    }
    return best;
  }

  /* ----------------------------------------------------------- input */

  function startDrag(d, el, e) {
    const g = d.geom.get(el.dataset.winId);
    if (!g || g.full) return;
    const b = box(d);
    const host = d.host.getBoundingClientRect();
    const grabX = e.clientX - host.left - g.x * b.w;
    const grabY = e.clientY - host.top - g.y * b.h;
    const w = g.w * b.w;
    const h = g.rolled ? TITLE : g.h * b.h;
    const { xs, ys } = guides(d, el);
    d.host.classList.add('dragging');

    const move = (ev) => {
      let x = ev.clientX - host.left - grabX;
      let y = ev.clientY - host.top - grabY;
      if (!ev.altKey) {
        const sx = pull(x, xs);
        const sxr = pull(x + w, xs) - w;
        x = Math.abs(sx - x) <= Math.abs(sxr - x) ? sx : sxr;
        const sy = pull(y, ys);
        const syb = pull(y + h, ys) - h;
        y = Math.abs(sy - y) <= Math.abs(syb - y) ? sy : syb;
      }
      x = Math.max(0, Math.min(x, b.w - Math.min(w, 60)));
      y = Math.max(0, Math.min(y, b.h - TITLE));
      g.x = x / b.w;
      g.y = y / b.h;
      el.style.left = `${Math.round(x)}px`;
      el.style.top = `${Math.round(y)}px`;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      d.host.classList.remove('dragging');
      d.changed();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function startResize(d, el, e, edge) {
    const g = d.geom.get(el.dataset.winId);
    if (!g || g.full) return;
    const b = box(d);
    const host = d.host.getBoundingClientRect();
    const sx = e.clientX;
    const sy = e.clientY;
    const ox = g.x * b.w;
    const oy = g.y * b.h;
    const ow = g.w * b.w;
    const oh = g.h * b.h;
    const { xs, ys } = guides(d, el);
    d.host.classList.add('dragging');

    const move = (ev) => {
      let x = ox;
      let y = oy;
      let w = ow;
      let h = oh;
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (edge.includes('e')) w = ow + dx;
      if (edge.includes('s')) h = oh + dy;
      if (edge.includes('w')) { x = ox + dx; w = ow - dx; }
      if (edge.includes('n')) { y = oy + dy; h = oh - dy; }
      if (!ev.altKey) {
        if (edge.includes('e')) w = pull(x + w, xs) - x;
        if (edge.includes('s')) h = pull(y + h, ys) - y;
        if (edge.includes('w')) { const nx = pull(x, xs); w += x - nx; x = nx; }
        if (edge.includes('n')) { const ny = pull(y, ys); h += y - ny; y = ny; }
      }
      w = Math.max(MIN_W, Math.min(w, b.w - x));
      h = Math.max(MIN_H, Math.min(h, b.h - y));
      x = Math.max(0, x);
      y = Math.max(0, y);
      g.x = x / b.w; g.y = y / b.h; g.w = w / b.w; g.h = h / b.h;
      g.rolled = false;
      el.classList.remove('rolled');
      el.style.left = `${Math.round(x)}px`;
      el.style.top = `${Math.round(y)}px`;
      el.style.width = `${Math.round(w)}px`;
      el.style.height = `${Math.round(h)}px`;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      d.host.classList.remove('dragging');
      d.changed();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function addHandles(d, el) {
    if (el.dataset.winHandles) return;
    el.dataset.winHandles = '1';
    for (const edge of ['n', 'e', 's', 'w', 'se']) {
      const h = document.createElement('i');
      h.className = `rz ${edge}`;
      h.addEventListener('pointerdown', (e) => {
        if (!d.host.classList.contains('free')) return;
        e.preventDefault();
        e.stopPropagation();
        raise(d, el);
        startResize(d, el, e, edge);
      });
      el.append(h);
    }
    el.addEventListener('pointerdown', () => {
      if (d.host.classList.contains('free')) raise(d, el);
    }, true);

    const head = el.querySelector(`:scope > ${d.handle}`);
    if (head) {
      head.addEventListener('pointerdown', (e) => {
        if (!d.host.classList.contains('free')) return;
        if (e.target.closest('button,select,input,.rz')) return;
        e.preventDefault();
        raise(d, el);
        startDrag(d, el, e);
      });
      head.addEventListener('dblclick', (e) => {
        if (!d.host.classList.contains('free')) return;
        if (e.target.closest('button,select,input')) return;
        toggleFull(d, el);
      });
    }
  }

  function toggleFull(d, el) {
    const g = d.geom.get(el.dataset.winId);
    if (!g) return;
    if (g.full) {
      Object.assign(g, g.full);
      g.full = false;
    } else {
      g.full = { x: g.x, y: g.y, w: g.w, h: g.h };
      Object.assign(g, { x: 0, y: 0, w: 1, h: 1, rolled: false });
    }
    apply(d, el, g);
    d.changed();
  }

  function toggleRoll(d, el) {
    const g = d.geom.get(el.dataset.winId);
    if (!g) return;
    g.rolled = !g.rolled;
    apply(d, el, g);
    d.changed();
  }

  /* -------------------------------------------------------- tidy up */

  /* Lay the windows out in as square a grid as the count allows, which is what
     "tidy" means on every desktop that has the command. */
  function tidy(host) {
    const d = deskOf(host);
    if (!d) return;
    const list = kids(d);
    if (!list.length) return;
    const cols = Math.ceil(Math.sqrt(list.length));
    const rows = Math.ceil(list.length / cols);
    list.forEach((el, i) => {
      const g = d.geom.get(el.dataset.winId) || cascade(d, i);
      Object.assign(g, {
        x: (i % cols) / cols,
        y: Math.floor(i / cols) / rows,
        w: 1 / cols,
        h: 1 / rows,
        rolled: false,
        full: false,
      });
      d.geom.set(el.dataset.winId, g);
      apply(d, el, g);
    });
    d.changed();
  }

  /* ---------------------------------------------------------- public */

  function register(host, opts) {
    let d = deskOf(host);
    if (d) return d;
    d = {
      host,
      child: opts.child,
      handle: opts.handle,
      geom: new Map(),
      z: 10,
      changed: opts.onChange || (() => {}),
    };
    desks.set(host, d);
    /* keep windows inside the desk when the desk itself changes size */
    const ro = new ResizeObserver(() => { if (host.classList.contains('free')) layOut(d); });
    ro.observe(host);
    return d;
  }

  /* Called whenever the dock re-renders: makes sure every panel can be
     dragged, and positions them if the desk is live. */
  function sync(host) {
    const d = deskOf(host);
    if (!d) return;
    const free = host.classList.contains('free');
    for (const el of kids(d)) {
      addHandles(d, el);
      if (!free) {
        el.style.left = el.style.top = el.style.width = el.style.height = el.style.zIndex = '';
        el.classList.remove('rolled', 'active');
      }
    }
    if (free) layOut(d);
  }

  function isFree(host) {
    return !!host && host.classList.contains('free');
  }

  /* Geometry for the bench file, and the way back in. */
  function save(host) {
    const d = deskOf(host);
    if (!d) return null;
    const out = {};
    for (const [k, v] of d.geom) out[k] = { ...v, full: v.full || false };
    return out;
  }

  function load(host, saved) {
    const d = deskOf(host);
    if (!d || !saved) return;
    d.geom.clear();
    for (const [k, v] of Object.entries(saved)) {
      d.geom.set(k, { ...v });
      d.z = Math.max(d.z, v.z || 0);
    }
    sync(host);
  }

  function reset(host) {
    const d = deskOf(host);
    if (!d) return;
    d.geom.clear();
    sync(host);
  }

  /* Items a panel's own menu can offer while the desk is live. */
  function menuItems(host, el) {
    const d = deskOf(host);
    if (!d || !isFree(host)) return [];
    const g = d.geom.get(el.dataset.winId);
    return [
      { sep: true },
      { label: g && g.full ? 'Restore the window' : 'Fill the desk', icon: 'maximise', run: () => toggleFull(d, el) },
      { label: g && g.rolled ? 'Unroll the window' : 'Roll up to the title', icon: 'minimise', run: () => toggleRoll(d, el) },
      { label: 'Tidy the windows', icon: 'tidy', run: () => tidy(host) },
    ];
  }

  return { register, sync, tidy, save, load, reset, isFree, menuItems };
})();

globalThis.Windows = Windows;
