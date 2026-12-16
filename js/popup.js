/* The undocked structure panel. It renders what the page sends and reports
   back what changes here, so docking it again loses nothing.
   Copyright (c) 2026 Nathan Brown, Croftware. MIT. */

let viewer = null;
let state = {
  items: [], style: 'stick', showHs: false, showFeat: false, background: '#0b0f14',
};

/* same order and colours as js/viewers.js */
const FEATURE_STYLE = [
  { name: 'donor', hex: '#4f8cff', radius: 0.55 },
  { name: 'acceptor', hex: '#e2695f', radius: 0.55 },
  { name: 'cation', hex: '#9b8cf0', radius: 0.6 },
  { name: 'anion', hex: '#f2a35c', radius: 0.6 },
  { name: 'ring', hex: '#56c878', radius: 0.8 },
];

function drawFeatures(item) {
  const open = item.role === 'reference' || item.role === 'receptor';
  (item.points || []).forEach((pt) => {
    const def = FEATURE_STYLE[pt.t] || FEATURE_STYLE[0];
    try {
      viewer.addSphere({
        center: { x: pt.x, y: pt.y, z: pt.z },
        radius: open ? def.radius * 1.25 : def.radius,
        color: def.hex,
        alpha: open ? 0.22 : 0.6,
        wireframe: open,
      });
    } catch (err) { /* older 3Dmol */ }
  });
}

const $ = (sel) => document.querySelector(sel);

function send(msg) {
  if (window.opener && !window.opener.closed) {
    window.opener.postMessage(msg, window.location.origin);
  }
}

function styleFor(item) {
  const thin = item.role === 'reference';
  if (state.style === 'line') {
    return { line: { linewidth: thin ? 2 : 3.5, colorscheme: item.colour.name } };
  }
  if (state.style === 'sphere') {
    return { sphere: { scale: thin ? 0.26 : 0.33, colorscheme: item.colour.name } };
  }
  return { stick: { radius: thin ? 0.1 : 0.16, colorscheme: item.colour.name } };
}

function draw() {
  if (!viewer) viewer = $3Dmol.createViewer($('#viewer'), { backgroundColor: state.background });
  try { viewer.setBackgroundColor(state.background); } catch (err) { /* fine */ }
  viewer.clear();
  let drew = 0;
  const ligands = [];
  state.items.filter((i) => i.visible).forEach((item) => {
    let model = null;
    try { model = viewer.addModel(item.data, item.format); } catch (err) { return; }
    drew += 1;
    if (item.role === 'receptor') {
      model.setStyle({}, { cartoon: { color: 'spectrum', opacity: 0.5 } });
      return;
    }
    try { ligands.push(model.getID()); } catch (err) { /* older build */ }
    model.setStyle(state.showHs ? {} : { elem: 'H', invert: true }, styleFor(item));
    if (state.showFeat && item.points) drawFeatures(item);
  });
  if (drew) {
    let zoomed = false;
    if (ligands.length && ligands.length < drew) {
      try { viewer.zoomTo({ model: ligands }); zoomed = true; } catch (err) { zoomed = false; }
    }
    if (!zoomed) { try { viewer.zoomTo(); } catch (err) { /* nothing to fit */ } }
    /* a shade closer than the exact fit: a wide, short panel otherwise
         leaves the molecule small in the middle */
      try { viewer.zoom(1.15); } catch (err) { /* fine */ }
      viewer.render();
  }
  legend();
}

function legend() {
  const list = $('#list');
  list.innerHTML = '';
  if (!state.items.length) {
    list.innerHTML = '<div class="sub" style="margin:4px">Nothing in this panel yet.</div>';
    return;
  }
  state.items.forEach((item) => {
    const row = document.createElement('div');
    row.className = `item${item.visible ? '' : ' off'}`;
    row.innerHTML = `<i class="dot" style="background:${item.colour.hex}"></i>
      <span>${item.label}</span><span class="sub">${item.sub || ''}</span>
      <button class="x" title="Remove">✕</button>`;
    row.onclick = (e) => {
      if (e.target.closest('.x')) return;
      item.visible = !item.visible;
      send({ type: 'visibility', key: item.key, visible: item.visible });
      draw();
    };
    row.querySelector('.x').onclick = (e) => {
      e.stopPropagation();
      state.items = state.items.filter((i) => i.key !== item.key);
      send({ type: 'remove', key: item.key });
      draw();
    };
    list.appendChild(row);
  });
}

window.addEventListener('message', (e) => {
  if (e.origin !== window.location.origin || !e.data || e.data.type !== 'panel') return;
  state = Object.assign(state, e.data);
  document.documentElement.dataset.theme = e.data.theme || 'dark';
  document.title = `${e.data.title} — Pareto Forge`;
  $('#kind').textContent = e.data.title;
  $('#kind').className = `kind ${e.data.kind}`;
  $('#frame').textContent = e.data.frame || '';
  $('#style').textContent = { stick: 'sticks', line: 'lines', sphere: 'spheres' }[state.style];
  $('#hs').classList.toggle('on', !!state.showHs);
  $('#feat').classList.toggle('on', !!state.showFeat);
  draw();
});

$('#style').onclick = () => {
  const order = ['stick', 'line', 'sphere'];
  state.style = order[(order.indexOf(state.style) + 1) % order.length];
  $('#style').textContent = { stick: 'sticks', line: 'lines', sphere: 'spheres' }[state.style];
  draw();
};
$('#feat').onclick = () => {
  state.showFeat = !state.showFeat;
  $('#feat').classList.toggle('on', state.showFeat);
  draw();
};
$('#hs').onclick = () => {
  state.showHs = !state.showHs;
  $('#hs').classList.toggle('on', state.showHs);
  draw();
};
$('#fit').onclick = () => draw();
window.addEventListener('resize', () => {
  if (viewer) { viewer.resize(); viewer.render(); }
});
window.addEventListener('beforeunload', () => send({ type: 'closing' }));

send({ type: 'ready' });
