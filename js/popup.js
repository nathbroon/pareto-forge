/* The undocked structure panel. It renders what the page sends and reports
   back what changes here, so docking it again loses nothing.
   Copyright (c) 2026 Nathan Brown, Croftware. MIT. */

let viewer = null;
let state = { items: [], style: 'stick', showHs: false, background: '#0b0f14' };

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
  });
  if (drew) {
    let zoomed = false;
    if (ligands.length && ligands.length < drew) {
      try { viewer.zoomTo({ model: ligands }); zoomed = true; } catch (err) { zoomed = false; }
    }
    if (!zoomed) { try { viewer.zoomTo(); } catch (err) { /* nothing to fit */ } }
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
  draw();
});

$('#style').onclick = () => {
  const order = ['stick', 'line', 'sphere'];
  state.style = order[(order.indexOf(state.style) + 1) % order.length];
  $('#style').textContent = { stick: 'sticks', line: 'lines', sphere: 'spheres' }[state.style];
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
