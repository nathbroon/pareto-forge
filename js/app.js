/* Pareto Forge - the page. Holds the state, draws the interface, and hands
   the work to js/worker.js. Nothing here does chemistry except depiction.
   Copyright (c) 2026 Nathan Brown, Croftware. MIT. */

/* eslint-disable no-use-before-define */
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const el = (tag, attrs, html) => {
  const n = document.createElement(tag);
  Object.entries(attrs || {}).forEach(([k, v]) => {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined) n.setAttribute(k, v);
  });
  if (html !== undefined) n.innerHTML = html;
  return n;
};
const fmt = (v, dp) => (v === null || v === undefined || Number.isNaN(v) ? '—' : Number(v).toFixed(dp));

/* --------------------------------------------------------------- state */

const S = {
  config: null,
  rdkit: null,
  worker: null,
  ready: false,
  strategy: 'denovo',
  model: { mode: 'geometric', metric: 'euclidean' },
  profile: [],
  pools: { caps: null, linkers: null, source: 'built-in' },
  transforms: Build.TRANSFORMS.map((t, i) => i),
  results: [],
  selected: null,
  running: false,
  queryMolblock: null,
  queryInfo: null,
  receptor: null,
  docking: false,
  sort: { key: 'rank', dir: 1 },
  settings: {},
  libraries: [],
};

/** Load one of the bundled sets into a text box. */
async function loadBundled(id, target) {
  try {
    const text = await (await fetch(`data/${id}.smi`)).text();
    const smiles = text.split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean);
    const node = $(target);
    if (!node) return;
    node.value = smiles.join('\n');
    node.dispatchEvent(new Event('input'));
    save();
    if (target === '#query') renderQueryCard();
    toast(`${smiles.length} structures loaded.`);
  } catch (err) {
    toast('That set could not be loaded.', true);
  }
}

/** Chips that load the bundled sets. */
function bundledChips(target, use) {
  const chips = el('div', { class: 'chips' });
  S.libraries.filter((l) => !use || l.use === use).forEach((l) => {
    chips.append(el('span', {
      class: 'chip', title: l.description, onclick: () => loadBundled(l.id, target),
    }, `${l.name} (${l.count})`));
  });
  return chips;
}

const SETTINGS = [
  { id: 'population', label: 'Population', min: 20, max: 400, step: 10, value: 80,
    when: ['denovo'], help: 'Molecules kept from one generation to the next.' },
  { id: 'generations', label: 'Generations', min: 2, max: 200, step: 1, value: 25,
    when: ['denovo'] },
  { id: 'elite', label: 'Elite fraction', min: 0, max: 0.6, step: 0.05, value: 0.2, dp: 2,
    when: ['denovo'], help: 'Carried over unchanged, so the best is never lost.' },
  { id: 'tournament', label: 'Tournament size', min: 2, max: 8, step: 1, value: 3,
    when: ['denovo'] },
  { id: 'rounds', label: 'Growth rounds', min: 1, max: 8, step: 1, value: 3, when: ['grow'] },
  { id: 'beam', label: 'Beam width', min: 4, max: 200, step: 4, value: 24,
    when: ['grow', 'transform'], help: 'How many partial structures carry on to the next round.' },
  { id: 'perParent', label: 'Children per parent', min: 5, max: 200, step: 5, value: 40,
    when: ['grow'] },
  { id: 'depth', label: 'Transform steps', min: 1, max: 5, step: 1, value: 2, when: ['transform'] },
  { id: 'maxCandidates', label: 'Candidate cap', min: 100, max: 20000, step: 100, value: 4000,
    when: ['enumerate', 'reaction', 'library'] },
  { id: 'shapeTop', label: '3D overlay: top N per batch', min: 0, max: 200, step: 5, value: 25,
    help: 'Conformers and the shape overlay are the slow part, so only the most'
      + ' promising of each batch get them.' },
  { id: 'nConfs', label: 'Conformers per candidate', min: 1, max: 12, step: 1, value: 3 },
  { id: 'seed', label: 'Random seed', min: 1, max: 9999, step: 1, value: 42,
    help: 'The same seed and the same settings give the same run.' },
];

/* ------------------------------------------------------------ boot */

async function boot() {
  try {
    S.config = await (await fetch('config.json')).json();
  } catch (err) {
    S.config = { branding: {}, defaults: {} };
  }
  try {
    S.libraries = await (await fetch('data/libraries.json')).json();
  } catch (err) {
    S.libraries = [];
  }
  const b = S.config.branding || {};
  if (b.title) { $('#brandName').textContent = b.title; document.title = `${b.title} — multi-objective molecular design`; }
  if (b.subtitle) $('#brandTag').textContent = b.subtitle;
  /* the accent is applied per theme in applyTheme, so branding does not
     override the light palette with a dark-theme colour */

  restore();
  let savedTheme = 'system';
  try { savedTheme = localStorage.getItem('pareto-forge-theme') || 'system'; } catch (err) { /* fine */ }
  S.theme = savedTheme;
  document.documentElement.dataset.theme = resolveTheme(savedTheme);
  $('#theme').value = savedTheme;
  buildStrategies();
  buildModes();
  buildPresets();
  buildProfile(S.profile.length ? null : (S.config.defaults || {}).preset || 'oral');
  buildSettings();
  buildAxes();
  wire();
  applyTheme(savedTheme, true);

  if (typeof SharedArrayBuffer !== 'function' || self.crossOriginIsolated === false) {
    $('#receptorInfo').innerHTML = '<b>Docking is not available on this copy of the page.</b>'
      + ' Vina needs cross-origin isolation, which needs COOP and COEP headers or the'
      + ' service worker that stands in for them. Everything else works; for docking,'
      + ' use the GitHub Pages copy or serve the repository yourself.';
    $('#pdbCode').disabled = true;
    $('#btnReceptor').disabled = true;
    $('#btnReceptorFile').disabled = true;
  }

  Viewers.init($('#dock'), $('#pstrip'), {
    onCount: (n) => {
      $('#dockwrap').hidden = n === 0;
      $('#gutterD').hidden = n === 0;
      $('#dockCount').textContent = n ? `${n} panel${n > 1 ? 's' : ''}` : '';
      setTimeout(() => { drawPlot(); drawParallel(); Viewers.resizeAll(); }, 30);
    },
    onLayout: (mode) => {
      $$('#layoutSeg button').forEach((b) => b.classList.toggle('on', b.dataset.layout === mode));
    },
    onAdd: (panel, anchor) => panelMenu(panel, anchor),
    onBlocked: () => toast('The browser blocked that window — allow pop-ups for this'
      + ' page to undock a panel.', true),
    whatIsMissing: (kind) => {
      if (kind === 'overlay' && !S.queryMolblock) {
        return 'No 3D query yet. Tick <b>use the first structure as a 3D shape query</b>'
          + ' in step 1, then add a hit with the <b>3D</b> button on its row.';
      }
      if (kind === 'poses' && !S.receptor) {
        return 'No receptor yet. Give a PDB code or open a PDB file in step 5, then'
          + ' use the <b>dock</b> button on a row.';
      }
      if (!S.results.length) return 'No hits yet — press <b>Design</b> first.';
      return '';
    },
  });

  S.worker = new Worker('js/worker.js');
  S.worker.onmessage = onWorker;
  S.worker.postMessage({ cmd: 'init' });

  initRDKitModule({ locateFile: () => 'vendor/RDKit_minimal.wasm' }).then((mod) => {
    S.rdkit = mod;
    renderQueryCard();
  });
}

function onWorker(ev) {
  const m = ev.data;
  switch (m.type) {
    case 'ready':
      S.ready = true;
      $('#pillEngine').innerHTML = `RDKit <b>${m.version.split(' ')[0]}</b> · on the device`;
      $('#btnRun').disabled = false;
      break;
    case 'progress': onProgress(m); break;
    case 'done': onDone(m); break;
    case 'reference':
      S.queryInfo = m.info;
      S.queryPoints = m.info.points || null;
      renderQueryCard();
      if (S.refResolve) { S.refResolve(m.info); S.refResolve = null; }
      break;
    case 'conformer':
      S.queryMolblock = m.molblock;
      if (m.id === 'query') {
        if (S.queryMolblock) S.worker.postMessage({ cmd: 'reference', molblock: S.queryMolblock });
        else if (S.refReject) { S.refReject(new Error('no conformer')); S.refReject = null; }
      }
      break;
    case 'overlay': onOverlayResult(m); break;
    case 'harvest': onHarvest(m.pools); break;
    case 'rescored':
      S.results = m.results.map((c) => Object.assign(c, (S.carry && S.carry.get(c.smiles)) || {}));
      renderAll();
      break;
    case 'error':
      toast(m.error, true);
      stopUi();
      break;
    default: break;
  }
}

/* ------------------------------------------------------------ strategies */

function buildStrategies() {
  const host = $('#strategies');
  host.innerHTML = '';
  const notes = {
    library: 'Score a set you already have.',
    enumerate: 'A scaffold with attachment points, times your R-group lists.',
    reaction: 'Reagent lists through a reaction SMARTS.',
    grow: 'Add fragments to a seed, keeping the best as you go.',
    link: 'Join two fragments through a linker library.',
    transform: 'Single-point medicinal-chemistry changes, one step at a time.',
    denovo: 'A graph genetic algorithm: crossover and mutation on whole molecules.',
  };
  Object.entries(Generate.STRATEGIES).forEach(([id, s]) => {
    host.appendChild(el('div', {
      class: `scard${S.strategy === id ? ' on' : ''}`,
      'data-id': id,
      onclick: () => { S.strategy = id; buildStrategies(); buildStratOptions(); buildSettings(); save(); },
    }, `<div class="n">${s.label}</div><div class="d">${notes[id] || ''}</div>`));
  });
  buildStratOptions();
}

function buildStratOptions() {
  const host = $('#stratOpts');
  host.innerHTML = '';
  const area = (id, placeholder, value) => {
    const t = el('textarea', { id, spellcheck: 'false', placeholder });
    t.value = value || '';
    t.addEventListener('change', save);
    host.appendChild(t);
  };
  if (S.strategy === 'library') {
    area('libraryText', 'SMILES to screen, one per line (an optional name after a space).',
      S.settings.libraryText);
    host.appendChild(bundledChips('#libraryText'));
    host.appendChild(el('p', { class: 'hint' },
      'Drop a .smi or .csv onto this box, or start from a bundled set.'));
    dropTarget($('#libraryText'));
  } else if (S.strategy === 'enumerate') {
    host.appendChild(el('input', {
      type: 'text', id: 'scaffold', spellcheck: 'false',
      placeholder: 'Scaffold with attachment points: [*:1]c1ccc(C(=O)N[*:2])cc1',
      value: S.settings.scaffold || '',
      onchange: (e) => { S.settings.scaffold = e.target.value; save(); buildStratOptions(); },
    }));
    const points = [...new Set(((S.settings.scaffold || '').match(/\[\*:(\d)\]/g) || []))];
    points.forEach((p, i) => {
      area(`rgroup${i}`, `R-groups for ${p}, one per line as [*:1]C — blank uses the fragment pool`,
        (S.settings.rgroups || [])[i]);
    });
    host.appendChild(el('p', { class: 'hint' },
      points.length ? `${points.length} attachment point${points.length > 1 ? 's' : ''}.`
        : 'Add [*:1] (and [*:2], …) to the scaffold to mark where R-groups go.'));
  } else if (S.strategy === 'reaction') {
    host.appendChild(el('input', {
      type: 'text', id: 'reaction', spellcheck: 'false',
      placeholder: 'Reaction SMARTS: [c:1][OH].[C:2](=O)[OH]>>[c:1]OC(=O)[C:2]',
      value: S.settings.reaction || '',
      onchange: (e) => { S.settings.reaction = e.target.value; save(); buildStratOptions(); },
    }));
    const n = countReactants(S.settings.reaction || '');
    for (let i = 0; i < Math.max(1, n); i += 1) {
      area(`reagent${i}`, `Reagent list ${i + 1}, one SMILES per line`, (S.settings.reagents || [])[i]);
    }
    host.appendChild(el('p', { class: 'hint' },
      n ? `${n} reactant${n > 1 ? 's' : ''} in the scheme.`
        : 'Write the scheme with mapped atoms, reactants separated by a full stop.'));
  } else if (S.strategy === 'transform') {
    const chips = el('div', { class: 'chips' });
    Build.TRANSFORMS.forEach(([name], i) => {
      chips.appendChild(el('span', {
        class: `chip${S.transforms.includes(i) ? ' on' : ''}`,
        onclick: (e) => {
          const at = S.transforms.indexOf(i);
          if (at >= 0) S.transforms.splice(at, 1); else S.transforms.push(i);
          e.target.classList.toggle('on');
          save();
        },
      }, name));
    });
    host.appendChild(chips);
    host.appendChild(el('div', { class: 'btnrow' }, '')).append(
      el('button', { class: 'btn', onclick: () => { S.transforms = Build.TRANSFORMS.map((t, i) => i); buildStratOptions(); } }, 'All'),
      el('button', { class: 'btn', onclick: () => { S.transforms = []; buildStratOptions(); } }, 'None'),
    );
  } else if (S.strategy === 'link') {
    host.appendChild(el('p', { class: 'hint' },
      'Each pair of seed structures is joined through every linker in the pool.'));
  } else if (S.strategy === 'grow') {
    host.appendChild(el('label', { class: 'row' }, '')).append(
      Object.assign(document.createElement('input'), {
        type: 'checkbox', id: 'aromaticOnly', checked: !!S.settings.aromaticOnly,
        onchange: (e) => { S.settings.aromaticOnly = e.target.checked; save(); },
      }),
      document.createTextNode(' Grow only on aromatic C-H positions'),
    );
  } else if (S.strategy === 'denovo') {
    host.appendChild(el('p', { class: 'hint' },
      'Operators: crossover at a cut bond, grow, swap a substituent, trim, scaffold hop'
      + ' and transform. Weights are in the About panel.'));
  }
  renderPool();
}

function countReactants(smarts) {
  const left = (smarts || '').split('>>')[0] || '';
  if (!left.trim()) return 0;
  let depth = 0; let n = 1;
  for (let i = 0; i < left.length; i += 1) {
    const ch = left[i];
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth -= 1;
    else if (ch === '.' && depth === 0) n += 1;
  }
  return n;
}

function dropTarget(node) {
  if (!node) return;
  node.addEventListener('dragover', (e) => { e.preventDefault(); });
  node.addEventListener('drop', async (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (f) node.value = await f.text();
    save();
  });
}

/* --------------------------------------------------------- the profile */

const MODES = [
  ['geometric', 'Desirability, geometric mean',
    'Each property gets a curve; the score is the weighted geometric mean, so a '
    + 'zero anywhere sinks the molecule. The usual starting point.'],
  ['sum', 'Desirability, weighted sum',
    'A weighted average instead, which lets a strong property compensate for a weak one.'],
  ['worst', 'Worst term only',
    'The score is the weakest objective, weighted. Nothing compensates for anything.'],
  ['probabilistic', 'Probability of success',
    'Each property carries an uncertainty; the score is the chance the molecule really '
    + 'does meet every criterion. Candidates within one standard deviation of each other '
    + 'are marked as tied rather than ranked.'],
  ['pareto', 'Pareto ranking',
    'No weights at all. Candidates are sorted into non-dominated fronts and spread out '
    + 'within a front by crowding distance, so the trade-off surface comes back whole.'],
  ['reference', 'Distance from an ideal',
    'The ideal is the middle of each window; the score falls with weighted distance from it.'],
  ['expression', 'An expression you write',
    'Score with your own formula over the property keys.'],
];

function buildModes() {
  const host = $('#modes');
  host.innerHTML = '';
  MODES.forEach(([id, label]) => {
    host.appendChild(el('span', {
      class: `chip${S.model.mode === id ? ' on' : ''}`,
      onclick: () => {
        S.model.mode = id;
        $('#expressionBox').hidden = id !== 'expression';
        buildModes();
        save();
        if (S.results.length) rescore();
      },
    }, label));
  });
  const note = MODES.find((m) => m[0] === S.model.mode);
  $('#modeNote').textContent = note ? note[2] : '';
  $('#expressionBox').hidden = S.model.mode !== 'expression';
}

function buildPresets() {
  const host = $('#presets');
  host.innerHTML = '';
  Object.entries(Objectives.PRESETS).forEach(([id, p]) => {
    host.appendChild(el('span', {
      class: 'chip',
      onclick: () => { buildProfile(id); save(); if (S.results.length) rescore(); },
    }, p.label));
  });
}

const DEFAULT_KEYS = ['mw', 'clogp', 'tpsa', 'hbd', 'hba', 'rotb', 'fsp3', 'qed', 'sync', 'alerts'];

function buildProfile(presetName) {
  if (presetName) {
    const keys = S.profile.length ? S.profile.map((p) => p.key) : DEFAULT_KEYS.slice();
    const extra = Object.keys(Objectives.PRESETS[presetName].over || {})
      .filter((k) => !keys.includes(k));
    S.profile = Objectives.buildProfile(keys.concat(extra), presetName, Chem.PROPERTY_LABELS);
  }
  renderCurves();
}

function renderCurves() {
  const host = $('#curves');
  host.innerHTML = '';
  S.profile.forEach((spec, i) => {
    const row = el('div', { class: `curve${spec.use ? '' : ' off'}` });
    const num = (field, width) => el('input', {
      type: 'number',
      value: spec[field] === null || spec[field] === undefined ? '' : spec[field],
      step: 'any',
      style: width ? `width:${width}px` : null,
      title: field.replace('_', ' '),
      onchange: (e) => {
        const v = e.target.value === '' ? null : Number(e.target.value);
        spec[field] = v;
        if (field === 'weight') spec.use = v > 0;
        drawCurve(row.querySelector('canvas'), spec);
        row.classList.toggle('off', !spec.use);
        save();
        if (S.results.length) rescore();
      },
    });
    const head = el('div', { class: 'crow' });
    head.append(
      el('span', {
        class: 'nm',
        title: `${spec.label} — click to turn off`,
        onclick: () => {
          spec.use = !spec.use;
          if (spec.use && !spec.weight) spec.weight = 1;
          renderCurves();
          save();
          if (S.results.length) rescore();
        },
      }, `${spec.short}<small>${spec.use ? 'scored' : 'reported'}</small>`),
      num('lo_hard'), num('lo_ideal'), num('hi_ideal'), num('hi_hard'),
      el('span', { class: 'sp' }),
      num('weight', 46),
    );
    const drop = el('span', {
      class: 'hardbox',
      title: 'Treat the outer limits as a filter rather than a penalty',
    });
    const cb = el('input', {
      type: 'checkbox',
      onchange: (e) => { spec.hard = e.target.checked; save(); if (S.results.length) rescore(); },
    });
    cb.checked = !!spec.hard;
    drop.append(cb, document.createTextNode('filter'));
    head.append(drop);
    head.append(el('span', {
      class: 'hardbox',
      title: 'Remove this property from the profile',
      onclick: () => { S.profile.splice(i, 1); renderCurves(); save(); },
      style: 'cursor:pointer',
    }, '✕'));
    row.append(head);
    const cv = el('canvas');
    row.append(cv);
    if (S.model.mode === 'probabilistic') {
      const sig = el('div', { class: 'crow' });
      sig.append(el('span', { class: 'nm' }, '<small>uncertainty ±</small>'), num('sigma', 56));
      row.append(sig);
    }
    host.append(row);
    drawCurve(cv, spec);
  });
  $('#profileCount').textContent = `${S.profile.filter((p) => p.use).length} scored`;
}

/** A little sketch of the desirability curve, drawn over the span the four
 *  points describe. */
/** One place to read a theme colour from the stylesheet. */
function css(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function drawCurve(cv, spec) {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth || 300;
  const h = 26;
  cv.width = w * dpr; cv.height = h * dpr;
  const g = cv.getContext('2d');
  g.scale(dpr, dpr);
  g.clearRect(0, 0, w, h);
  const vals = ['lo_hard', 'lo_ideal', 'hi_ideal', 'hi_hard']
    .map((k) => spec[k]).filter((v) => v !== null && v !== undefined && !Number.isNaN(v));
  if (!vals.length) return;
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  const pad = (hi - lo) * 0.25 || 1;
  lo -= pad; hi += pad;
  g.strokeStyle = spec.use ? getComputedStyle(document.documentElement)
    .getPropertyValue('--accent').trim() : css('--muted-line');
  g.lineWidth = 1.5;
  g.beginPath();
  for (let x = 0; x <= w; x += 2) {
    const v = lo + ((hi - lo) * x) / w;
    const d = Objectives.desirability(v, spec);
    const y = h - 2 - d * (h - 5);
    if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  g.stroke();
}

function buildPropDialog() {
  const host = $('#propChips');
  host.innerHTML = '';
  Object.keys(Chem.PROPERTY_LABELS).forEach((key) => {
    const have = S.profile.some((p) => p.key === key);
    host.appendChild(el('span', {
      class: `chip${have ? ' on' : ''}`,
      title: Chem.PROPERTY_LABELS[key][1],
      onclick: () => {
        if (have) S.profile = S.profile.filter((p) => p.key !== key);
        else {
          S.profile = S.profile.concat(
            Objectives.buildProfile([key], null, Chem.PROPERTY_LABELS),
          );
        }
        buildPropDialog();
        renderCurves();
        buildAxes();
        save();
      },
    }, Chem.PROPERTY_LABELS[key][0]));
  });
}

/* ---------------------------------------------------------- settings */

function buildSettings() {
  const host = $('#settings');
  host.innerHTML = '';
  SETTINGS.filter((s) => !s.when || s.when.includes(S.strategy)).forEach((s) => {
    if (S.settings[s.id] === undefined) S.settings[s.id] = s.value;
    const row = el('div', { style: 'margin:7px 0' });
    const head = el('div', { class: 'crow' });
    const out = el('span', { style: 'color:var(--ink);font-family:var(--mono);font-size:11px' },
      String(S.settings[s.id]));
    head.append(el('span', { style: 'flex:1;color:var(--ink2);font-size:12px', title: s.help || '' },
      s.label), out);
    const range = el('input', {
      type: 'range', min: s.min, max: s.max, step: s.step, value: S.settings[s.id],
      style: 'width:100%;accent-color:var(--accent)',
      oninput: (e) => {
        S.settings[s.id] = Number(e.target.value);
        out.textContent = s.dp ? Number(e.target.value).toFixed(s.dp) : e.target.value;
        save();
      },
    });
    row.append(head, range);
    if (s.help) row.append(el('p', { class: 'hint' }, s.help));
    host.append(row);
  });
  const keep = el('label', { class: 'row' });
  host.append(keep);
}

/* ------------------------------------------------------------- query */

function queryLines() {
  return $('#query').value.split('\n').map((l) => l.trim().split(/\s+/)[0])
    .filter((l) => l && !l.startsWith('#'));
}

function isMolblock(text) {
  return /V[23]000/.test(text) || /\n\s*\d+\s+\d+\s+0\s+0/.test(text);
}

function renderQueryCard() {
  const card = $('#qcard');
  const text = $('#query').value.trim();
  if (!text || !S.rdkit) { card.hidden = true; return; }
  card.hidden = false;
  const block = isMolblock(text);
  const first = block ? text : queryLines()[0];
  let mol = null;
  try {
    mol = S.rdkit.get_mol(first);
  } catch (err) { mol = null; }
  if (!mol || !mol.is_valid()) {
    card.innerHTML = '<div class="qmeta">Could not read that structure.</div>';
    $('#queryKind').textContent = '';
    return;
  }
  const d = JSON.parse(mol.get_descriptors());
  const svg = mol.get_svg(148, 92);
  const n = block ? 1 : queryLines().length;
  $('#queryKind').textContent = `${n} structure${n > 1 ? 's' : ''}${block ? ', 3D' : ''}`;
  const feat = S.queryInfo && S.queryInfo.features
    ? Object.entries(S.queryInfo.features).map(([k, v]) => {
      const colours = { donor: '#6fa8ff', acceptor: '#e2695f', cation: '#9b8cf0', anion: '#f2a35c', ring: '#6fcf88' };
      return `<span class="feat"><i class="dot" style="background:${colours[k] || '#888'}"></i>${v} ${k}</span>`;
    }).join('') : '';
  card.innerHTML = `${svg}<div class="qmeta"><b>${block ? '3D molblock' : 'SMILES'}</b> ·
    MW ${Math.round(d.amw)} · cLogP ${d.CrippenClogP.toFixed(1)} ·
    ${d.NumHeavyAtoms} heavy atoms${S.queryInfo ? `<br>3D query ready${feat ? `<br>${feat}` : ''}` : ''}</div>`;
  mol.delete();
}

/** Build the 3D reference the shape overlay needs, and resolve once the
 *  worker confirms it. A run that scores Shape or Colour waits on this: if it
 *  did not, the job would reach the worker before the reference did and every
 *  overlay would come back empty, which looks exactly like a broken feature. */
function prepareQuery3D() {
  const text = $('#query').value.trim();
  if (!text) return Promise.reject(new Error('no starting structure'));
  if (S.refPending) return S.refPending;
  S.refPending = new Promise((resolve, reject) => {
    S.refResolve = (info) => { S.refPending = null; resolve(info); };
    S.refReject = (err) => { S.refPending = null; reject(err); };
    setTimeout(() => {
      if (S.refReject) { S.refReject(new Error('3D query timed out')); S.refReject = null; }
    }, 60000);
    if (isMolblock(text)) {
      S.queryMolblock = text;
      S.worker.postMessage({ cmd: 'reference', molblock: text });
    } else {
      S.worker.postMessage({
        cmd: 'conformer', id: 'query', smiles: queryLines()[0], nConfs: 1,
        seed: S.settings.seed || 42,
      });
    }
  });
  return S.refPending;
}

/** Shape and Colour only mean anything with a 3D query, so the two are kept
 *  together: ticking the box puts them in the profile, and scoring them turns
 *  the box on. */
function ensureShapeObjectives() {
  const add = ['shape', 'colour'].filter((k) => !S.profile.some((p) => p.key === k));
  if (add.length) {
    S.profile = S.profile.concat(Objectives.buildProfile(add, null, Chem.PROPERTY_LABELS));
    renderCurves();
    buildAxes();
    save();
  }
}

/* ------------------------------------------------------- fragment pool */

function renderPool() {
  const chips = $('#poolChips');
  if (!chips) return;
  chips.innerHTML = '';
  const caps = S.pools.caps ? S.pools.caps.length : Build.BUILTIN_CAPS.length;
  const links = S.pools.linkers ? S.pools.linkers.length : Build.BUILTIN_LINKERS.length;
  chips.append(
    el('span', { class: 'chip on' }, `${caps} caps`),
    el('span', { class: 'chip on' }, `${links} linkers`),
    el('span', { class: 'chip' }, S.pools.source),
  );
  $('#poolNote').textContent = S.pools.source === 'built-in'
    ? 'The built-in set spans the usual substituents. Harvesting from your own library'
      + ' is almost always better: it keeps the search inside chemistry you can make.'
    : 'Harvested by cutting your library at single acyclic bonds (MMPA).';
}

function onHarvest(pools) {
  S.pools.caps = pools.caps.map((c) => c.smiles).slice(0, 400);
  S.pools.linkers = pools.linkers.map((c) => c.smiles).slice(0, 200);
  S.pools.source = 'harvested';
  $('#capsText').value = S.pools.caps.join('\n');
  $('#linkersText').value = S.pools.linkers.join('\n');
  renderPool();
  toast(`Harvested ${S.pools.caps.length} caps and ${S.pools.linkers.length} linkers.`);
}

function poolFromText() {
  const caps = ($('#capsText').value || '').split('\n').map((s) => s.trim()).filter(Boolean);
  const links = ($('#linkersText').value || '').split('\n').map((s) => s.trim()).filter(Boolean);
  return {
    caps: caps.length ? caps : (S.pools.caps || Build.BUILTIN_CAPS),
    linkers: links.length ? links : (S.pools.linkers || Build.BUILTIN_LINKERS),
  };
}

/* --------------------------------------------------------------- run */

function gatherInput() {
  const seeds = queryLines();
  const pool = poolFromText();
  const input = { caps: pool.caps, linkers: pool.linkers, seeds };
  input.transforms = S.transforms.map((i) => Build.TRANSFORMS[i]).filter(Boolean);
  if (S.strategy === 'library') {
    input.library = ($('#libraryText') ? $('#libraryText').value : '')
      .split('\n').map((l) => l.trim().split(/\s+/)[0]).filter((l) => l && !l.startsWith('#'));
  }
  if (S.strategy === 'enumerate') {
    input.scaffold = ($('#scaffold') || {}).value || '';
    const points = [...new Set((input.scaffold.match(/\[\*:(\d)\]/g) || []))];
    input.rgroups = points.map((p, i) => {
      const t = $(`#rgroup${i}`);
      return t ? t.value.split('\n').map((s) => s.trim()).filter(Boolean) : [];
    });
  }
  if (S.strategy === 'reaction') {
    input.reaction = ($('#reaction') || {}).value || '';
    const n = Math.max(1, countReactants(input.reaction));
    input.reagents = [];
    for (let i = 0; i < n; i += 1) {
      const t = $(`#reagent${i}`);
      input.reagents.push(t ? t.value.split('\n').map((s) => s.trim()).filter(Boolean) : []);
    }
  }
  return input;
}

function validate(input) {
  const needs = Generate.STRATEGIES[S.strategy].needs;
  if (needs.includes('seeds') && !input.seeds.length) return 'Give at least one starting structure.';
  if (needs.includes('library') && !input.library.length) return 'Paste the library to screen.';
  if (needs.includes('scaffold') && !/\[\*:\d\]/.test(input.scaffold || '')) {
    return 'The scaffold needs at least one [*:1] attachment point.';
  }
  if (needs.includes('reaction') && !(input.reaction || '').includes('>>')) {
    return 'Write the reaction as SMARTS, with >> between reactants and products.';
  }
  if (S.strategy === 'reaction' && input.reagents.some((r) => !r.length)) {
    return 'Every reactant in the scheme needs its own reagent list.';
  }
  if (S.strategy === 'link' && input.seeds.length < 2) {
    return 'Fragment linking needs at least two starting structures.';
  }
  if (S.strategy === 'transform' && !input.transforms.length) return 'Choose at least one transform.';
  if (!S.profile.some((p) => p.use) && S.model.mode !== 'expression') {
    return 'Nothing is being scored — give at least one property a weight.';
  }
  return null;
}

async function run() {
  const input = gatherInput();
  const problem = validate(input);
  if (problem) { toast(problem, true); return; }
  const wants3d = S.profile.some((p) => p.use && (p.key === 'shape' || p.key === 'colour'));
  if (wants3d) {
    if (!$('#use3d').checked) $('#use3d').checked = true;
    if (!S.queryInfo) {
      $('#runline').textContent = 'building the 3D query…';
      $('#btnRun').disabled = true;
      try {
        await prepareQuery3D();
      } catch (err) {
        $('#btnRun').disabled = false;
        $('#runline').textContent = 'idle';
        toast('Could not build a 3D conformer for the query, so Shape and Colour'
          + ' cannot be scored. Paste a 3D molblock, or drop those two objectives.', true);
        return;
      }
      $('#btnRun').disabled = false;
    }
  }
  S.running = true;
  $('#btnRun').hidden = true;
  $('#btnStop').hidden = false;
  $('#runline').textContent = 'starting…';
  const model = Object.assign({}, S.model);
  if (model.mode === 'expression') model.expressionSource = $('#expression').value;
  S.worker.postMessage({
    cmd: 'run',
    strategy: S.strategy,
    input,
    profile: S.profile,
    model,
    params: {
      population: S.settings.population,
      generations: S.settings.generations,
      elite: S.settings.elite,
      tournament: S.settings.tournament,
      rounds: S.settings.rounds,
      beam: S.settings.beam,
      perParent: S.settings.perParent,
      depth: S.settings.depth,
      maxCandidates: S.settings.maxCandidates,
      aromaticOnly: S.settings.aromaticOnly,
      batch: 200,
    },
    settings: {
      seed: S.settings.seed,
      nConfs: S.settings.nConfs,
      shapeTop: S.settings.shapeTop,
      keep: 3000,
      noveltyFrom: $('#useNovelty').checked ? input.seeds : [],
    },
  });
}

function onProgress(m) {
  const pct = m.totalSteps ? Math.round(((m.done + 1) / m.totalSteps) * 100) : 0;
  $('#bar').style.width = `${pct}%`;
  $('#runline').textContent = `${m.stage} · ${m.scored} scored · `
    + `${m.bestScore === null ? '' : `best ${m.bestScore.toFixed(3)} · `}${m.seconds.toFixed(1)} s`;
  $('#pillCount').innerHTML = `<b>${m.scored}</b> candidates`;
  $('#pillTime').textContent = `${m.seconds.toFixed(1)} s`;
}

function onDone(m) {
  stopUi();
  S.results = m.results;
  $('#runline').textContent = `${m.stopped ? 'stopped' : 'done'} · ${m.scored} scored · `
    + `${m.results.length} kept · ${m.seconds.toFixed(1)} s`;
  $('#bar').style.width = '100%';
  renderAll();
}

function stopUi() {
  S.running = false;
  $('#btnRun').hidden = false;
  $('#btnStop').hidden = true;
}

function rescore() {
  if (!S.results.length) return;
  const model = Object.assign({}, S.model);
  if (model.mode === 'expression') model.expressionSource = $('#expression').value;
  /* the worker scores properties; the 3D data belongs to the page and would be
     lost on the round trip, so it is held here and put back */
  S.carry = new Map(S.results.map((c) => [c.smiles, {
    molblock: c.molblock, dockPose: c.dockPose, points: c.points,
  }]));
  S.worker.postMessage({
    cmd: 'score',
    candidates: S.results.map((c) => ({ smiles: c.smiles, props: c.props, molblock: c.molblock })),
    profile: S.profile,
    model,
  });
}

/* -------------------------------------------------------------- table */

function usedKeys() {
  const keys = S.profile.filter((p) => p.use).map((p) => p.key);
  const extra = S.profile.filter((p) => !p.use).map((p) => p.key);
  return keys.concat(extra);
}

function syncWindowLabels() {
  S.results.forEach((c) => {
    Viewers.relabel(`overlay:${c.smiles}`, `#${c.rank}`, `shape ${fmt(c.props.shape, 3)}`);
    Viewers.relabel(`pose:${c.smiles}`, `#${c.rank}`, `dock ${fmt(c.props.dock, 2)}`);
  });
}

function renderAll() {
  $('#pillCount').innerHTML = `<b>${S.results.length}</b> candidates`;
  if (S.receptor) $('#btnDockTop').disabled = !S.results.length;
  syncWindowLabels();
  renderTable();
  drawPlot();
  drawParallel();
  renderSeries();
}

function sortedResults() {
  const { key, dir } = S.sort;
  const list = S.results.slice();
  list.sort((a, b) => {
    const get = (c) => {
      if (key === 'rank') return c.rank;
      if (key === 'score') return -c.score;
      if (key === 'front') return c.front;
      return -(c.props[key] === undefined ? -Infinity : c.props[key]);
    };
    return (get(a) - get(b)) * dir;
  });
  return list;
}

function renderTable() {
  const table = $('#table');
  const thead = $('#thead');
  const tbody = $('#tbody');
  if (!S.results.length) {
    table.hidden = true;
    $('#emptyNote').hidden = false;
    return;
  }
  table.hidden = false;
  $('#emptyNote').hidden = true;
  const keys = usedKeys();
  const head = el('tr');
  const th = (label, key, cls) => {
    const n = el('th', { class: `${cls || ''}${S.sort.key === key ? ' sorted' : ''}`, title: key }, label);
    n.addEventListener('click', () => {
      S.sort = { key, dir: S.sort.key === key ? -S.sort.dir : 1 };
      renderTable();
    });
    return n;
  };
  head.append(th('#', 'rank', 'l'), el('th', { class: 'l' }, 'Structure'), th('Score', 'score'));
  if (S.model.mode === 'pareto') head.append(th('Front', 'front'));
  keys.forEach((k) => {
    const spec = S.profile.find((p) => p.key === k);
    head.append(th(spec ? spec.short : k, k));
  });
  head.append(el('th', { class: 'l' }, '3D'), el('th', { class: 'l' }, 'Notes'));
  thead.innerHTML = '';
  thead.append(head);

  tbody.innerHTML = '';
  const rows = sortedResults().slice(0, 300);
  rows.forEach((c) => {
    const tr = el('tr', { class: `${c.ok ? '' : 'bad'}${S.selected === c.smiles ? ' sel' : ''}` });
    tr.addEventListener('click', () => select(c.smiles));
    tr.addEventListener('dblclick', () => showHit(c));
    tr.append(el('td', { class: 'l' }, String(c.rank)));
    const struct = el('td', { class: 'struct l' });
    struct.innerHTML = depict(c.smiles, 124, 70);
    tr.append(struct);
    tr.append(el('td', {}, `${fmt(c.score, 3)}${c.sd ? ` <span style="color:var(--dim)">±${fmt(c.sd, 2)}</span>` : ''}`));
    if (S.model.mode === 'pareto') {
      tr.append(el('td', {}, `<span class="frontbadge">${c.front + 1}</span>`));
    }
    keys.forEach((k) => {
      const spec = S.profile.find((p) => p.key === k) || { decimals: 2 };
      const v = c.props[k];
      const d = spec.use ? Objectives.desirability(v, spec) : null;
      const colour = d === null ? '' : `color:${d > 0.75 ? 'var(--good)' : d > 0.35 ? 'var(--warm)' : 'var(--bad)'}`;
      tr.append(el('td', { style: colour, title: d === null ? '' : `desirability ${d.toFixed(2)}` },
        fmt(v, spec.decimals)));
    });
    const acts = el('td', { class: 'acts l' });
    const b3d = el('button', {
      class: `rowbtn${Viewers.has('overlay', `overlay:${c.smiles}`) ? ' on' : ''}`,
      title: 'Show this structure in a shape-overlay window',
      onclick: (e) => { e.stopPropagation(); showInWindow('overlay', c); renderTable(); },
    }, '3D');
    const bpose = el('button', {
      class: `rowbtn${Viewers.has('poses', `pose:${c.smiles}`) ? ' on' : ''}`,
      title: c.dockPose ? 'Show the docked pose in a pose window'
        : (S.receptor ? 'Dock this one and show the pose' : 'Prepare a receptor first'),
      onclick: (e) => { e.stopPropagation(); showInWindow('poses', c); renderTable(); },
    }, c.dockPose ? 'pose' : 'dock');
    if (!S.receptor && !c.dockPose) bpose.disabled = true;
    acts.append(b3d, bpose);
    tr.append(acts);
    const notes = [];
    if (!c.ok) notes.push(`<span class="vio">fails ${c.violations.join(', ')}</span>`);
    if (c.pending && c.pending.length) {
      notes.push(`<span style="color:var(--dim)">${c.pending.join(' and ')} not computed`
        + ' — scored on the rest</span>');
    }
    tr.append(el('td', { class: 'l' }, notes.join(' ')));
    tbody.append(tr);
  });
  if (S.results.length > rows.length) {
    const tr = el('tr');
    tr.append(el('td', { class: 'l', colspan: String(keys.length + 6) },
      `<span style="color:var(--dim)">showing the top ${rows.length} of ${S.results.length};`
      + ' export for the rest</span>'));
    tbody.append(tr);
  }
}

const depictCache = new Map();
function depict(smiles, w, h, highlightSmarts) {
  const key = `${smiles}|${w}|${h}|${highlightSmarts || ''}`;
  if (depictCache.has(key)) return depictCache.get(key);
  if (!S.rdkit) return '';
  let svg = '';
  let mol = null;
  try {
    mol = S.rdkit.get_mol(smiles);
    if (mol && mol.is_valid()) {
      if (highlightSmarts) {
        let q = null;
        try {
          q = S.rdkit.get_qmol(highlightSmarts);
          const match = q ? JSON.parse(mol.get_substruct_match(q)) : null;
          svg = match && match.atoms
            ? mol.get_svg_with_highlights(JSON.stringify({
              width: w, height: h, atoms: match.atoms, bonds: match.bonds || [],
              highlightColour: [0.88, 0.64, 0.24],
            }))
            : mol.get_svg(w, h);
        } catch (err) {
          svg = mol.get_svg(w, h);
        } finally { if (q) q.delete(); }
      } else svg = mol.get_svg(w, h);
    }
  } catch (err) {
    svg = '';
  } finally {
    if (mol) mol.delete();
  }
  if (depictCache.size > 4000) depictCache.clear();
  depictCache.set(key, svg);
  return svg;
}

function select(smiles) {
  S.selected = smiles;
  renderTable();
  drawPlot();
  drawParallel();
}

function showHit(c) {
  const dlg = $('#dlgHit');
  const keys = usedKeys();
  dlg.innerHTML = `<h3>Candidate ${c.rank}</h3>
    <div style="display:flex;gap:14px;align-items:flex-start">
      <div style="background:#fff;border-radius:8px">${depict(c.smiles, 260, 180)}</div>
      <div class="kv">
        <span>Score</span><b>${fmt(c.score, 4)}</b>
        ${S.model.mode === 'pareto' ? `<span>Front</span><b>${c.front + 1}</b>` : ''}
        ${keys.map((k) => {
    const spec = S.profile.find((p) => p.key === k) || { decimals: 2, label: k };
    return `<span>${spec.label || k}</span><b>${fmt(c.props[k], spec.decimals)}${
      spec.use ? ` <span style="color:var(--dim)">(d ${Objectives.desirability(c.props[k], spec).toFixed(2)})</span>` : ''}</b>`;
  }).join('')}
      </div>
    </div>
    <p class="hint" style="font-family:var(--mono);word-break:break-all">${c.smiles}</p>
    <div class="btnrow">
      <button class="btn" id="hitCopy">Copy SMILES</button>
      <button class="btn" id="hitClose">Close</button>
    </div>`;
  dlg.showModal();
  $('#hitClose').onclick = () => dlg.close();
  $('#hitCopy').onclick = () => {
    navigator.clipboard.writeText(c.smiles).then(() => toast('SMILES copied.'), () => {});
  };
}

/* --------------------------------------------------------------- plots */

function plottableKeys() {
  const keys = S.profile.map((p) => p.key);
  return keys;
}

function buildAxes() {
  const fill = (sel, preferred, extra) => {
    const node = $(sel);
    const was = node.value;
    node.innerHTML = '';
    (extra || []).forEach(([v, l]) => node.append(el('option', { value: v }, l)));
    plottableKeys().forEach((k) => {
      const spec = S.profile.find((p) => p.key === k);
      node.append(el('option', { value: k }, spec ? spec.label : k));
    });
    node.value = was || preferred;
    if (!node.value) node.value = preferred;
    node.onchange = () => { drawPlot(); save(); };
  };
  fill('#axisX', 'mw');
  fill('#axisY', 'clogp');
  fill('#axisColour', 'score', [['score', 'colour: score'], ['front', 'colour: front']]);
}

function drawPlot() {
  const cv = $('#plot');
  const wrap = cv.parentElement;
  const dpr = window.devicePixelRatio || 1;
  const w = wrap.clientWidth;
  const h = wrap.clientHeight;
  if (!w || !h) return;
  cv.width = w * dpr; cv.height = h * dpr;
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  if (!S.results.length) {
    g.fillStyle = css('--dim');
    g.font = '13px system-ui';
    g.textAlign = 'center';
    g.fillText('The trade-off plot fills in once a run finishes.', w / 2, h / 2);
    return;
  }
  const xk = $('#axisX').value;
  const yk = $('#axisY').value;
  const ck = $('#axisColour').value;
  const pad = { l: 56, r: 18, t: 18, b: 40 };
  const pts = S.results.filter((c) => Number.isFinite(c.props[xk]) && Number.isFinite(c.props[yk]));
  if (!pts.length) return;
  const xs = pts.map((c) => c.props[xk]);
  const ys = pts.map((c) => c.props[yk]);
  const xlo = Math.min(...xs); const xhi = Math.max(...xs);
  const ylo = Math.min(...ys); const yhi = Math.max(...ys);
  const sx = (v) => pad.l + ((v - xlo) / (xhi - xlo || 1)) * (w - pad.l - pad.r);
  const sy = (v) => h - pad.b - ((v - ylo) / (yhi - ylo || 1)) * (h - pad.t - pad.b);

  /* axes */
  g.strokeStyle = css('--line');
  g.fillStyle = css('--dim');
  g.font = '11px system-ui';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(pad.l, pad.t); g.lineTo(pad.l, h - pad.b); g.lineTo(w - pad.r, h - pad.b);
  g.stroke();
  const ticks = (lo, hi, fn) => {
    for (let i = 0; i <= 4; i += 1) fn(lo + ((hi - lo) * i) / 4);
  };
  g.textAlign = 'center';
  ticks(xlo, xhi, (v) => { g.fillText(v.toFixed(Math.abs(v) < 10 ? 1 : 0), sx(v), h - pad.b + 15); });
  g.textAlign = 'right';
  ticks(ylo, yhi, (v) => { g.fillText(v.toFixed(Math.abs(v) < 10 ? 1 : 0), pad.l - 7, sy(v) + 3); });
  const specOf = (k) => S.profile.find((p) => p.key === k) || { label: k };
  g.fillStyle = css('--ink2');
  g.textAlign = 'center';
  g.fillText(specOf(xk).label, (pad.l + w - pad.r) / 2, h - 6);
  g.save();
  g.translate(13, (pad.t + h - pad.b) / 2);
  g.rotate(-Math.PI / 2);
  g.fillText(specOf(yk).label, 0, 0);
  g.restore();

  /* the ideal window of each axis, so the plot shows the profile too */
  const band = (spec, axis) => {
    if (!spec.use) return;
    const a = spec.lo_ideal; const b2 = spec.hi_ideal;
    if (a === null && b2 === null) return;
    g.fillStyle = css('--band');
    if (axis === 'x') {
      const x1 = sx(Math.max(a === null ? xlo : a, xlo));
      const x2 = sx(Math.min(b2 === null ? xhi : b2, xhi));
      g.fillRect(x1, pad.t, x2 - x1, h - pad.t - pad.b);
    } else {
      const y1 = sy(Math.min(b2 === null ? yhi : b2, yhi));
      const y2 = sy(Math.max(a === null ? ylo : a, ylo));
      g.fillRect(pad.l, y1, w - pad.l - pad.r, y2 - y1);
    }
  };
  band(specOf(xk), 'x');
  band(specOf(yk), 'y');

  /* points */
  const colourOf = (c) => {
    if (ck === 'front') {
      const f = c.front || 0;
      return ['#e0a33c', '#9b8cf0', '#45c8bf', '#6fcf88', '#7d8b9e'][Math.min(f, 4)];
    }
    if (ck === 'score') {
      const t = Math.max(0, Math.min(1, c.score));
      return `hsl(${Math.round(20 + t * 130)} 70% ${Math.round(40 + t * 14)}%)`;
    }
    const v = c.props[ck];
    const spec = specOf(ck);
    const d = spec.use ? Objectives.desirability(v, spec) : null;
    if (d === null) return css('--neutral');
    return `hsl(${Math.round(20 + d * 130)} 70% 52%)`;
  };
  /* two fronts: the one in the plane you are looking at, which is what a
     trade-off plot means, and the one over every scored objective, which is
     the set the search is actually chasing */
  const specX = specOf(xk);
  const specY = specOf(yk);
  const planeVec = (c) => [xk, yk].map((k) => {
    const spec = specOf(k);
    const raw = c.props[k];
    if (spec.dir === 'hi') return raw;
    if (spec.dir === 'lo') return -raw;
    return Objectives.desirability(raw, spec);
  });
  const okPts = pts.filter((c) => c.ok);
  const planeFronts = Objectives.paretoFronts(okPts.map(planeVec));
  const front2d = new Set(okPts.filter((c, i) => planeFronts.rank[i] === 0).map((c) => c.smiles));
  const front = new Set(Objectives.frontOf(
    S.results.map((c) => ({ props: c.props, ok: c.ok, smiles: c.smiles })), S.profile,
  ).map((c) => c.smiles));
  /* the front in this plane, as a staircase - the shape a trade-off has */
  const fpts = okPts.filter((c) => front2d.has(c.smiles))
    .sort((a, b) => a.props[xk] - b.props[xk]);
  if (fpts.length > 1) {
    g.strokeStyle = '#e0a33c99';
    g.lineWidth = 1.3;
    g.beginPath();
    fpts.forEach((c, i) => {
      const x = sx(c.props[xk]); const y = sy(c.props[yk]);
      if (i === 0) g.moveTo(x, y);
      else {
        g.lineTo(x, sy(fpts[i - 1].props[yk]));
        g.lineTo(x, y);
      }
    });
    g.stroke();
  }
  pts.forEach((c) => {
    const x = sx(c.props[xk]);
    const y = sy(c.props[yk]);
    const onPlane = front2d.has(c.smiles);
    const onAll = front.has(c.smiles);
    g.beginPath();
    g.arc(x, y, onPlane ? 4.6 : 2.8, 0, Math.PI * 2);
    g.fillStyle = c.ok ? colourOf(c) : css('--muted-dot');
    g.fill();
    if (onAll) {
      g.beginPath();
      g.arc(x, y, onPlane ? 6.6 : 5, 0, Math.PI * 2);
      g.strokeStyle = css('--ring');
      g.lineWidth = 1;
      g.stroke();
    }
  });
  if (S.selected) {
    const c = pts.find((p) => p.smiles === S.selected);
    if (c) {
      g.beginPath();
      g.arc(sx(c.props[xk]), sy(c.props[yk]), 8, 0, Math.PI * 2);
      g.strokeStyle = css('--accent');
      g.lineWidth = 2;
      g.stroke();
    }
  }
  $('#plotLegend').innerHTML = `<b style="color:var(--accent)">●</b> front in this plane`
    + ` (${front2d.size})<br><span style="color:var(--ink2)">○ front over all`
    + ` ${S.profile.filter((p) => p.use).length} objectives (${front.size})</span><br>`
    + '<span style="color:var(--dim)">● fails a filter · shaded: the ideal window</span>';
  cv.onclick = (e) => {
    const r = cv.getBoundingClientRect();
    const mx = e.clientX - r.left; const my = e.clientY - r.top;
    let best = null; let bd = 1e9;
    pts.forEach((c) => {
      const d = (sx(c.props[xk]) - mx) ** 2 + (sy(c.props[yk]) - my) ** 2;
      if (d < bd) { bd = d; best = c; }
    });
    if (best && bd < 400) select(best.smiles);
  };
}

function drawParallel() {
  const cv = $('#parallel');
  const wrap = cv.parentElement;
  const dpr = window.devicePixelRatio || 1;
  const w = wrap.clientWidth; const h = wrap.clientHeight;
  if (!w || !h) return;
  cv.width = w * dpr; cv.height = h * dpr;
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const specs = S.profile.filter((p) => p.use);
  if (!S.results.length || !specs.length) {
    g.fillStyle = css('--dim');
    g.font = '13px system-ui';
    g.textAlign = 'center';
    g.fillText('Each line is one candidate, one axis per scored objective.', w / 2, h / 2);
    return;
  }
  const pad = { l: 40, r: 30, t: 26, b: 42 };
  const n = specs.length;
  const ax = (i) => pad.l + (i * (w - pad.l - pad.r)) / Math.max(1, n - 1);
  const y = (d) => h - pad.b - d * (h - pad.t - pad.b);
  g.strokeStyle = css('--line');
  specs.forEach((s, i) => {
    g.beginPath();
    g.moveTo(ax(i), pad.t);
    g.lineTo(ax(i), h - pad.b);
    g.stroke();
  });
  const rows = sortedResults().slice(0, 120);
  rows.forEach((c) => {
    g.beginPath();
    specs.forEach((s, i) => {
      const d = Objectives.desirability(c.props[s.key], s);
      const px = ax(i); const py = y(d);
      if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
    });
    const t = Math.max(0, Math.min(1, c.score));
    g.strokeStyle = c.smiles === S.selected ? css('--accent')
      : `hsla(${Math.round(20 + t * 130)} 70% 55% / ${c.ok ? 0.33 : 0.12})`;
    g.lineWidth = c.smiles === S.selected ? 2.4 : 1;
    g.stroke();
  });
  g.fillStyle = css('--ink2');
  g.font = '11px system-ui';
  g.textAlign = 'center';
  specs.forEach((s, i) => {
    g.fillText(s.short, ax(i), h - pad.b + 16);
    const c = S.results.find((x) => x.smiles === S.selected);
    if (c) {
      g.fillStyle = css('--accent');
      g.fillText(fmt(c.props[s.key], s.decimals), ax(i), h - pad.b + 30);
      g.fillStyle = css('--ink2');
    }
  });
  g.textAlign = 'left';
  g.fillStyle = css('--dim');
  g.fillText('desirability 1', 6, pad.t + 4);
  g.fillText('0', 6, h - pad.b);
}

/* ----------------------------------------------------------- 3D windows */

/* Two kinds of window, because the two kinds of structure are not in the same
   frame: an overlay window holds structures posed against the 3D query, a pose
   window holds docked poses in the receptor's frame. js/viewers.js draws them;
   this is the part that decides what goes in. */

function overlayReference() {
  if (!S.queryMolblock) return null;
  return {
    key: 'reference',
    role: 'reference',
    label: 'Query (3D reference)',
    sub: 'shape query',
    data: S.queryMolblock,
    format: 'sdf',
    points: S.queryPoints || null,
  };
}

function poseReferences() {
  const out = [];
  if (!S.receptor) return out;
  out.push({
    key: 'receptor',
    role: 'receptor',
    label: `${S.receptor.name} receptor`,
    sub: 'cartoon',
    data: S.receptor.pdb,
    format: 'pdb',
  });
  if (S.receptor.ligandPdb) {
    out.push({
      key: 'xtal',
      role: 'reference',
      label: `${S.receptor.site ? S.receptor.site.resName : 'co-crystal'} ligand`,
      sub: 'from the crystal',
      data: S.receptor.ligandPdb,
      format: 'pdb',
    });
  }
  return out;
}

/** Open a window of the given kind, pre-loaded with whatever reference it
 *  should always carry. */
function openWindow(kind) {
  const win = Viewers.open(kind);
  seedReferences(win);
  /* a panel that opens empty teaches nothing, so it starts with the best hit
     that is ready to show */
  const top = sortedResults();
  if (kind === 'overlay' && S.queryMolblock) {
    const c = top.find((x) => x.molblock);
    if (c) showInWindow('overlay', c);
  } else if (kind === 'poses') {
    const c = top.find((x) => x.dockPose);
    if (c) showInWindow('poses', c);
  }
  Viewers.legend(win);
  return win;
}

function seedReferences(win) {
  if (win.kind === 'overlay') {
    const ref = overlayReference();
    if (ref) Viewers.add(win, ref);
  } else {
    poseReferences().forEach((item) => Viewers.add(win, item));
  }
}

/** Put one hit into a window of the given kind, opening one if none is open.
 *  For an overlay this needs the posed molblock, which is computed on demand
 *  when the candidate never reached the 3D tier. */
function showInWindow(kind, c) {
  const win = Viewers.target(kind, false) || openWindow(kind);
  if (kind === 'poses') {
    if (!c.dockPose) {
      dockOne(c, win);
      return;
    }
    Viewers.add(win, {
      key: `pose:${c.smiles}`,
      role: 'hit',
      label: `#${c.rank}`,
      sub: `dock ${fmt(c.props.dock, 2)}`,
      data: c.dockPose,
      format: 'pdbqt',
    });
    return;
  }
  if (!S.queryMolblock) {
    toast('Tick “use the first structure as a 3D shape query” first — an overlay'
      + ' needs something to overlay onto.', true);
    return;
  }
  if (c.molblock) {
    Viewers.add(win, {
      key: `overlay:${c.smiles}`,
      role: 'hit',
      label: `#${c.rank}`,
      sub: `shape ${fmt(c.props.shape, 3)}`,
      data: c.molblock,
      format: 'sdf',
      points: c.points || null,
    });
    return;
  }
  /* never been through the 3D tier: do it now, for this one molecule */
  toast(`Building the overlay for #${c.rank}…`);
  S.pendingOverlay = S.pendingOverlay || {};
  S.pendingOverlay[c.smiles] = win.id;
  S.worker.postMessage({
    cmd: 'overlay',
    id: c.smiles,
    smiles: c.smiles,
    settings: { nConfs: Math.max(3, S.settings.nConfs || 3), seed: S.settings.seed || 42 },
  });
}

function onOverlayResult(m) {
  const c = S.results.find((x) => x.smiles === m.smiles);
  const winId = (S.pendingOverlay || {})[m.smiles];
  delete (S.pendingOverlay || {})[m.smiles];
  if (!c) return;
  if (!m.result) {
    toast('No conformer could be built for that structure.', true);
    return;
  }
  c.molblock = m.result.molblock;
  c.points = m.result.points;
  c.props.shape = m.result.shape;
  c.props.colour = m.result.colour;
  const win = Viewers.list().find((w) => w.id === winId)
    || Viewers.target('overlay', false) || openWindow('overlay');
  Viewers.add(win, {
    key: `overlay:${c.smiles}`,
    role: 'hit',
    label: `#${c.rank}`,
    sub: `shape ${fmt(c.props.shape, 3)}`,
    data: c.molblock,
    format: 'sdf',
    points: c.points || null,
  });
  rescore();
}

/** The "add" button on a panel: the few things worth putting in it, given
 *  what the session actually has. */
function panelMenu(panel, anchor) {
  const existing = $('.menu');
  if (existing) existing.remove();
  const menu = el('div', { class: 'menu' });
  const items = [];
  const top = sortedResults();
  if (panel.kind === 'overlay') {
    items.push(['Add the 3D query', () => {
      if (S.queryMolblock) Viewers.add(panel, overlayReference());
      else {
        $('#use3d').checked = true;
        $('#use3d').dispatchEvent(new Event('change'));
      }
    }]);
    items.push(['Add the selected hit', () => {
      const c = S.results.find((x) => x.smiles === S.selected) || top[0];
      if (c) showInWindow('overlay', c);
    }]);
    items.push(['Add the best five', () => {
      top.slice(0, 5).forEach((c) => showInWindow('overlay', c));
    }]);
    items.push(['Add every hit already overlaid', () => {
      top.filter((c) => c.molblock).forEach((c) => showInWindow('overlay', c));
    }]);
  } else {
    items.push(['Add the receptor and crystal ligand', () => {
      poseReferences().forEach((i) => Viewers.add(panel, i));
      if (!S.receptor) toast('Prepare a receptor in step 5 first.', true);
    }]);
    items.push(['Add every pose docked so far', () => {
      top.filter((c) => c.dockPose).forEach((c) => showInWindow('poses', c));
    }]);
    items.push(['Dock the selected hit', () => {
      const c = S.results.find((x) => x.smiles === S.selected) || top[0];
      if (c) showInWindow('poses', c);
    }]);
  }
  items.push(['Clear this panel', () => {
    panel.items.slice().forEach((i) => Viewers.removeItem(panel, i.key));
  }]);
  items.forEach(([label, fn]) => {
    menu.append(el('button', {
      class: 'menuitem',
      onclick: () => { menu.remove(); fn(); renderTable(); },
    }, label));
  });
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.min(window.innerWidth - 230, r.left)}px`;
  menu.style.top = `${r.bottom + 4}px`;
  setTimeout(() => {
    const away = (e) => {
      if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('pointerdown', away); }
    };
    document.addEventListener('pointerdown', away);
  }, 0);
}

/* ------------------------------------------------------------- series */

function renderSeries() {
  const host = $('#rgroups');
  if (!S.results.length || !S.rdkit) {
    host.innerHTML = '<div class="empty">Once there are hits, this shows them against their'
      + ' common scaffold.</div>';
    return;
  }
  const top = sortedResults().slice(0, 24);
  let mcs = '';
  try {
    const ml = new S.rdkit.MolList();
    top.slice(0, 12).forEach((c) => {
      const m = S.rdkit.get_mol(c.smiles);
      if (m && m.is_valid()) ml.append(m);
    });
    mcs = S.rdkit.get_mcs_as_smarts(ml, JSON.stringify({ Timeout: 4, MatchValences: false }));
    ml.delete();
  } catch (err) { mcs = ''; }
  const header = mcs
    ? `<div class="hint" style="padding:6px 8px">Common substructure of the top hits,
       highlighted below: <code>${mcs.replace(/</g, '&lt;')}</code></div>`
    : '<div class="hint" style="padding:6px 8px">No single scaffold spans these hits.</div>';
  host.innerHTML = header + top.map((c) => `<div class="rgcard">
      ${depict(c.smiles, 194, 110, mcs || null)}
      <div class="t">#${c.rank} · score ${fmt(c.score, 3)}</div>
      <div class="s">${c.smiles.length > 34 ? `${c.smiles.slice(0, 34)}…` : c.smiles}</div>
    </div>`).join('');
  $$('#rgroups .rgcard').forEach((card, i) => {
    card.addEventListener('click', () => select(top[i].smiles));
  });
}

/* ------------------------------------------------------------ docking */

async function prepareReceptor(text, name) {
  try {
    $('#receptorInfo').textContent = 'reading the structure…';
    const [pdb, prep] = await Promise.all([import('./pdb.js'), import('./prep.js')]);
    const atoms = pdb.parsePDB(text);
    if (!atoms.length) throw new Error('no ATOM records in that file');
    /* Dock Lens's own preparation: the best co-crystallised ligand marks the
       site, waters and crystallisation additives go, and only the residues
       around the box are protonated - the whole crystal form would take
       minutes and Vina never looks outside the box anyway. */
    const info = pdb.prepareReceptor(atoms);
    const box = info.site ? info.site.box : pdb.boxForAtoms(info.receptorAtoms);
    const residues = pdb.groupResidues(info.dockingAtoms);
    const centre = { x: box.center_x, y: box.center_y, z: box.center_z };
    const prepared = await prep.prepareReceptorPDBQT(residues, {
      centre,
      onProgress: (done, total) => {
        $('#receptorInfo').textContent = `preparing the receptor… ${done}/${total}`;
      },
    });
    /* prepareReceptorPDBQT reports on what it did as well as returning the
       file, and only the file goes to the docking engine */
    if (!prepared || typeof prepared.pdbqt !== 'string' || !prepared.pdbqt.trim()) {
      throw new Error('Open Babel produced no receptor file');
    }
    S.receptor = {
      name,
      pdb: text,
      pdbqt: prepared.pdbqt,
      box,
      site: info.site,
      ligandPdb: info.site ? pdb.writePDB(info.site.atoms) : null,
    };
    $('#receptorInfo').innerHTML = `<b>${name}</b> ready · `
      + `${info.nResidues} residues, ${prepared.nAtoms} atoms prepared · site: `
      + (info.site
        ? `the ${info.site.resName} ligand (${info.site.nHeavy} heavy atoms)`
        : 'no co-crystallised ligand found, so the box covers the whole structure')
      + ` · box ${box.size_x} × ${box.size_y} × ${box.size_z} Å`
      + (prepared.failed ? ' · some residues would not convert and were left out' : '');
    $('#btnDockTop').disabled = !S.results.length;
    Viewers.list().filter((w) => w.kind === 'poses').forEach(seedReferences);
  } catch (err) {
    S.receptor = null;
    $('#receptorInfo').textContent = `Could not prepare that receptor: ${err.message || err}`;
  }
}

let dockCancel = null;

/** Dock a single candidate - the row button's path into a pose window. */
async function dockOne(c, win) {
  if (!S.receptor) { toast('Prepare a receptor first.', true); return; }
  if (S.docking) { toast('Docking already running.', true); return; }
  await runDocking([c]);
  if (c.dockPose) {
    Viewers.add(win || Viewers.target('poses'), {
      key: `pose:${c.smiles}`,
      role: 'hit',
      label: `#${c.rank}`,
      sub: `dock ${fmt(c.props.dock, 2)}`,
      data: c.dockPose,
      format: 'pdbqt',
    });
    renderTable();
  }
}

async function dockTopHits() {
  if (!S.receptor) { toast('Prepare a receptor first.', true); return; }
  const n = Math.min(12, S.results.length);
  await runDocking(sortedResults().slice(0, n));
}

/** Dock a list of candidates, writing dock, LE and the pose onto each. */
async function runDocking(targets) {
  S.docking = true;
  $('#btnDockTop').hidden = true;
  $('#btnDockStop').hidden = false;
  $('#dockLine').hidden = false;
  const prep = await import('./prep.js');
  const dockMod = await import('./dock.js');
  for (let i = 0; i < targets.length && S.docking; i += 1) {
    const c = targets[i];
    $('#dockLine').textContent = `docking ${i + 1} of ${targets.length}…`;
    try {
      /* eslint-disable no-await-in-loop */
      const ligand = await prep.prepareLigand(c.molblock || c.smiles, c.molblock ? 'sdf' : 'smi');
      const ligandPDBQT = typeof ligand === 'string' ? ligand : ligand.pdbqt;
      if (typeof ligandPDBQT !== 'string') throw new Error('the ligand would not convert');
      const job = dockMod.dock({
        receptorPDBQT: S.receptor.pdbqt,
        ligandPDBQT,
        box: S.receptor.box,
        exhaustiveness: 8,
        numModes: 3,
        onProgress: (p) => { $('#dockLine').textContent = `docking ${i + 1} of ${targets.length} — ${p}%`; },
      });
      dockCancel = job.cancel;
      const res = await job.promise;
      /* the best mode's affinity is the first REMARK line of the output */
      const hit = (res && res.pdbqt ? res.pdbqt : '')
        .match(/REMARK VINA RESULT:\s*(-?\d+\.?\d*)/);
      const score = hit ? Number(hit[1]) : dockMod.parseScoreOnly((res && res.stdout) || '');
      if (score !== null && Number.isFinite(score)) {
        c.props.dock = score;
        if (c.props.heavy) c.props.le = -score / c.props.heavy;
      }
      if (res && res.pdbqt) c.dockPose = res.pdbqt;
    } catch (err) {
      if (err && err.cancelled) break;
      $('#dockLine').textContent = `docking failed: ${err.message || err}`;
    }
  }
  S.docking = false;
  dockCancel = null;
  $('#btnDockTop').hidden = false;
  $('#btnDockStop').hidden = true;
  $('#dockLine').textContent = 'docking finished; the hits have been rescored.';
  if (!S.profile.some((p) => p.key === 'dock')) {
    S.profile = S.profile.concat(Objectives.buildProfile(['dock', 'le'], null, Chem.PROPERTY_LABELS));
    renderCurves();
  }
  rescore();
}

/* ------------------------------------------------------------- export */

function exportCsv() {
  if (!S.results.length) return;
  const keys = usedKeys();
  const head = ['rank', 'smiles', 'score', 'front', 'passes_filters', ...keys];
  const lines = [head.join(',')];
  sortedResults().forEach((c) => {
    lines.push([c.rank, `"${c.smiles}"`, c.score, (c.front || 0) + 1, c.ok ? 'yes' : 'no',
      ...keys.map((k) => (c.props[k] === undefined ? '' : c.props[k]))].join(','));
  });
  download(lines.join('\n'), 'pareto-forge-hits.csv', 'text/csv');
}

function exportSdf() {
  if (!S.results.length || !S.rdkit) return;
  const keys = usedKeys();
  const blocks = [];
  sortedResults().slice(0, 1000).forEach((c) => {
    let mb = c.molblock;
    if (!mb) {
      let mol = null;
      try {
        mol = S.rdkit.get_mol(c.smiles);
        if (mol && mol.is_valid()) {
          mol.set_new_coords();
          mb = mol.get_molblock();
        }
      } catch (err) { mb = null; } finally { if (mol) mol.delete(); }
    }
    if (!mb) return;
    const props = [`>  <rank>\n${c.rank}`, `>  <score>\n${c.score}`,
      `>  <smiles>\n${c.smiles}`]
      .concat(keys.filter((k) => c.props[k] !== undefined).map((k) => `>  <${k}>\n${c.props[k]}`));
    blocks.push(`${mb}\n${props.join('\n\n')}\n\n$$$$`);
  });
  download(blocks.join('\n'), 'pareto-forge-hits.sdf', 'chemical/x-mdl-sdfile');
}

function download(text, name, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ------------------------------------------------------------- theme */

/* Four settings: follow the system, follow the clock, or pin it light or
   dark. "By time of day" is light between 07:00 and 19:00 by the machine's own
   clock, re-checked every few minutes so a long session turns over on its own. */
const DAY_START = 7;
const DAY_END = 19;
let themeTimer = null;
let systemWatch = null;

function resolveTheme(choice) {
  if (choice === 'light' || choice === 'dark') return choice;
  if (choice === 'clock') {
    const h = new Date().getHours();
    return h >= DAY_START && h < DAY_END ? 'light' : 'dark';
  }
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches
    ? 'light' : 'dark';
}

function applyTheme(choice, quiet) {
  S.theme = choice;
  const resolved = resolveTheme(choice);
  if (document.documentElement.dataset.theme !== resolved) {
    document.documentElement.dataset.theme = resolved;
  }
  $('#theme').value = choice;
  const brand = (S.config && S.config.branding) || {};
  const accent = resolved === 'light' ? (brand.accentLight || brand.accent) : brand.accent;
  if (accent) document.documentElement.style.setProperty('--accent', accent);
  else document.documentElement.style.removeProperty('--accent');
  try { localStorage.setItem('pareto-forge-theme', choice); } catch (err) { /* fine */ }

  if (themeTimer) { clearInterval(themeTimer); themeTimer = null; }
  if (choice === 'clock') themeTimer = setInterval(() => applyTheme('clock', true), 300000);
  if (window.matchMedia && !systemWatch) {
    systemWatch = window.matchMedia('(prefers-color-scheme: light)');
    const onSystem = () => { if (S.theme === 'system') applyTheme('system', true); };
    if (systemWatch.addEventListener) systemWatch.addEventListener('change', onSystem);
    else if (systemWatch.addListener) systemWatch.addListener(onSystem);
  }
  /* the canvases take their colours from the stylesheet, so they only need
     drawing again */
  depictCache.clear();
  if (!quiet || true) {
    renderCurves();
    drawPlot();
    drawParallel();
    renderSeries();
    renderTable();
    if (globalThis.Viewers) Viewers.themeChanged();
  }
}

/* -------------------------------------------------------------- misc */

let toastTimer = null;
function toast(text, bad) {
  const existing = $('.toast');
  if (existing) existing.remove();
  const node = el('div', { class: 'toast', style: bad ? 'border-color:#5a3330;color:#f0b3ad' : '' }, text);
  document.body.append(node);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.remove(), 5200);
}

function save() {
  try {
    localStorage.setItem('pareto-forge', JSON.stringify({
      strategy: S.strategy,
      model: S.model,
      profile: S.profile,
      settings: Object.assign({}, S.settings, {
        libraryText: ($('#libraryText') || {}).value,
        scaffold: ($('#scaffold') || {}).value,
        reaction: ($('#reaction') || {}).value,
      }),
      transforms: S.transforms,
      query: $('#query').value,
      expression: ($('#expression') || {}).value,
    }));
  } catch (err) { /* private browsing, never mind */ }
}

function restore() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('pareto-forge') || 'null'); } catch (err) { saved = null; }
  if (!saved) return;
  S.strategy = saved.strategy || S.strategy;
  S.model = saved.model || S.model;
  S.profile = (saved.profile || []).length ? saved.profile : [];
  S.settings = saved.settings || {};
  S.transforms = saved.transforms || S.transforms;
  if (saved.query) $('#query').value = saved.query;
  if (saved.expression) $('#expression').value = saved.expression;
}

const EXAMPLE = `CC(=O)Nc1ccc(O)cc1
CCOc1ccc(C(=O)NC)cc1
Clc1ccc(CN2CCOCC2)cc1`;

function about() {
  const dlg = $('#dlgAbout');
  dlg.innerHTML = `<h3>Pareto Forge</h3>
    <p style="font-size:12.5px;color:var(--ink2);line-height:1.6">
      Multi-objective molecular design, run entirely in your browser. Nothing you type
      is sent anywhere: RDKit, OpenChemLib, AutoDock Vina and Open Babel are all compiled
      to WebAssembly and served from this page.</p>
    <div class="kv">
      <span>Chemistry</span><b>RDKit MinimalLib (WASM)</b>
      <span>Conformers</span><b>OpenChemLib, MMFF94s+</b>
      <span>3D overlay</span><b>Gaussian shape and pharmacophore, as in shape-it</b>
      <span>Feature types</span><b>donor, acceptor, cation, anion, ring centroid</b>
      <span>Docking</span><b>AutoDock Vina 1.2.3 (WASM), optional</b>
      <span>Fragmentation</span><b>RDKit MMPA; joins by molzip</b>
      <span>De novo</span><b>graph genetic algorithm, after CoG (Brown, 2003)</b>
    </div>
    <p class="hint">Operator weights in the genetic algorithm: crossover 0.35, grow 0.2,
      swap 0.2, trim 0.1, scaffold hop 0.08, transform 0.07. The ranking model you pick
      drives tournament selection, so Pareto ranking makes it NSGA-II-like.</p>
    <p class="hint">Honest about its limits: the synthetic-complexity term is a penalty sum,
      not Ertl's SA score, and the solubility term is Delaney's ESOL. See VALIDATION.md.</p>
    <div class="btnrow"><button class="btn" id="aboutClose">Close</button></div>`;
  dlg.showModal();
  $('#aboutClose').onclick = () => dlg.close();
}

function wire() {
  $('#query').addEventListener('input', () => { renderQueryCard(); save(); });
  $('#use3d').addEventListener('change', (e) => {
    if (!e.target.checked) return;
    ensureShapeObjectives();
    $('#queryKind').textContent = 'building the 3D query…';
    prepareQuery3D().then(
      () => {
        Viewers.list().filter((w) => w.kind === 'overlay').forEach(seedReferences);
        toast('3D query ready. Shape and Colour are now in the profile.');
      },
      () => toast('Could not build a 3D conformer for that structure.', true),
    );
  });
  $('#btnQueryExample').onclick = () => {
    $('#query').value = EXAMPLE;
    renderQueryCard();
    save();
  };
  $('#btnQueryFile').onclick = () => $('#queryFile').click();
  const seedChips = bundledChips('#query');
  seedChips.style.marginBottom = '2px';
  $('#qcard').parentElement.insertBefore(seedChips, $('#qcard'));
  $('#queryFile').onchange = async (e) => {
    const f = e.target.files[0];
    if (f) { $('#query').value = await f.text(); renderQueryCard(); save(); }
  };
  dropTarget($('#query'));
  $('#btnRun').onclick = run;
  $('#btnStop').onclick = () => { S.worker.postMessage({ cmd: 'stop' }); };
  $('#btnClear').onclick = () => { S.results = []; S.selected = null; renderAll(); };
  $('#btnAddProp').onclick = () => { buildPropDialog(); $('#dlgProp').showModal(); };
  $('#btnPropClose').onclick = () => $('#dlgProp').close();
  $('#btnAbout').onclick = about;
  $('#btnPanelOverlay').onclick = () => openWindow('overlay');
  $('#btnPanelPoses').onclick = () => openWindow('poses');
  $('#btnPanelClose').onclick = () => { Viewers.closeAll(); renderTable(); };
  $$('#layoutSeg button').forEach((b) => {
    b.onclick = () => Viewers.setLayout(b.dataset.layout);
  });
  $('#theme').onchange = (e) => applyTheme(e.target.value);
  $('#btnExportCsv').onclick = exportCsv;
  $('#btnExportSdf').onclick = exportSdf;
  $('#btnProfileSave').onclick = () => download(
    JSON.stringify({ profile: S.profile, model: S.model, expression: $('#expression').value }, null, 2),
    'profile.json', 'application/json',
  );
  $('#btnProfileLoad').onclick = () => $('#profileFile').click();
  $('#profileFile').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      if (j.profile) S.profile = j.profile;
      if (j.model) S.model = j.model;
      if (j.expression) $('#expression').value = j.expression;
      buildModes();
      renderCurves();
      buildAxes();
      save();
      if (S.results.length) rescore();
      toast('Profile loaded.');
    } catch (err) { toast('That file is not a profile.', true); }
  };
  $('#btnHarvest').onclick = () => {
    const lib = ($('#libraryText') ? $('#libraryText').value : $('#query').value)
      .split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean);
    if (!lib.length) { toast('Paste a library (or seeds) to harvest from.', true); return; }
    toast('Harvesting fragments…');
    S.worker.postMessage({ cmd: 'harvest', smilesList: lib.slice(0, 2000) });
  };
  const harvestChips = el('div', { class: 'chips' });
  S.libraries.filter((l) => l.use === 'library').forEach((l) => {
    harvestChips.append(el('span', {
      class: 'chip',
      title: `Harvest caps and linkers from ${l.name}`,
      onclick: async () => {
        const text = await (await fetch(`data/${l.id}.smi`)).text();
        const smiles = text.split('\n').map((x) => x.trim().split(/\s+/)[0]).filter(Boolean);
        toast(`Harvesting from ${l.name}…`);
        S.worker.postMessage({ cmd: 'harvest', smilesList: smiles.slice(0, 2000) });
      },
    }, `harvest ${l.name}`));
  });
  $('#poolBox').querySelector('.body').prepend(harvestChips);
  $('#btnPoolReset').onclick = () => {
    S.pools = { caps: null, linkers: null, source: 'built-in' };
    $('#capsText').value = '';
    $('#linkersText').value = '';
    renderPool();
  };
  $('#btnReceptor').onclick = async () => {
    const code = $('#pdbCode').value.trim().toUpperCase();
    if (!/^[0-9A-Z]{4}$/.test(code)) { toast('A PDB code is four characters.', true); return; }
    $('#receptorInfo').textContent = `fetching ${code}…`;
    let res = null;
    try {
      res = await fetch(`https://files.rcsb.org/download/${code}.pdb`);
    } catch (err) {
      /* a blocked request and a dead network look the same from here, so say
         what is actually true: the page could not reach the PDB at all */
      $('#receptorInfo').innerHTML = 'This copy of the page cannot reach files.rcsb.org'
        + ' — either there is no network, or the host blocks outside requests'
        + ' (the hosted artifact copy does). Download the PDB file and open it below;'
        + ' everything after that runs here.';
      return;
    }
    if (!res.ok) {
      $('#receptorInfo').textContent = res.status === 404
        ? `The PDB has no legacy .pdb file for ${code} — some entries are mmCIF only.`
          + ' Download the structure and open it below.'
        : `The PDB returned ${res.status} for ${code}.`;
      return;
    }
    await prepareReceptor(await res.text(), code);
  };
  $('#btnReceptorFile').onclick = () => $('#receptorFile').click();
  $('#receptorFile').onchange = async (e) => {
    const f = e.target.files[0];
    if (f) await prepareReceptor(await f.text(), f.name);
  };
  $('#btnDockTop').onclick = dockTopHits;
  $('#btnDockStop').onclick = () => { S.docking = false; if (dockCancel) dockCancel(); };
  $('#expression').addEventListener('change', () => { save(); if (S.results.length) rescore(); });

  /* sketcher */
  $('#btnSketch').onclick = () => {
    $('#dlgSketch').showModal();
    if (!window.jsmeApplet && window.JSApplet) {
      window.jsmeApplet = new JSApplet.JSME('jsmeHost', '560px', '340px',
        { options: 'oldlook,star' });
    }
  };
  $('#btnSketchCancel').onclick = () => $('#dlgSketch').close();
  $('#btnSketchOk').onclick = () => {
    if (window.jsmeApplet) {
      const smi = window.jsmeApplet.smiles();
      if (smi) {
        const cur = $('#query').value.trim();
        $('#query').value = cur ? `${cur}\n${smi}` : smi;
        renderQueryCard();
        save();
      }
    }
    $('#dlgSketch').close();
  };

  /* tabs */
  $$('#tabs .tab').forEach((t) => {
    t.onclick = () => {
      $$('#tabs .tab').forEach((x) => x.classList.toggle('on', x === t));
      $$('.pane').forEach((p) => p.classList.toggle('on', p.dataset.pane === t.dataset.pane));
      if (t.dataset.pane === 'plot') drawPlot();
      if (t.dataset.pane === 'parallel') drawParallel();
      if (t.dataset.pane === 'rgroups') renderSeries();
    };
  });

  /* draggable gutters */
  const drag = (node, axis) => {
    node.onpointerdown = (e) => {
      node.setPointerCapture(e.pointerId);
      node.classList.add('dragging');
      const move = (ev) => {
        if (axis === 'd') {
          const work = $('#work').getBoundingClientRect();
          const pct = Math.max(18, Math.min(72, ((work.bottom - ev.clientY) / work.height) * 100));
          document.documentElement.style.setProperty('--dock-size', `${pct}%`);
          Viewers.resizeAll();
        } else if (axis === 'v') {
          const w = Math.max(300, Math.min(640, ev.clientX));
          document.documentElement.style.setProperty('--rail-w', `${w}px`);
        } else {
          const work = $('#work').getBoundingClientRect();
          const pct = Math.max(18, Math.min(78, ((ev.clientY - work.top) / work.height) * 100));
          document.documentElement.style.setProperty('--viewer-h', `${pct}%`);
        }
        drawPlot();
        drawParallel();
      };
      const up = () => {
        node.classList.remove('dragging');
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    };
  };
  drag($('#gutterV'), 'v');
  drag($('#gutterH'), 'h');
  drag($('#gutterD'), 'd');
  window.addEventListener('resize', () => { drawPlot(); drawParallel(); renderCurves(); });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !S.running) run();
  });
}

boot();
