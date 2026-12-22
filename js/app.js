/* Edgeworth - the page. Holds the state, draws the interface, and hands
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
  selection: new Set(),
  onlySelected: false,
  tableMode: 'table',
  patterns: {},
  settings: {},
  libraries: [],
  effort: 'medium',
  sets: { library: null, prior: null },
  probeProps: {},
  loadedSet: {},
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
    S.loadedSet = Object.assign({}, S.loadedSet, { [target]: id });
    save();
    if (target === '#query') renderQueryCard();
    markChips();
    toast(`${smiles.length} structures loaded.`);
  } catch (err) {
    toast('That set could not be loaded.', true);
  }
}

/** Chips that load the bundled sets, and show which one is in. */
function bundledChips(target, use) {
  const chips = el('div', { class: 'chips' });
  chips.dataset.target = target;
  S.libraries.filter((l) => !use || l.use === use).forEach((l) => {
    const chip = el('span', {
      class: 'chip', title: l.description, 'data-set': l.id,
      onclick: () => loadBundled(l.id, target),
    }, `${l.name} (${l.count})`);
    chips.append(chip);
  });
  return chips;
}

/* A chip that has been loaded says so, and stops saying so as soon as the box
   it filled has been edited: claiming a set is loaded when the text has moved
   on would be worse than saying nothing. */
function markChips() {
  for (const host of document.querySelectorAll('.chips[data-target]')) {
    const node = $(host.dataset.target);
    const live = (S.loadedSet || {})[host.dataset.target];
    for (const chip of host.querySelectorAll('.chip[data-set]')) {
      const on = !!live && chip.dataset.set === live && !!node && node.value.trim().length > 0;
      chip.classList.toggle('on', on);
    }
  }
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

/* Docking has its own knobs because its costs are nothing like the rest of the
   run: seconds to minutes for one molecule, against milliseconds for a
   property. The defaults are deliberately modest. */
const DOCK_KNOBS = [
  { id: 'dockTop', label: 'Hits to dock', min: 1, max: 50, step: 1, value: 5,
    help: 'Docking is the slow step, so it runs on the best few rather than on'
      + ' everything.' },
  { id: 'exhaustiveness', label: 'Exhaustiveness', min: 1, max: 32, step: 1, value: 8,
    help: 'How hard Vina searches. Time goes up roughly in step with it; 8 is'
      + ' Vina\'s own default and 4 is usually enough for triage.' },
  { id: 'numModes', label: 'Poses kept', min: 1, max: 9, step: 1, value: 3 },
  { id: 'dockSeed', label: 'Docking seed', min: 1, max: 99999, step: 1, value: 42,
    help: 'The same seed, settings and receptor give the same poses.' },
  { id: 'dockThreads', label: 'Threads', min: 1, max: 8, step: 1, value: 4,
    help: 'More than the machine has cores does not help.' },
  { id: 'dockLimit', label: 'Time limit per hit (s)', min: 0, max: 900, step: 15, value: 120,
    help: 'The engine can stop inside WebAssembly without saying so; past this'
      + ' the ligand is given up on and the queue carries on. Zero means wait.' },
  { id: 'boxPad', label: 'Box padding (Å)', min: 0, max: 12, step: 0.5, value: 5, dp: 1,
    help: 'How far the search box reaches beyond the site.' },
  { id: 'boxMax', label: 'Largest box edge (Å)', min: 12, max: 40, step: 1, value: 30,
    help: 'A box much bigger than the pocket wastes most of the search on'
      + ' solvent.' },
];

/* ------------------------------------------------------------ boot */

/* Settings written before the rename live under the old slug; move them across
   once so nobody loses their saved profiles or window layout. */
function migrateStorage() {
  try {
    if (localStorage.getItem('edgeworth-migrated')) return;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith('pareto-forge')) continue;
      const to = k.replace('pareto-forge', 'edgeworth');
      if (localStorage.getItem(to) === null) localStorage.setItem(to, localStorage.getItem(k));
    }
    localStorage.setItem('edgeworth-migrated', '1');
  } catch (err) { /* private browsing; nothing to carry over */ }
}

/* Every module is a plain script on the page, so one file that fails to
   arrive — a half-updated copy, a stale cache, a blocked request — used to
   leave the page sitting on "starting the chemistry engine…" for ever with
   nothing said. Name what is missing instead. */
const REQUIRED_MODULES = {
  UI: 'js/ui.js',
  Chrome: 'js/chrome.js',
  Desk: 'js/desk.js',
  Windows: 'js/windows.js',
  Charts: 'js/charts.js',
  Viewers: 'js/viewers.js',
  Summary: 'js/summary.js',
  Session: 'js/session.js',
  Chem: 'js/chem.js',
  Objectives: 'js/objectives.js',
  QSAR: 'js/qsar.js',
  Models: 'js/models.js',
  Train: 'js/train.js',
  Build: 'js/build.js',
  Generate: 'js/generate.js',
};

function missingModules() {
  return Object.entries(REQUIRED_MODULES)
    .filter(([name]) => typeof globalThis[name] === 'undefined')
    .map(([, file]) => file);
}

function sayBootFailed(what, detail) {
  const host = document.querySelector('#booting');
  if (!host) return;
  host.hidden = false;
  host.style.color = 'var(--warn, #c2410c)';
  host.textContent = detail ? `${what} — ${detail}` : what;
  host.title = detail || '';
}

async function boot() {
  const missing = missingModules();
  if (missing.length) {
    sayBootFailed(`These files did not load: ${missing.join(', ')}`,
      'the copy being served is out of step — reload holding shift, or check those files are there');
    return;
  }
  try {
    await start();
  } catch (err) {
    sayBootFailed('Could not start', (err && err.message) || String(err));
    throw err;
  }
}

async function start() {
  migrateStorage();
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
  /* the subtitle is a tooltip on the brand rather than a line of text in the
     header: it is read once and then only takes up room */
  if (b.subtitle) $('.brand').dataset.tip = `${b.title || 'Edgeworth'} — ${b.subtitle}`;
  /* the accent is applied per theme in applyTheme, so branding does not
     override the light palette with a dark-theme colour */

  restore();
  /* the controls come first: everything below here expects the buttons, the
     menu bar and the tool rows to exist */
  UI.startTooltips();
  Chrome.buildChrome(actions());
  wireSession();
  wireModels();

  let savedTheme = 'system';
  try { savedTheme = localStorage.getItem('edgeworth-theme') || 'system'; } catch (err) { /* fine */ }
  S.theme = savedTheme;
  document.documentElement.dataset.theme = resolveTheme(savedTheme);
  buildStrategies();
  loadPatterns();
  buildModes();
  buildPresets();
  buildEffort();
  renderSets();
  buildProfile(S.profile.length ? null : (S.config.defaults || {}).preset || 'oral');
  buildSettings();
  wire();
  applyTheme(savedTheme, true);

  /* Only the search itself needs cross-origin isolation. Fetching a receptor,
     finding its site and setting the box do not, so they stay available: being
     able to look at the target is worth something even where Vina cannot run,
     and disabling the lot made it look as though docking had broken. */
  /* Vina's build needs SharedArrayBuffer even on one thread, and browsers only
     hand that to a cross-origin-isolated page. Saying so is not enough on its
     own: say which part is missing, and offer to put the service worker back,
     which is what fixes it on a host that sends no headers. */
  S.canSearch = typeof SharedArrayBuffer === 'function' && self.crossOriginIsolated !== false;
  if (!S.canSearch) explainNoSearch();

  Desk.init($('#desk'), {
    onCount: (n) => { $('#deskEmpty').hidden = n > 0; },
    onLayout: (mode) => Chrome.markLayout('deskLayoutSeg', mode),
    onGeometry: () => Session.touch(),
  });

  Charts.init({
    getResults: () => visibleResults(),
    getProfile: () => S.profile,
    getSelection: () => S.selection,
    onSelect: (list, mode) => applySelection(list, mode),
    onCount: () => {},
  });

  Summary.init({
    getResults: () => S.results,
    getProfile: () => S.profile,
    getSelection: () => S.selection,
    overlaySelection: () => overlaySelection(),
    dockSelection: () => dockSelection(),
    plotPair: (pair) => Charts.open('scatter', { x: pair[0], y: pair[1], colour: 'origin' }),
  });

  Viewers.init({
    onCount: () => {},
    /* an overlay pane is a shortlist somebody has already made by eye, so it
       is the natural place to say "now dock these" */
    onDockPanel: (panel) => {
      const wanted = panel.items.filter((i) => i.visible && i.role === 'hit')
        .map((i) => i.key.split(':').slice(1).join(':'));
      const picked = sortedResults().filter((c) => wanted.includes(c.smiles));
      if (!picked.length) { toast('Nothing is shown in that panel.', true); return; }
      if (!S.receptor) { toast('Prepare a receptor first — PDB code or a file.', true); return; }
      if (!S.canSearch) {
        explainNoSearch();
        toast('Docking cannot search here — see the note under Docking.', true);
        return;
      }
      runDocking(picked.slice(0, SELECTION_CAP));
    },
    onAdd: (panel, anchor) => panelMenu(panel, anchor),
    onBlocked: () => toast('The browser blocked that window — allow pop-ups for this'
      + ' page to undock a panel.', true),
    whatIsMissing: (kind) => {
      if (kind === 'overlay' && !S.queryMolblock) {
        return 'No 3D query yet. Tick <b>3D shape query</b> under the starting point,'
          + ' then add a hit with the <b>3D</b> button on its row.';
      }
      if (kind === 'poses' && !S.receptor) {
        return 'No receptor yet. Give a PDB code or open a PDB file under Docking,'
          + ' then use the <b>dock</b> button on a row.';
      }
      if (!S.results.length) return 'No hits yet — press <b>Design</b> first.';
      return '';
    },
  });

  /* The desk opens with the two panes everyone needs: somewhere to see the
     numbers and somewhere to read the rows. */
  openTablePane();
  Charts.open('scatter', { x: 'mw', y: 'clogp', colour: 'score' });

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
      S.engine = m.version.split(' ')[0];
      $('#booting').hidden = true;
      $('#btnRun').disabled = false;
      measureRates();
      updateEstimate();
      break;
    case 'progress': onProgress(m); break;
    case 'done': onDone(m); break;
    case 'reference': {
      const was = S.refId;
      S.refId = m.info && m.info.refId ? m.info.refId : S.refId;
      S.queryInfo = m.info;
      S.queryPoints = m.info.points || null;
      renderQueryCard();
      measureRates();
      if (was && S.refId !== was) rePoseOverlays();
      if (S.refResolve) { S.refResolve(m.info); S.refResolve = null; }
      break;
    }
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
    case 'train-progress': Models.onProgress(m); break;
    case 'trained':
      Models.onTrained(m.model, m.report);
      toast(`Model ${m.model.name} trained.`);
      break;
    case 'predicted': onPredicted(m.results); break;
    case 'bench':
      S.rates = { cheap: m.cheap, shape: m.shape || (S.rates || {}).shape };
      updateEstimate();
      break;
    case 'models': break;
    case 'error':
      toast(m.error, true);
      Models.onError(m.error);
      stopUi();
      break;
    default: break;
  }
}

/* ------------------------------------------------------------ strategies */

/* The search space is one line: which approach, and a sentence saying what it
   does. Seven cards took a third of the rail to say the same thing. */
const STRATEGY_NOTES = {
  library: 'Score a set you already have.',
  enumerate: 'A scaffold with attachment points, times your R-group lists.',
  reaction: 'Reagent lists through a reaction SMARTS.',
  grow: 'Add fragments to a seed, keeping the best as you go.',
  link: 'Join two fragments through a linker library.',
  transform: 'Single-point medicinal-chemistry changes, one step at a time.',
  denovo: 'A graph genetic algorithm: crossover and mutation on whole molecules.',
};

function buildStrategies() {
  const host = $('#strategies');
  host.innerHTML = '';
  const pick = el('select', {
    id: 'strategy',
    'data-tip': 'How candidates are made',
    onchange: () => {
      S.strategy = pick.value;
      buildStrategies();
      buildStratOptions();
      buildSettings();
      save();
    },
  });
  Object.entries(Generate.STRATEGIES).forEach(([id, s]) => {
    pick.appendChild(el('option', { value: id }, s.label));
  });
  pick.value = S.strategy;
  host.appendChild(pick);
  host.appendChild(el('p', { class: 'hint' }, STRATEGY_NOTES[S.strategy] || ''));
  buildStratOptions();
}

function buildStratOptions() {
  /* the shape of the search changed, so the estimate has too */
  setTimeout(updateEstimate, 0);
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

/* Seven ways of combining the properties, as a dropdown rather than seven
   chips: it is a choice of one, and the rail has better uses for four rows. */
function buildModes() {
  const host = $('#modeSelect');
  host.innerHTML = '';
  MODES.forEach(([id, label]) => host.appendChild(el('option', { value: id }, label)));
  host.value = S.model.mode;
  host.onchange = () => {
    S.model.mode = host.value;
    buildModes();
    renderCurves();
    save();
    if (S.results.length) rescore();
  };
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

/* The profile starts with the five properties nearly every project uses, and
   nothing else. Ten curves on opening is a wall to read before anything has
   been designed; anything else is one click away under Property, and a preset
   brings in whatever it needs. */
const DEFAULT_KEYS = ['mw', 'clogp', 'hba', 'hbd', 'tpsa'];

function buildProfile(presetName) {
  if (presetName) {
    S.preset = presetName;
    const keys = S.profile.length ? S.profile.map((p) => p.key) : DEFAULT_KEYS.slice();
    const extra = Object.keys(Objectives.PRESETS[presetName].over || {})
      .filter((k) => !keys.includes(k));
    S.profile = Objectives.buildProfile(keys.concat(extra), presetName, Chem.PROPERTY_LABELS);
  }
  renderCurves();
}

/* Objectives fall into three kinds and they are not alike: the cheap
   physicochemical properties are computed for everything, shape and colour
   come from the 3D tier, and docking only exists for molecules somebody has
   docked. Mixing them in one list hides which part of the run a score
   depends on, so the profile is grouped. */
const OBJECTIVE_GROUPS = [
  ['physchem', 'Physicochemical', (key) => !['shape', 'colour'].includes(key)
    && !['dock', 'le', 'lle'].includes(key)],
  ['shape', 'Shape and colour', (key) => key === 'shape' || key === 'colour'],
  ['dock', 'Docking', (key) => ['dock', 'le', 'lle'].includes(key)],
];

function groupOf(key) {
  const found = OBJECTIVE_GROUPS.find(([, , test]) => test(key));
  return found ? found[0] : 'physchem';
}

function renderCurves() {
  const host = $('#curves');
  host.innerHTML = '';
  const hosts = {};
  OBJECTIVE_GROUPS.forEach(([id, label]) => {
    if (!S.profile.some((p) => groupOf(p.key) === id)) return;
    /* only name a section when there is more than one to tell apart */
    const shownGroups = OBJECTIVE_GROUPS
      .filter(([gid]) => S.profile.some((p) => groupOf(p.key) === gid)).length;
    if (shownGroups > 1) {
      host.append(el('div', { class: 'cgroup' }, label));
    }
    const box = el('div', { class: 'curves' });
    host.append(box);
    hosts[id] = box;
  });
  S.profile.forEach((spec, i) => {
    const row = el('div', { class: `curve${spec.use ? '' : ' off'}` });
    const head = el('div', { class: 'crow' });
    head.append(
      el('span', {
        class: 'nm',
        'data-tip': `${spec.label} — click to score or stop scoring it`,
        onclick: () => {
          spec.use = !spec.use;
          if (spec.use && !spec.weight) spec.weight = 1;
          renderCurves();
          save();
          if (S.results.length) rescore();
        },
      }, `${spec.short}${spec.use && spec.weight !== 1 ? ` <small>×${spec.weight}</small>` : ''}`),
      el('span', { class: 'sp' }),
      el('span', { class: 'handleval' }, ''),
    );
    const more = el('button', {
      class: 'pico cmore',
      'data-tip': 'The numbers behind this curve',
      onclick: (e) => openNumbers(spec, i, e.currentTarget, row),
    });
    more.append(UI.icon('menu', 13));
    head.append(more);
    row.append(head);
    const cv = el('canvas');
    row.append(cv);
    bindCurve(cv, spec, row);
    (hosts[groupOf(spec.key)] || host).append(row);
    drawCurve(cv, spec);
  });
  $('#profileCount').textContent = `${S.profile.filter((p) => p.use).length} scored`;
}

/* The four limits, the weight and the rest, in a small panel under the row.
   Dragging the handles is how most people set a window; this is for when you
   know the number you want, and it stays out of the way until then. */
function openNumbers(spec, index, anchor, row) {
  closeNumbers();
  const pop = el('div', { class: 'cpop' });
  const redraw = () => {
    drawCurve(row.querySelector('canvas'), spec);
    row.classList.toggle('off', !spec.use);
    save();
    if (S.results.length) rescore();
  };
  const field = (label, key, hint) => {
    const wrap = el('label', { class: 'cfield', 'data-tip': hint || '' });
    const input = el('input', {
      type: 'number',
      step: 'any',
      value: spec[key] === null || spec[key] === undefined ? '' : spec[key],
      oninput: (e) => {
        const v = e.target.value === '' ? null : Number(e.target.value);
        spec[key] = v;
        if (key === 'weight') spec.use = v > 0;
        redraw();
      },
    });
    wrap.append(el('span', {}, label), input);
    return wrap;
  };
  pop.append(
    el('div', { class: 'mhead' }, spec.label),
    el('div', { class: 'cgrid' },),
  );
  const grid = pop.querySelector('.cgrid');
  grid.append(
    field('fails below', 'lo_hard', 'Below this the candidate scores zero'),
    field('ideal from', 'lo_ideal', 'Where full desirability starts'),
    field('ideal to', 'hi_ideal', 'Where full desirability ends'),
    field('fails above', 'hi_hard', 'Above this the candidate scores zero'),
    field('weight', 'weight', 'How much this property counts; zero reports it without scoring'),
  );
  if (S.model.mode === 'probabilistic') {
    grid.append(field('uncertainty ±', 'sigma', 'The error bar on this property'));
  }
  const filter = el('label', { class: 'cfield wide', 'data-tip': 'Treat the outer limits as a filter rather than a penalty' });
  const cb = el('input', { type: 'checkbox', onchange: (e) => { spec.hard = e.target.checked; redraw(); } });
  cb.checked = !!spec.hard;
  filter.append(cb, el('span', {}, 'hard filter, not a penalty'));
  pop.append(filter);
  pop.append(el('button', {
    class: 'btn danger wide',
    onclick: () => { S.profile.splice(index, 1); closeNumbers(); renderCurves(); save(); },
  }, 'Remove from the profile'));

  document.body.append(pop);
  placePopover(pop, anchor);
  S.numbersPop = pop;
  setTimeout(() => {
    document.addEventListener('pointerdown', onNumbersAway, true);
    document.addEventListener('keydown', onNumbersKey, true);
  }, 0);
}

/* Put a floating panel next to what opened it and keep every edge of it on
   the screen: the design rail sits hard against the left of the window, so a
   popover hung from a control there used to open half off the page. */
function placePopover(pop, anchor) {
  const r = anchor.getBoundingClientRect();
  const margin = 8;
  const w = pop.offsetWidth;
  const maxH = window.innerHeight - margin * 2;
  if (pop.offsetHeight > maxH) {
    pop.style.maxHeight = `${maxH}px`;
    pop.style.overflowY = 'auto';
  }
  const h = Math.min(pop.offsetHeight, maxH);
  let left = r.right - w;
  if (left < margin) left = Math.min(r.left, window.innerWidth - w - margin);
  left = Math.max(margin, Math.min(left, window.innerWidth - w - margin));
  /* below the anchor if it fits, above it if that is where the room is */
  let top = r.bottom + 4;
  if (top + h > window.innerHeight - margin) {
    top = r.top - 4 - h > margin ? r.top - 4 - h : window.innerHeight - h - margin;
  }
  top = Math.max(margin, top);
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

function closeNumbers() {
  if (!S.numbersPop) return;
  S.numbersPop.remove();
  S.numbersPop = null;
  document.removeEventListener('pointerdown', onNumbersAway, true);
  document.removeEventListener('keydown', onNumbersKey, true);
}

function onNumbersAway(e) {
  if (S.numbersPop && !S.numbersPop.contains(e.target)) closeNumbers();
}

function onNumbersKey(e) {
  if (e.key === 'Escape') closeNumbers();
}

/** One place to read a theme colour from the stylesheet. */
function css(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/* The desirability curve, drawn over the span its four points describe - and
   editable there: the handles can be dragged, which is how most people would
   rather set a window than by typing four numbers. The numbers stay, and the
   two stay in step. */
const CURVE_FIELDS = ['lo_hard', 'lo_ideal', 'hi_ideal', 'hi_hard'];
const CURVE_H = 34;

function curveSpan(spec) {
  const vals = CURVE_FIELDS.map((k) => spec[k])
    .filter((v) => v !== null && v !== undefined && !Number.isNaN(v));
  if (!vals.length) return null;
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  const pad = (hi - lo) * 0.25 || Math.max(1, Math.abs(lo) * 0.2);
  return { lo: lo - pad, hi: hi + pad };
}

function drawCurve(cv, spec) {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth || 300;
  const h = CURVE_H;
  cv.width = w * dpr;
  cv.height = h * dpr;
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const span = curveSpan(spec);
  if (!span) return;
  cv.dataset.lo = span.lo;
  cv.dataset.hi = span.hi;
  const sx = (v) => ((v - span.lo) / (span.hi - span.lo)) * w;
  const accent = spec.use ? css('--accent') : css('--muted-line');

  /* the ideal window, shaded */
  const a = spec.lo_ideal === null || spec.lo_ideal === undefined ? span.lo : spec.lo_ideal;
  const b = spec.hi_ideal === null || spec.hi_ideal === undefined ? span.hi : spec.hi_ideal;
  g.fillStyle = css('--band');
  g.fillRect(sx(a), 2, Math.max(1, sx(b) - sx(a)), h - 10);

  g.strokeStyle = accent;
  g.lineWidth = 1.6;
  g.beginPath();
  for (let x = 0; x <= w; x += 2) {
    const v = span.lo + ((span.hi - span.lo) * x) / w;
    const d = Objectives.desirability(v, spec);
    const y = h - 8 - d * (h - 16);
    if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  g.stroke();

  /* the handles */
  CURVE_FIELDS.forEach((field) => {
    const v = spec[field];
    if (v === null || v === undefined || Number.isNaN(v)) return;
    const x = sx(v);
    const hard = field.endsWith('hard');
    g.beginPath();
    g.arc(x, h - 4, hard ? 3.4 : 4.2, 0, Math.PI * 2);
    g.fillStyle = hard ? css('--bad') : accent;
    g.fill();
  });
}

/** Dragging a handle. The order of the four points is kept, so a window can
 *  never turn itself inside out. */
function bindCurve(cv, spec, row) {
  const valueAt = (clientX) => {
    const r = cv.getBoundingClientRect();
    const lo = Number(cv.dataset.lo);
    const hi = Number(cv.dataset.hi);
    const t = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    return lo + t * (hi - lo);
  };
  const nearest = (clientX) => {
    const v = valueAt(clientX);
    let best = null;
    let bd = Infinity;
    CURVE_FIELDS.forEach((f) => {
      const x = spec[f];
      if (x === null || x === undefined || Number.isNaN(x)) return;
      const d = Math.abs(x - v);
      if (d < bd) { bd = d; best = f; }
    });
    return best;
  };
  const round = (v) => {
    const mag = Math.abs(v);
    if (mag >= 100) return Math.round(v);
    if (mag >= 10) return Math.round(v * 10) / 10;
    return Math.round(v * 100) / 100;
  };
  cv.addEventListener('pointerdown', (e) => {
    const field = nearest(e.clientX);
    if (!field) return;
    e.preventDefault();
    try { cv.setPointerCapture(e.pointerId); } catch (err) { /* not every pointer can be held */ }
    const readout = row.querySelector('.handleval');
    const move = (ev) => {
      let v = round(valueAt(ev.clientX));
      const i = CURVE_FIELDS.indexOf(field);
      const below = CURVE_FIELDS.slice(0, i).map((f) => spec[f])
        .filter((x) => x !== null && x !== undefined);
      const above = CURVE_FIELDS.slice(i + 1).map((f) => spec[f])
        .filter((x) => x !== null && x !== undefined);
      if (below.length) v = Math.max(v, Math.max(...below));
      if (above.length) v = Math.min(v, Math.min(...above));
      spec[field] = v;
      if (readout) readout.textContent = `${field.replace('_', ' ')} ${v}`;
      const input = row.querySelector(`input[data-field="${field}"]`);
      if (input) input.value = v;
      drawCurve(cv, spec);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (readout) readout.textContent = '';
      save();
      if (S.results.length) rescore(); else Charts.redrawAll();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    move(e);
  });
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
        Charts.redrawAll();
        save();
      },
    }, Chem.PROPERTY_LABELS[key][0]));
  });
}

/* ------------------------------------------------- saved profiles */

/* A profile is a piece of work in itself, so it can be kept by name and
   brought back: the curves, the weights, the filters, the scoring model and
   any expression. They live in this browser; Export writes one to a file. */
function loadPatterns() {
  try { S.patterns = JSON.parse(localStorage.getItem('edgeworth-profiles') || '{}'); } catch (err) { S.patterns = {}; }
  renderPatterns();
}

function renderPatterns() {
  const sel = $('#patterns');
  const names = Object.keys(S.patterns).sort();
  sel.innerHTML = '';
  sel.append(el('option', { value: '' }, names.length ? 'Saved profiles…' : 'No saved profiles yet'));
  names.forEach((n) => sel.append(el('option', { value: n }, n)));
  $('#btnPatternDelete').disabled = !names.length;
}

function savePattern(name) {
  S.patterns[name] = {
    profile: S.profile,
    model: S.model,
    expression: $('#expression').value,
    saved: new Date().toISOString().slice(0, 10),
  };
  try {
    localStorage.setItem('edgeworth-profiles', JSON.stringify(S.patterns));
  } catch (err) {
    toast('This browser would not store that profile.', true);
    return;
  }
  renderPatterns();
  $('#patterns').value = name;
  toast(`Saved “${name}”.`);
}

function loadPattern(name) {
  const pat = S.patterns[name];
  if (!pat) return;
  S.profile = pat.profile;
  S.model = pat.model || S.model;
  if (pat.expression) $('#expression').value = pat.expression;
  buildModes();
  renderCurves();
  save();
  if (S.results.length) rescore(); else Charts.redrawAll();
  toast(`Loaded “${name}”.`);
}

function deletePattern(name) {
  if (!name || !S.patterns[name]) return;
  delete S.patterns[name];
  try { localStorage.setItem('edgeworth-profiles', JSON.stringify(S.patterns)); } catch (err) { /* fine */ }
  renderPatterns();
  toast(`Deleted “${name}”.`);
}

/* ---------------------------------------------------------- settings */

/* Everything that is a knob rather than a decision lives behind the Settings
   button: how the run is sized, how much 3D it does, the random seed, and how
   the page looks. The rail keeps what the design itself depends on. */
function buildSettings() {
  const host = $('#settingsBody');
  host.innerHTML = '';

  const group = (title) => {
    host.append(el('h4', { style: 'margin:12px 0 4px;font-size:11px;letter-spacing:.09em;'
      + 'text-transform:uppercase;color:var(--ink2)' }, title));
  };

  group('Appearance');
  const themeRow = el('div', { class: 'crow', style: 'margin:6px 0' });
  const themeSel = el('select', {
    style: 'width:auto',
    onchange: (e) => applyTheme(e.target.value),
  });
  [['system', 'Match the system'], ['clock', 'By time of day'],
    ['light', 'Light'], ['dark', 'Dark']].forEach(([v, l]) => {
    themeSel.append(el('option', { value: v }, l));
  });
  themeSel.value = S.theme || 'system';
  themeRow.append(el('span', { style: 'flex:1;font-size:12px;color:var(--ink2)' }, 'Theme'), themeSel);
  host.append(themeRow);
  host.append(el('p', { class: 'hint' },
    'By time of day is light between 07:00 and 19:00 on this machine\'s clock.'));

  const knob = (cfg) => {
    if (S.settings[cfg.id] === undefined) S.settings[cfg.id] = cfg.value;
    const row = el('div', { style: 'margin:7px 0' });
    const head = el('div', { class: 'crow' });
    const out = el('input', {
      type: 'number', value: S.settings[cfg.id], step: cfg.step, min: cfg.min, max: cfg.max,
      style: 'width:74px',
      onchange: (e) => {
        S.settings[cfg.id] = Number(e.target.value);
        range.value = e.target.value;
        save();
      },
    });
    head.append(el('span', { style: 'flex:1;color:var(--ink2);font-size:12px' }, cfg.label), out);
    const range = el('input', {
      type: 'range', min: cfg.min, max: cfg.max, step: cfg.step, value: S.settings[cfg.id],
      style: 'width:100%;accent-color:var(--accent)',
      oninput: (e) => {
        S.settings[cfg.id] = Number(e.target.value);
        out.value = e.target.value;
        save();
      },
    });
    row.append(head, range);
    if (cfg.help) row.append(el('p', { class: 'hint' }, cfg.help));
    host.append(row);
  };

  group('This run');
  SETTINGS.filter((cfg) => !cfg.when || cfg.when.includes(S.strategy)).forEach(knob);

  group('Docking');
  host.append(el('p', { class: 'hint' },
    'One hit takes seconds to minutes, depending on the box, the receptor and'
    + ' how hard Vina is told to look.'));
  DOCK_KNOBS.forEach(knob);

  group('Engine');
  host.append(el('p', { class: 'hint' },
    `RDKit ${S.engine || '…'} compiled to WebAssembly, running on this device.`
    + ' Conformers from OpenChemLib, docking by AutoDock Vina. Nothing you type is sent'
    + ' anywhere.'));
  const row = el('div', { class: 'btnrow' });
  row.append(el('button', {
    class: 'btn',
    onclick: () => {
      try { localStorage.clear(); } catch (err) { /* fine */ }
      toast('Saved settings cleared. Reload for a clean start.');
    },
  }, 'Forget saved settings'));
  host.append(row);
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
    Charts.redrawAll();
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
    const typed = ($('#libraryText') ? $('#libraryText').value : '')
      .split('\n').map((l) => l.trim().split(/\s+/)[0]).filter((l) => l && !l.startsWith('#'));
    const loaded = setsState().library;
    /* a library opened as a set is the obvious thing to screen; the text box
       stays for pasting something one-off */
    input.library = typed.length ? typed : (loaded ? loaded.rows.map((r) => r.smiles) : []);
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
    /* probes, the library and any earlier designs go in with the run so they
       are scored on the same profile and sit in the same table */
    preload: preloadRows(),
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
  const best = Number.isFinite(m.bestScore) ? `best ${m.bestScore.toFixed(3)} · ` : '';
  const secs = Number.isFinite(m.seconds) ? `${m.seconds.toFixed(1)} s` : '';
  $('#runline').textContent = [`${m.stage}`, `${m.scored} scored`, best + secs]
    .filter((bit) => bit && bit.trim()).join(' · ');
}

function onDone(m) {
  Session.touch();
  stopUi();
  if (!m.stopped) noteRunRate(m.scored, m.seconds);
  S.results = m.results;
  $('#runline').textContent = `${m.stopped ? 'stopped' : 'done'} · ${m.scored} scored · `
    + `${m.results.length} kept · ${m.seconds.toFixed(1)} s`;
  $('#bar').style.width = '100%';
  renderAll();
}

function stopUi() {
  S.running = false;
  $('#btnStop').disabled = false;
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
    molblock: c.molblock, dockPose: c.dockPose, points: c.points, refId: c.refId,
    dockModes: c.dockModes, dockNote: c.dockNote, origin: c.origin,
  }]));
  S.worker.postMessage({
    cmd: 'score',
    candidates: S.results.map((c) => ({
      smiles: c.smiles, props: c.props, molblock: c.molblock, origin: c.origin,
    })),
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
  if (S.receptor) $('#btnDockTop').disabled = !S.results.length;
  syncWindowLabels();
  renderTable();
  Charts.redrawAll();
  renderSeries();
  afterSelection();
}

/** What the charts and the table show: everything, or only the selection when
 *  the user has asked to keep just those. */
function visibleResults() {
  if (!S.onlySelected || !S.selection.size) return S.results;
  return S.results.filter((c) => S.selection.has(c.smiles));
}

function sortedResults() {
  const { key, dir } = S.sort;
  const list = visibleResults().slice();
  list.sort((a, b) => {
    const get = (c) => {
      if (key === 'rank') return c.rank;
      if (key === 'score') return -c.score;
      if (key === 'front') return c.front;
      if (key === 'origin') return ['probe', 'library', 'prior', 'design'].indexOf(c.origin || 'design');
      return -(c.props[key] === undefined ? -Infinity : c.props[key]);
    };
    return (get(a) - get(b)) * dir;
  });
  return list;
}

function renderTable() {
  const table = $('#table');
  /* the hits pane can be closed like any other; everything else carries on */
  if (!table) return;
  const thead = $('#thead');
  const tbody = $('#tbody');
  $('#rgroups').hidden = S.tableMode !== 'series';
  Desk.refresh('hits');
  if (S.tableMode === 'series') { table.hidden = true; $('#emptyNote').hidden = true; return; }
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
  head.append(th('#', 'rank', 'l'), el('th', { class: 'l' }, 'Structure'),
    th('From', 'origin', 'l'), th('Score', 'score'));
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
    const tr = el('tr', {
      class: `${c.ok ? '' : 'bad'}${S.selection.has(c.smiles) ? ' sel' : ''}`,
    });
    tr.addEventListener('click', (e) => {
      if (e.target.closest('.rowbtn')) return;
      if (e.metaKey || e.ctrlKey) applySelection([c.smiles], 'toggle');
      else if (e.shiftKey && S.lastClicked) {
        const order = sortedResults().map((x) => x.smiles);
        const a = order.indexOf(S.lastClicked);
        const b = order.indexOf(c.smiles);
        if (a >= 0 && b >= 0) {
          applySelection(order.slice(Math.min(a, b), Math.max(a, b) + 1), 'add');
        }
      } else applySelection([c.smiles], 'replace');
      S.lastClicked = c.smiles;
      select(c.smiles);
    });
    tr.addEventListener('dblclick', () => showHit(c));
    tr.append(el('td', { class: 'l' }, String(c.rank)));
    const struct = el('td', { class: 'struct l' });
    struct.innerHTML = depict(c.smiles, 124, 70);
    tr.append(struct);
    const origin = c.origin || 'design';
    const meta = ORIGIN_LABELS[origin] || [origin, origin];
    tr.append(el('td', { class: 'l' },
      `<span class="origin ${origin}" title="${meta[1]}">${meta[0]}</span>`));
    tr.append(el('td', {}, `${fmt(c.score, 3)}${c.sd ? ` <span style="color:var(--dim)">±${fmt(c.sd, 2)}</span>` : ''}`));
    if (S.model.mode === 'pareto') {
      tr.append(el('td', {}, `<span class="frontbadge">${c.front + 1}</span>`));
    }
    keys.forEach((k) => {
      const spec = S.profile.find((p) => p.key === k) || { decimals: 2 };
      const v = c.props[k];
      const d = spec.use ? Objectives.desirability(v, spec) : null;
      const colour = d === null ? '' : `color:${d > 0.75 ? 'var(--good)' : d > 0.35 ? 'var(--warm)' : 'var(--bad)'}`;
      /* a prediction from outside a model's applicability domain is shown, but
         marked: it is an extrapolation, and saying so is the whole point of
         having a domain at all */
      const extrapolated = k.startsWith('m:') && c.outside
        && c.outside.includes(k.slice(2));
      tr.append(el('td', {
        style: colour,
        class: extrapolated ? 'extrap' : '',
        'data-tip': extrapolated
          ? `Outside ${k.slice(2)}'s applicability domain — an extrapolation`
          : (d === null ? null : `desirability ${d.toFixed(2)}`),
      }, fmt(v, spec.decimals)));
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
    if (c.dockNote) notes.push(`<span style="color:var(--bad)">${c.dockNote}</span>`);
    if (c.outside && c.outside.length) {
      notes.push('<span style="color:var(--warm)">outside the domain of '
        + `${c.outside.join(', ')}</span>`);
    }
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

/* ---------------------------------------------------------- selection */

/* One selection, shared by every chart, the table and the structure panels.
   Picking points in a scatter marks the same molecules in the histogram, the
   box plot, the profile lines and the rows below. */
function applySelection(list, mode) {
  if (mode === 'replace') S.selection = new Set(list);
  else if (mode === 'add') list.forEach((k) => S.selection.add(k));
  else if (mode === 'toggle') {
    list.forEach((k) => {
      if (S.selection.has(k)) S.selection.delete(k);
      else S.selection.add(k);
    });
  }
  if (!S.selection.size) S.onlySelected = false;
  afterSelection();
}

function afterSelection() {
  const n = S.selection.size;
  $('#selInfo').textContent = n ? `${n.toLocaleString()} selected` : '';
  ['btnSelClear', 'btnSelOnly', 'btnSelSummary', 'btnSelShape', 'btnSelDock']
    .forEach((id) => { $(`#${id}`).hidden = !n; });
  const only = $('#btnSelOnly');
  only.dataset.tip = S.onlySelected ? 'Show every hit again' : 'Keep only the selected candidates';
  only.classList.toggle('on', S.onlySelected);
  Charts.redrawAll();
  if (Summary.isOpen()) Summary.render();
  renderTable();
  renderSeries();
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
    addHitToPanel(win, 'poses', c);
    return;
  }
  if (!S.queryMolblock) {
    /* no reference yet: build it rather than refusing, since asking for an
       overlay is asking for exactly that */
    toast('Building the 3D query from the first structure…');
    $('#use3d').checked = true;
    ensureShapeObjectives();
    prepareQuery3D().then(
      () => {
        Viewers.list().filter((p) => p.kind === 'overlay').forEach(seedReferences);
        showInWindow('overlay', c);
      },
      () => toast('No 3D conformer could be built for the first structure.', true),
    );
    return;
  }
  if (c.molblock && !poseIsStale(c)) {
    addHitToPanel(win, 'overlay', c);
    return;
  }
  /* never been through the 3D tier, or posed against a query that has since
     changed: overlay it against the reference that is live now */
  toast(poseIsStale(c)
    ? `Posing #${c.rank} against the current 3D query…`
    : `Building the overlay for #${c.rank}…`);
  S.pendingOverlay = S.pendingOverlay || {};
  S.pendingOverlay[c.smiles] = win.id;
  S.worker.postMessage({
    cmd: 'overlay',
    id: c.smiles,
    smiles: c.smiles,
    settings: { nConfs: Math.max(3, S.settings.nConfs || 3), seed: S.settings.seed || 42 },
  });
}

/* The 3D query has changed, so everything an overlay panel is showing was
   posed against something else. Put the new query in, take the old poses out,
   and ask for each of them again against the reference that is live now. */
function rePoseOverlays() {
  const panels = Viewers.list().filter((p) => p.kind === 'overlay');
  if (!panels.length) return;
  let asked = 0;
  for (const win of panels) {
    seedReferences(win);
    for (const item of win.items.filter((i) => i.role === 'hit')) {
      const c = S.results.find((x) => x.smiles === item.key.replace(/^overlay:/, ''));
      Viewers.removeItem(win, item.key);
      if (!c) continue;
      S.pendingOverlay = S.pendingOverlay || {};
      S.pendingOverlay[c.smiles] = win.id;
      S.worker.postMessage({
        cmd: 'overlay',
        id: c.smiles,
        smiles: c.smiles,
        settings: { nConfs: Math.max(3, S.settings.nConfs || 3), seed: S.settings.seed || 42 },
      });
      asked += 1;
    }
  }
  if (asked) toast(`The 3D query changed — posing ${asked} structure${asked > 1 ? 's' : ''} again.`);
}

function onOverlayResult(m) {
  const c = S.results.find((x) => x.smiles === m.smiles);
  if (c && m.result && m.result.refId) c.refId = m.result.refId;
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
  if (!host) return;
  if (S.tableMode !== 'series') return;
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
    card.addEventListener('click', (e) => {
      applySelection([top[i].smiles], (e.metaKey || e.ctrlKey) ? 'toggle' : 'replace');
    });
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
    const pad = S.settings.boxPad === undefined ? 5 : S.settings.boxPad;
    const cap = S.settings.boxMax === undefined ? 30 : S.settings.boxMax;
    const box = pdb.boxForAtoms(info.site ? info.site.heavyAtoms : info.receptorAtoms, pad, cap);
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
      residues: info.nResidues,
      atoms: prepared.nAtoms,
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
  if (!S.canSearch) { explainNoSearch(); toast('Docking cannot search here — see the note under Docking.', true); return; }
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
      format: 'pdb',
    });
    renderTable();
  }
}

/* What is missing, in the page's own words, and the one button that can fix
   it where fixing it is possible. */
function explainNoSearch() {
  const line = $('#dockLine');
  line.hidden = false;
  const https = location.protocol === 'https:' || location.hostname === 'localhost'
    || location.hostname === '127.0.0.1';
  const swOk = 'serviceWorker' in navigator && https;
  const why = [];
  why.push(self.crossOriginIsolated ? 'the page is isolated'
    : 'the page is not cross-origin isolated');
  why.push(typeof SharedArrayBuffer === 'function' ? 'SharedArrayBuffer is there'
    : 'SharedArrayBuffer is not available');
  if (location.protocol === 'file:') why.push('it was opened as a file, not served');
  else if (!swOk) why.push('service workers are not available here');

  line.innerHTML = `<b>Docking cannot search on this copy of the page.</b> `
    + `Vina needs cross-origin isolation — ${why.join(', ')}. `
    + 'Receptors can still be fetched, prepared and inspected.';
  if (swOk) {
    const fix = el('button', {
      class: 'btn',
      style: 'margin-top:6px',
      onclick: async () => {
        try {
          const reg = await navigator.serviceWorker.register('coi-serviceworker.js');
          await reg.update();
          toast('Reloading under isolation…');
          setTimeout(() => window.location.reload(), 600);
        } catch (err) {
          toast(`The browser would not register the worker: ${err.message}`, true);
        }
      },
    }, 'Turn isolation on and reload');
    line.append(fix);
  } else {
    line.append(el('p', { class: 'hint', style: 'margin-top:6px' },
      'Serve the folder instead — <code>python tools/serve.py</code> sends the'
      + ' headers itself — and docking will work.'));
  }
}

/* ------------------------------------------- acting on a selection */

const SELECTION_CAP = 12;

function selectedCandidates() {
  if (!S.selection || !S.selection.size) return [];
  return sortedResults().filter((c) => S.selection.has(c.smiles));
}

/** Overlay whatever is selected, computing the 3D for anything that never
 *  reached the shape tier. Asking for the overlay is asking for the run. */
function overlaySelection() {
  const picked = selectedCandidates();
  if (!picked.length) { toast('Nothing is selected.', true); return; }
  const take = picked.slice(0, SELECTION_CAP);
  if (picked.length > take.length) {
    toast(`Overlaying the best ${take.length} of ${picked.length} selected.`);
  }
  take.forEach((c) => showInWindow('overlay', c));
}

function dockSelection() {
  const picked = selectedCandidates();
  if (!picked.length) { toast('Nothing is selected.', true); return; }
  if (!S.receptor) { toast('Prepare a receptor first.', true); return; }
  if (!S.canSearch) {
    explainNoSearch();
    toast('Docking cannot search here — see the note under Docking.', true);
    return;
  }
  const take = picked.slice(0, SELECTION_CAP);
  if (picked.length > take.length) {
    toast(`Docking the best ${take.length} of ${picked.length} selected.`);
  }
  runDocking(take);
}

async function dockTopHits() {
  if (!S.receptor) { toast('Prepare a receptor first.', true); return; }
  if (!S.canSearch) { explainNoSearch(); toast('Docking cannot search here — see the note under Docking.', true); return; }
  /* the selection if there is one, otherwise the best few: docking the whole
     table is never what anyone means */
  const wanted = Math.max(1, S.settings.dockTop === undefined ? 5 : S.settings.dockTop);
  const picked = S.selection && S.selection.size
    ? sortedResults().filter((c) => S.selection.has(c.smiles))
    : sortedResults();
  await runDocking(picked.slice(0, wanted));
}

/** Dock a list of candidates, writing dock, LE and the pose onto each. */
async function runDocking(targets) {
  S.docking = true;
  $('#btnDockTop').hidden = true;
  $('#btnDockStop').hidden = false;
  $('#dockLine').hidden = false;
  const prep = await import('./prep.js');
  const dockMod = await import('./dock.js');
  const pdb = await import('./pdb.js');
  const cfg = (id, fallback) => (S.settings[id] === undefined ? fallback : S.settings[id]);
  const limit = cfg('dockLimit', 120);
  const runStarted = Date.now();
  let done = 0;
  let failed = 0;

  for (let i = 0; i < targets.length && S.docking; i += 1) {
    const c = targets[i];
    const started = Date.now();
    const say = (what) => {
      const secs = Math.round((Date.now() - started) / 1000);
      $('#dockLine').textContent = `#${c.rank} · ${i + 1} of ${targets.length} · ${what} · ${secs}s`;
    };
    say('preparing');
    const tick = setInterval(() => say(c.dockProgress || 'searching'), 1000);
    try {
      /* eslint-disable no-await-in-loop */
      const ligand = await prep.prepareLigand(c.molblock || c.smiles, c.molblock ? 'sdf' : 'smi');
      const ligandPDBQT = typeof ligand === 'string' ? ligand : ligand.pdbqt;
      if (typeof ligandPDBQT !== 'string') throw new Error('the ligand would not convert');
      const job = dockMod.dock({
        receptorPDBQT: S.receptor.pdbqt,
        ligandPDBQT,
        box: S.receptor.box,
        exhaustiveness: cfg('exhaustiveness', 8),
        numModes: cfg('numModes', 3),
        seed: cfg('dockSeed', 42),
        cpu: Math.max(1, Math.min(cfg('dockThreads', 4), navigator.hardwareConcurrency || 4)),
        timeoutSeconds: limit,
        onProgress: (p) => { c.dockProgress = `searching ${p}%`; },
        /* the search belongs in a worker; if it ever falls back into the page
           the page will freeze, and silence about that is unkind */
        onLog: (line) => {
          if (!S.warnedMainThread && line.includes('page itself')) {
            S.warnedMainThread = true;
            toast('Docking could not start its worker, so it is running in the page —'
              + ' nothing will redraw until each search ends.', true);
          }
        },
      });
      dockCancel = job.cancel;
      const res = await job.promise;
      /* Vina writes a multi-model PDBQT with AutoDock atom types. Handing that
         straight to the viewer draws nonsense - the types are not elements -
         so the best mode is parsed out and written as a plain PDB block, which
         is what Dock Lens does with the same files. */
      const models = res && res.pdbqt ? pdb.parsePDBQT(res.pdbqt) : [];
      const best = models[0];
      const score = best && Number.isFinite(best.score) ? best.score
        : dockMod.parseScoreOnly((res && res.stdout) || '');
      if (score !== null && Number.isFinite(score)) {
        c.props.dock = score;
        if (c.props.heavy) c.props.le = -score / c.props.heavy;
        c.dockNote = null;
        done += 1;
      } else {
        c.dockNote = 'docking produced no score';
        failed += 1;
      }
      if (best) {
        c.dockPose = pdb.pdbqtAtomsToPDB(best.atoms, 'LIG', 'X', 900);
        c.dockModes = models.map((m) => m.score).filter(Number.isFinite);
      }
    } catch (err) {
      if (err && err.cancelled) { clearInterval(tick); break; }
      /* one ligand failing is not the run failing: say so on the row and move
         on to the next */
      failed += 1;
      c.dockNote = err && err.timedOut
        ? `docking gave up after ${limit}s`
        : `docking failed: ${err.message || err}`;
      toast(`#${c.rank}: ${c.dockNote}`, true);
    } finally {
      clearInterval(tick);
      c.dockProgress = null;
    }
    renderTable();
  }

  S.docking = false;
  dockCancel = null;
  $('#btnDockTop').hidden = false;
  $('#btnDockStop').hidden = true;
  const spent = Math.round((Date.now() - runStarted) / 1000);
  $('#dockLine').textContent = `${done} docked${failed ? `, ${failed} not` : ''}`
    + ` in ${spent < 90 ? `${spent}s` : `${Math.round(spent / 60)} min`}.`;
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
  download(lines.join('\n'), 'edgeworth-hits.csv', 'text/csv');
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
  download(blocks.join('\n'), 'edgeworth-hits.sdf', 'chemical/x-mdl-sdfile');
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
  const brand = (S.config && S.config.branding) || {};
  const accent = resolved === 'light' ? (brand.accentLight || brand.accent) : brand.accent;
  if (accent) document.documentElement.style.setProperty('--accent', accent);
  else document.documentElement.style.removeProperty('--accent');
  try { localStorage.setItem('edgeworth-theme', choice); } catch (err) { /* fine */ }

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
    Charts.redrawAll();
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
    localStorage.setItem('edgeworth', JSON.stringify({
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
      loadedSet: S.loadedSet || {},
      effort: S.effort || 'medium',
      /* the sets themselves can be large; what is kept here is enough to say
         what is loaded, and the bench file carries the structures */
      sets: Object.fromEntries(Object.entries(setsState()).map(([k, v]) => [k,
        v ? { name: v.name, rows: v.rows.slice(0, 4000), columns: v.columns } : null])),
      probeProps: S.probeProps || {},
    }));
  } catch (err) { /* private browsing, never mind */ }
}

/* The profile used to open with ten properties. Anyone who had used the page
   before has that set saved, so a new default alone would never reach them.
   An untouched old profile is replaced; one that has been edited is left
   alone, because losing someone's work to a change of mind about defaults
   would be worse than showing them five curves too many. */
const OLD_DEFAULT_KEYS = ['mw', 'clogp', 'tpsa', 'hbd', 'hba', 'rotb', 'fsp3', 'qed', 'sync', 'alerts'];

function isUntouchedOldDefault(profile) {
  if (!profile || profile.length !== OLD_DEFAULT_KEYS.length) return false;
  const keys = profile.map((p) => p.key).sort();
  return keys.join(',') === OLD_DEFAULT_KEYS.slice().sort().join(',');
}

function restore() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('edgeworth') || 'null'); } catch (err) { saved = null; }
  if (!saved) return;
  S.strategy = saved.strategy || S.strategy;
  S.model = saved.model || S.model;
  S.profile = (saved.profile || []).length ? saved.profile : [];
  if (isUntouchedOldDefault(S.profile)) S.profile = [];
  S.settings = saved.settings || {};
  S.transforms = saved.transforms || S.transforms;
  S.loadedSet = saved.loadedSet || {};
  S.effort = saved.effort || 'medium';
  S.sets = saved.sets || { library: null, prior: null };
  S.probeProps = saved.probeProps || {};
  if (saved.query) $('#query').value = saved.query;
  if (saved.expression) $('#expression').value = saved.expression;
}

const EXAMPLE = `CC(=O)Nc1ccc(O)cc1
CCOc1ccc(C(=O)NC)cc1
Clc1ccc(CN2CCOCC2)cc1`;

function about() {
  const dlg = $('#dlgAbout');
  dlg.innerHTML = `<h3>Edgeworth</h3>
    <p style="font-size:12.5px;color:var(--ink2);line-height:1.6">
      Multi-objective molecular design, run entirely in your browser. Nothing you type
      is sent anywhere: RDKit, OpenChemLib, AutoDock Vina and Open Babel are all compiled
      to WebAssembly and served from this page.</p>
    <p class="hint">Named for Francis Ysidro Edgeworth (1845–1926), who drew the
      trade-off frontier between competing objectives two decades before Pareto —
      and because what the page does is weigh the worth of a compound at the edge
      of what is achievable.</p>
    <div class="kv">
      <span>Chemistry</span><b>RDKit MinimalLib (WASM)</b>
      <span>Conformers</span><b>OpenChemLib, MMFF94s+</b>
      <span>3D overlay</span><b>Gaussian shape and pharmacophore, as in shape-it</b>
      <span>Feature types</span><b>donor, acceptor, cation, anion, ring centroid</b>
      <span>Docking</span><b>AutoDock Vina 1.2.3 (WASM), optional</b>
      <span>Fragmentation</span><b>RDKit MMPA; joins by molzip</b>
      <span>De novo</span><b>graph genetic algorithm, after CoG (Brown, 2003)</b>
      <span>Models</span><b>random forest, ridge, k-NN, trained here</b>
      <span>Validation</span><b>held-out set, k-fold CV, y-randomisation, Williams plot</b>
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
    if (!e.target.checked) {
      /* switching it off has to take the 3D objectives out with it, or every
         run still pays for conformers nobody asked for */
      const had = S.profile.some((p) => p.key === 'shape' || p.key === 'colour');
      S.profile = S.profile.filter((p) => p.key !== 'shape' && p.key !== 'colour');
      S.queryInfo = null;
      renderCurves();
      Charts.redrawAll();
      updateEstimate();
      save();
      if (had) toast('Shape and colour are out of the profile; runs are back to the cheap tier.');
      return;
    }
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
  $('#probeSets').replaceWith(seedChips);
  seedChips.id = 'probeSets';
  $('#query').addEventListener('input', () => {
    updateEstimate();
    if ((S.loadedSet || {})['#query']) {
      S.loadedSet['#query'] = null;
      markChips();
    }
  });
  $('#queryFile').onchange = async (e) => {
    const f = e.target.files[0];
    if (f) await loadProbeFile(await f.text(), f.name);
  };
  dropTarget($('#query'));
  $('#btnRun').onclick = run;
  $('#btnStop').onclick = () => {
    S.worker.postMessage({ cmd: 'stop' });
    $('#btnStop').disabled = true;
    $('#runline').textContent = 'stopping — finishing the molecule in hand…';
  };
  $('#btnClear').onclick = () => { S.results = []; S.selected = null; renderAll(); };
  $('#btnAddProp').onclick = () => { buildPropDialog(); $('#dlgProp').showModal(); };
  $('#btnModelNew').onclick = () => Models.buildDialog();
  $('#btnModelLoad').onclick = () => Models.openFile();
  $('#btnPropClose').onclick = () => $('#dlgProp').close();
  $('#btnAbout').onclick = about;
  $('#btnSettings').onclick = () => { buildSettings(); $('#dlgSettings').showModal(); };
  $('#btnRunSettings').onclick = () => { buildSettings(); $('#dlgSettings').showModal(); };
  $('#btnSettingsClose').onclick = () => $('#dlgSettings').close();
  $('#patterns').onchange = (e) => loadPattern(e.target.value);
  $('#btnPatternNew').onclick = () => {
    $('#patternName').value = '';
    $('#dlgPattern').showModal();
    $('#patternName').focus();
  };
  $('#btnPatternCancel').onclick = () => $('#dlgPattern').close();
  $('#btnPatternSave').onclick = () => {
    const name = $('#patternName').value.trim();
    if (!name) return;
    savePattern(name);
    $('#dlgPattern').close();
  };
  $('#btnPatternDelete').onclick = () => deletePattern($('#patterns').value);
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
      Charts.redrawAll();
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

  /* charts */
  $('#btnSelClear').onclick = () => applySelection([], 'replace');
  $('#btnSelOnly').onclick = () => {
    S.onlySelected = !S.onlySelected;
    afterSelection();
  };

  /* the one remaining gutter: how wide the rail is */
  const drag = (node) => {
    node.onpointerdown = (e) => {
      node.setPointerCapture(e.pointerId);
      node.classList.add('dragging');
      const move = (ev) => {
        const w = Math.max(300, Math.min(640, ev.clientX));
        document.documentElement.style.setProperty('--rail-w', `${w}px`);
        Desk.resizeAll();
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
  drag($('#gutterV'));
  window.addEventListener('resize', () => {
    Charts.redrawAll();
    Viewers.resizeAll();
    renderCurves();
  });
  window.addEventListener('keydown', (e) => {
    const cmd = e.metaKey || e.ctrlKey;
    if (!cmd) return;
    if (e.key === 'Enter' && !S.running) { run(); return; }
    if (e.key === 's' || e.key === 'S') { e.preventDefault(); Session.save(); return; }
    if (e.key === 'o' || e.key === 'O') { e.preventDefault(); Session.open(); return; }
    if (e.key === 'j' || e.key === 'J') { e.preventDefault(); tidyWindows('all'); }
  });
}

/* ------------------------------------------------------------- export */

/* One routine for every tabular format: the delimiter and the row set are
   choices, not separate code paths. Everything the run computed goes in,
   including model predictions and docking scores, because a column that was
   expensive to produce is the one worth keeping. */
function exportRows(fmt, opts) {
  const o = Object.assign({ scope: 'all', threeD: 'best' }, opts || {});
  if (!S.results.length) { toast('Nothing to export yet.'); return; }
  let rows = sortedResults();
  if (o.scope === 'selected' && S.selection && S.selection.size) {
    rows = rows.filter((c) => S.selection.has(c.smiles));
  } else if (o.scope === 'visible') {
    const shown = new Set(visibleResults().map((c) => c.smiles));
    rows = rows.filter((c) => shown.has(c.smiles));
  }
  if (!rows.length) { toast('That selection is empty.'); return; }
  const stamp = new Date().toISOString().slice(0, 10);
  if (fmt === 'sdf') { exportSdfRows(rows, o, stamp); return; }

  const sep = fmt === 'tsv' ? '\t' : ',';
  const keys = usedKeys();
  const extra = [];
  if (rows.some((c) => Number.isFinite(c.dockScore))) extra.push('dock_kcal', 'ligand_efficiency');
  if (rows.some((c) => c.parent)) extra.push('parent', 'operator');
  const head = ['rank', 'smiles', 'score', 'front', 'passes_filters', ...keys, ...extra];
  const cell = (v) => {
    if (v === undefined || v === null || Number.isNaN(v)) return '';
    const t = String(v);
    if (fmt === 'tsv') return t.replace(/[\t\n\r]/g, ' ');
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const lines = [head.join(sep)];
  for (const c of rows) {
    const out = [c.rank, c.smiles, c.score, (c.front || 0) + 1, c.ok ? 'yes' : 'no',
      ...keys.map((k) => c.props[k])];
    if (extra.includes('dock_kcal')) out.push(c.dockScore, c.ligandEff);
    if (extra.includes('parent')) out.push(c.parent, c.op);
    lines.push(out.map(cell).join(sep));
  }
  download(lines.join('\n'), `edgeworth-hits-${stamp}.${fmt}`,
    fmt === 'tsv' ? 'text/tab-separated-values' : 'text/csv');
  toast(`${rows.length.toLocaleString()} hits exported.`);
}

/* An SDF carries the geometry as well as the numbers. "best" means the posed
   conformer where there is one, the docked pose in preference to it, and a
   fresh 2D depiction only as a fallback. */
function exportSdfRows(rows, o, stamp) {
  if (!S.rdkit) { toast('The chemistry engine is still starting.', true); return; }
  const keys = usedKeys();
  const blocks = [];
  let posed = 0;
  for (const c of rows.slice(0, 5000)) {
    let mb = null;
    let source = '2D';
    if (o.threeD !== 'none') {
      if (o.threeD === 'pose' || o.threeD === 'best') {
        if (c.dockPose) {
          try { mb = pdbToMolblock(c.dockPose, c.smiles); source = 'docked pose'; } catch (err) { mb = null; }
        }
      }
      if (!mb && c.molblock && o.threeD !== 'pose') { mb = c.molblock; source = 'overlay conformer'; }
    }
    if (!mb) {
      let mol = null;
      try {
        mol = S.rdkit.get_mol(c.smiles);
        if (mol && mol.is_valid()) { mol.set_new_coords(); mb = mol.get_molblock(); }
      } catch (err) { mb = null; } finally { if (mol) mol.delete(); }
    }
    if (!mb) continue;
    if (source !== '2D') posed += 1;
    const tags = [['rank', c.rank], ['score', c.score], ['smiles', c.smiles],
      ['front', (c.front || 0) + 1], ['passes_filters', c.ok ? 'yes' : 'no'],
      ['geometry', source]];
    if (Number.isFinite(c.dockScore)) tags.push(['dock_kcal', c.dockScore], ['ligand_efficiency', c.ligandEff]);
    if (c.parent) tags.push(['parent', c.parent], ['operator', c.op]);
    for (const k of keys) if (c.props[k] !== undefined) tags.push([k, c.props[k]]);
    const props = tags.filter(([, v]) => v !== undefined && v !== null && !Number.isNaN(v))
      .map(([k, v]) => `>  <${k}>\n${v}`);
    blocks.push(`${mb}\n${props.join('\n\n')}\n\n$$$$`);
  }
  download(blocks.join('\n'), `edgeworth-hits-${stamp}.sdf`, 'chemical/x-mdl-sdfile');
  toast(`${blocks.length.toLocaleString()} structures exported, ${posed.toLocaleString()} with 3D coordinates.`);
}

/* The docked pose comes back as PDB; RDKit turns it into a molblock so the SDF
   holds a proper connection table rather than a bare atom list. */
function pdbToMolblock(pdbText, smiles) {
  let mol = null;
  let ref = null;
  try {
    mol = S.rdkit.get_mol_from_pdb ? S.rdkit.get_mol_from_pdb(pdbText) : null;
    if (!mol) {
      /* MinimalLib without a PDB reader: fall back to the template's bonds and
         the pose's coordinates, which is all an SDF needs. */
      ref = S.rdkit.get_mol(smiles);
      if (!ref || !ref.is_valid()) return null;
      ref.set_new_coords(true);
      return coordsOnto(ref.get_molblock(), pdbText);
    }
    return mol.get_molblock();
  } catch (err) {
    return null;
  } finally {
    if (mol) mol.delete();
    if (ref) ref.delete();
  }
}

/* Put the heavy-atom coordinates of a PDB pose onto a molblock that already has
   the right bonds, atom for atom in file order. */
function coordsOnto(molblock, pdbText) {
  const xyz = [];
  for (const line of pdbText.split('\n')) {
    if (!/^(ATOM|HETATM)/.test(line)) continue;
    const elem = (line.slice(76, 78).trim() || line.slice(12, 16).trim()).replace(/[0-9]/g, '');
    if (elem.toUpperCase() === 'H') continue;
    xyz.push([parseFloat(line.slice(30, 38)), parseFloat(line.slice(38, 46)), parseFloat(line.slice(46, 54))]);
  }
  const lines = molblock.split('\n');
  const counts = lines[3] || '';
  const n = parseInt(counts.slice(0, 3), 10);
  if (!Number.isFinite(n) || xyz.length < n) return molblock;
  for (let i = 0; i < n; i++) {
    const [x, y, z] = xyz[i];
    const rest = lines[4 + i].slice(30);
    lines[4 + i] = `${x.toFixed(4).padStart(10)}${y.toFixed(4).padStart(10)}${z.toFixed(4).padStart(10)}${rest}`;
  }
  return lines.join('\n');
}

function exportDialog() {
  const dlg = $('#dlgExport');
  const n = S.selection ? S.selection.size : 0;
  dlg.innerHTML = `<h3>Export the hits</h3>
    <div class="frow"><label>Format</label>
      <select id="expFmt">
        <option value="csv">CSV — comma separated</option>
        <option value="tsv">TSV — tab separated</option>
        <option value="sdf">SDF — structures with properties</option>
      </select></div>
    <div class="frow"><label>Rows</label>
      <select id="expScope">
        <option value="all">Every hit (${S.results.length.toLocaleString()})</option>
        <option value="visible">Those on screen</option>
        <option value="selected"${n ? '' : ' disabled'}>The selection (${n.toLocaleString()})</option>
      </select></div>
    <div class="frow" id="expGeomRow" hidden><label>Geometry</label>
      <select id="expGeom">
        <option value="best">Best available — docked pose, else overlay conformer</option>
        <option value="pose">Docked poses only</option>
        <option value="conf">Overlay conformers only</option>
        <option value="none">Flat depiction only</option>
      </select></div>
    <div class="btnrow"><button class="btn primary" id="expGo">Export</button>
      <button class="btn" id="expCancel">Cancel</button></div>`;
  const sync = () => { $('#expGeomRow').hidden = $('#expFmt').value !== 'sdf'; };
  $('#expFmt').onchange = sync;
  sync();
  $('#expCancel').onclick = () => dlg.close();
  $('#expGo').onclick = () => {
    const fmt = $('#expFmt').value;
    const geom = $('#expGeom') ? $('#expGeom').value : 'best';
    dlg.close();
    exportRows(fmt, { scope: $('#expScope').value, threeD: geom === 'conf' ? 'best' : geom });
  };
  dlg.showModal();
}

function exportMenu(e) {
  const r = (e.currentTarget || e.target).getBoundingClientRect();
  UI.popupMenu(r.left - 60, r.bottom + 4, [
    { label: 'CSV', icon: 'export', run: () => exportRows('csv') },
    { label: 'TSV', icon: 'export', run: () => exportRows('tsv') },
    { label: 'SDF, with 3D where there is any', icon: 'export', run: () => exportRows('sdf') },
    { sep: true },
    { label: 'Export…', icon: 'settings', run: exportDialog },
  ]);
}

/* ------------------------------------------------------- view commands */

function tidyWindows() { Windows.tidy($('#desk')); }

function resetLayout() {
  Windows.reset($('#desk'));
  Desk.setLayout('grid');
  document.documentElement.style.removeProperty('--rail-w');
  Desk.resizeAll();
}

function colourMenu() {
  const host = $('#deskbar');
  const r = host.getBoundingClientRect();
  const choices = [['score', 'Score'], ['front', 'Pareto front'],
    ['origin', 'Where it came from'],
    ...S.profile.map((p) => [p.key, p.label])];
  UI.popupMenu(r.left + 180, r.bottom + 4, choices.map(([key, label]) => ({
    label,
    run: () => { Charts.colourAll(key); },
  })));
}


/* ------------------------------------------------------------ actions */

/* Everything the menu bar can do, in one place. The bar itself knows nothing
   about the application beyond this object. */
function actions() {
  return {
    /* bench */
    benchNew: () => Session.fresh(),
    benchOpen: () => Session.open(),
    benchSave: () => Session.save(),
    benchSaveAs: () => Session.saveAs(),
    benchRestore: () => Session.restore(),
    hasAutosave: () => Session.hasAutosave(),

    /* export */
    exportRows: (fmt) => exportRows(fmt),
    exportDialog,
    exportMenu,
    exportProfile: () => download(JSON.stringify({ scoring: S.model, profile: S.profile }, null, 2),
      'edgeworth-profile.json', 'application/json'),

    /* design */
    run: () => run(),
    stop: () => { S.worker.postMessage({ cmd: 'stop' }); },
    overlaySelection: () => overlaySelection(),
    dockSelection: () => dockSelection(),
    summarise: () => Summary.open(),
    hasSelection: () => !!(S.selection && S.selection.size),
    rescore: () => rescore(),
    clear: () => { S.results = []; S.selected = null; renderAll(); },
    isRunning: () => !!S.running,
    hasHits: () => S.results.length > 0,
    addProperty: () => { buildPropDialog(); $('#dlgProp').showModal(); },
    resetProfile: () => {
      S.profile = [];
      buildProfile('oral');
      save();
      if (S.results.length) rescore();
      toast('Profile back to the five basics.');
    },
    importProfile: () => $('#profileFile').click(),
    runSettings: () => { buildSettings(); $('#dlgSettings').showModal(); },
    presets: () => Object.entries(Objectives.PRESETS).map(([name, p]) => ({ name, label: p.label })),
    presetIs: (name) => S.preset === name,
    usePreset: (name) => { buildProfile(name); save(); if (S.results.length) rescore(); },
    patterns: () => Object.keys(S.patterns || {}),
    usePattern: (name) => loadPattern(name),

    /* models */
    models: () => Models.list().map((m) => ({
      name: m.name,
      task: m.task,
      on: !!m.on,
      headline: m.task === 'classification' ? fmt(m.stats.auc, 2) : fmt(m.stats.q2, 2),
    })),
    modelNew: () => Models.buildDialog(),
    modelLoad: () => Models.openFile(),
    modelSave: () => Models.saveFile(),
    modelRemove: () => Models.removeDialog(),
    modelToggle: (name) => Models.toggle(name),
    modelReport: () => Models.reportDialog(),

    /* views */
    addChart: (kind) => {
      if (kind === 'histogram') Charts.open('histogram', { x: 'score' });
      else if (kind === 'box') Charts.open('box', { x: 'clogp', split: 'front' });
      else if (kind === 'model') Charts.open('model');
      else Charts.open(kind);
    },
    addPanel: (kind) => openWindow(kind),
    addTable: () => openTablePane(),
    deskLayout: (mode) => Desk.setLayout(mode),
    deskLayoutIs: (mode) => Desk.currentLayout() === mode,
    tidy: tidyWindows,
    resetLayout,
    colourMenu,
    cycleTheme: () => {
      const order = ['system', 'clock', 'light', 'dark'];
      const next = order[(order.indexOf(S.theme) + 1) % order.length];
      applyTheme(next);
      toast(`Theme: ${next === 'clock' ? 'by the time of day' : next}`);
    },
    hasSelection: () => !!(S.selection && S.selection.size),
    clearSelection: () => applySelection([], 'replace'),
    keepSelection: () => { S.onlySelected = !S.onlySelected; afterSelection(); },
  };
}

/* -------------------------------------------------------------- bench */

/* What goes in a bench file. The hits carry their 3D where they have any, so
   an overlay or a docked pose is still there when the file is reopened — that
   is the expensive part of a session and the part worth keeping. */
function benchSnapshot(opts) {
  save();                       /* refresh S.settings from the live inputs */
  const pool = poolFromText();
  const heavy = !opts.autosave;
  return {
    bench: Session.fileName() || '',
    query: $('#query').value,
    use3d: $('#use3d').checked,
    useNovelty: $('#useNovelty').checked,
    strategy: S.strategy,
    settings: S.settings,
    transforms: S.transforms,
    pools: { caps: pool.caps, linkers: pool.linkers, source: S.pools.source },
    scoring: S.model,
    expression: ($('#expression') || {}).value || '',
    preset: S.preset || null,
    profile: S.profile,
    patterns: S.patterns,
    queryMolblock: S.queryMolblock,
    queryInfo: S.queryInfo,
    results: S.results.map((c) => ({
      smiles: c.smiles,
      props: c.props,
      score: c.score,
      rank: c.rank,
      front: c.front,
      ok: c.ok,
      pending: c.pending,
      parent: c.parent,
      op: c.op,
      molblock: c.molblock || null,
      dockPose: c.dockPose || null,
      dockScore: c.dockScore,
      ligandEff: c.ligandEff,
      dockModes: c.dockModes || null,
      points: c.points || null,
    })),
    selection: [...(S.selection || [])],
    onlySelected: S.onlySelected,
    sort: S.sort,
    tableMode: S.tableMode,
    receptor: S.receptor ? {
      name: S.receptor.name,
      site: S.receptor.site ? { resName: S.receptor.site.resName } : null,
      ligandPdb: heavy ? S.receptor.ligandPdb : null,
      box: S.receptor.box,
      residues: S.receptor.residues,
      atoms: S.receptor.atoms,
      pdbqt: heavy ? S.receptor.pdbqt : null,
      pdb: heavy ? S.receptor.pdb : null,
    } : null,
    models: Models.serialise(),
    views: {
      charts: Charts.describe(),
      panels: Viewers.describe(),
      table: !!Desk.get('hits'),
      layout: Desk.currentLayout(),
      geometry: Windows.save($('#desk')),
      order: Desk.order(),
      rail: document.documentElement.style.getPropertyValue('--rail-w'),
    },
    theme: S.theme,
  };
}

function benchApply(d) {
  /* inputs and search space */
  if (typeof d.query === 'string') $('#query').value = d.query;
  $('#use3d').checked = !!d.use3d;
  $('#useNovelty').checked = d.useNovelty !== false;
  S.strategy = d.strategy || S.strategy;
  S.settings = d.settings || {};
  S.transforms = d.transforms || S.transforms;
  buildStrategies();
  buildStratOptions();
  if (d.pools) {
    S.pools = { caps: d.pools.caps, linkers: d.pools.linkers, source: d.pools.source || 'bench' };
    if (d.pools.caps) $('#capsText').value = d.pools.caps.join('\n');
    if (d.pools.linkers) $('#linkersText').value = d.pools.linkers.join('\n');
    renderPool();
  }

  /* profile */
  S.model = d.scoring || S.model;
  S.preset = d.preset || null;
  if (d.expression && $('#expression')) $('#expression').value = d.expression;
  if (Array.isArray(d.profile) && d.profile.length) S.profile = d.profile;
  S.patterns = d.patterns || S.patterns;
  buildModes();
  renderPatterns();
  renderCurves();

  /* models come back before the hits, so predictions have somewhere to live */
  Models.load(d.models || []);

  /* hits */
  S.queryMolblock = d.queryMolblock || null;
  S.queryInfo = d.queryInfo || null;
  S.results = (d.results || []).map((c) => Object.assign({ props: {} }, c));
  S.selection = new Set(d.selection || []);
  S.onlySelected = !!d.onlySelected;
  S.sort = d.sort || S.sort;
  S.tableMode = d.tableMode || 'table';
  if (S.queryMolblock && S.worker) S.worker.postMessage({ cmd: 'reference', molblock: S.queryMolblock });

  /* receptor */
  S.receptor = d.receptor && d.receptor.pdbqt ? d.receptor : null;
  if (d.receptor) {
    $('#receptorInfo').innerHTML = S.receptor
      ? `<b>${d.receptor.name}</b> · ${d.receptor.residues || '?'} residues`
        + `${d.receptor.site ? ` · site ${d.receptor.site.resName}` : ''}`
      : `<b>${d.receptor.name}</b> — the prepared receptor was not saved with this bench;`
        + ' prepare it again to dock.';
  }
  $('#btnDockTop').disabled = !S.receptor || !S.results.length;

  /* views: one desk, so one geometry, one layout and one order */
  const v = d.views || {};
  const rail = v.rail || (v.sizes && v.sizes.rail);
  if (rail) document.documentElement.style.setProperty('--rail-w', rail);
  Windows.load($('#desk'), v.geometry || v.chartGeometry);
  Charts.restore(v.charts);
  restorePanels(v.panels || []);
  if (v.table === false) Desk.close('hits'); else openTablePane();
  Desk.applyOrder(v.order);
  Desk.setLayout(v.layout || v.chartLayout || 'grid');

  if (d.theme) applyTheme(d.theme, true);
  renderQueryCard();
  renderAll();
  if (S.results.length) toast(`${S.results.length.toLocaleString()} hits restored.`);
}

/* Reopen the structure panels and put back what they were showing, taking the
   geometry from the restored hits. */
function restorePanels(list) {
  Viewers.closeAll();
  const byKey = new Map();
  for (const c of S.results) {
    byKey.set(`overlay:${c.smiles}`, c);
    byKey.set(`pose:${c.smiles}`, c);
  }
  for (const spec of list) {
    const win = Viewers.open(spec.kind);
    win.style = spec.style || win.style;
    win.showHs = !!spec.showHs;
    win.showFeat = !!spec.showFeat;
    if (spec.kind === 'overlay' && S.queryMolblock) seedReferences(win);
    if (spec.kind === 'poses' && S.receptor) seedReferences(win);
    for (const item of spec.items || []) {
      if (item.role !== 'hit') continue;
      const c = byKey.get(item.key);
      if (c) addHitToPanel(win, spec.kind, c);
    }
    Viewers.draw(win);
  }
}

/* A pose is only meaningful against the reference it was aligned to. If the
   3D query has moved on since, the old pose sits in a coordinate space of its
   own, which is what makes two structures look like they are in different
   rooms. Rather than draw that, the hit goes back through the overlay for the
   reference that is live now. */
function poseIsStale(c) {
  return !!c.molblock && !!S.refId && !!c.refId && c.refId !== S.refId;
}

/* The one place that turns a hit into a panel item, shared by the row buttons
   and by reopening a bench. */
function addHitToPanel(win, kind, c) {
  if (kind === 'poses') {
    if (!c.dockPose) return false;
    Viewers.add(win, {
      key: `pose:${c.smiles}`,
      role: 'hit',
      label: `#${c.rank}`,
      sub: `dock ${fmt(c.props.dock !== undefined ? c.props.dock : c.dockScore, 2)}`,
      data: c.dockPose,
      format: 'pdb',
    });
    return true;
  }
  if (!c.molblock || poseIsStale(c)) return false;
  Viewers.add(win, {
    key: `overlay:${c.smiles}`,
    role: 'hit',
    label: `#${c.rank}`,
    sub: `shape ${fmt(c.props.shape, 3)}`,
    data: c.molblock,
    format: 'sdf',
    points: c.points || null,
  });
  return true;
}

function benchFresh() {
  S.results = [];
  S.selected = null;
  S.selection = new Set();
  S.onlySelected = false;
  S.queryMolblock = null;
  S.queryInfo = null;
  Viewers.closeAll();
  Charts.restore([]);
  Models.load([]);
  $('#query').value = '';
  renderQueryCard();
  renderAll();
}

function wireSession() {
  Session.init({
    snapshot: benchSnapshot,
    apply: benchApply,
    fresh: benchFresh,
    hasWork: () => S.results.length > 0,
    isBusy: () => S.running || S.docking,
    toast,
    download,
    onName: (n) => {
      document.title = n ? `${n} — Edgeworth` : 'Edgeworth — multi-objective molecular design';
    },
  });
}

/* -------------------------------------------------------------- models */

function wireModels() {
  Models.init({
    rdkit: () => S.rdkit,
    ready: () => S.ready,
    toast,
    download,
    labels: () => Chem.PROPERTY_LABELS,
    train: (job) => S.worker.postMessage({ cmd: 'train', job }),
    /* a model's first curve is a suggestion, not an imposition: it only
       applies if the property is not already in the profile */
    suggestCurve: (key, curve) => {
      const at = S.profile.find((p) => p.key === key);
      if (at) return;
      const spec = Objectives.buildProfile([key], null, Chem.PROPERTY_LABELS)[0];
      Object.assign(spec, curve, { use: true, weight: 1 });
      S.profile = S.profile.concat([spec]);
      renderCurves();
    },
    dropProperty: (key) => {
      S.profile = S.profile.filter((p) => p.key !== key);
      S.results.forEach((c) => { delete c.props[key]; });
      renderCurves();
      renderAll();
    },
    onChange: () => {
      pushModels();
      save();
      Session.touch();
      renderCurves();
      renderAll();
    },
    plot: (name) => {
      Charts.open('model', { model: name });
      toast('Model fit plotted. Zoom and select in it like any other chart.');
    },
  });
}

/* Tell the worker which models are live, then bring the hits on screen up to
   date so a new model's column appears without another design run. */
function pushModels() {
  if (!S.worker) return;
  const live = Models.list().map((m) => Object.assign({}, m, { on: !!m.on }));
  S.worker.postMessage({ cmd: 'models', models: live });
  if (S.results.length && live.some((m) => m.on)) {
    S.worker.postMessage({
      cmd: 'predict',
      candidates: S.results.map((c) => ({ smiles: c.smiles })),
    });
  }
}

function onPredicted(rows) {
  const byS = new Map(S.results.map((c) => [c.smiles, c]));
  for (const r of rows) {
    const c = byS.get(r.smiles);
    if (!c) continue;
    Object.assign(c.props, r.props);
    c.outside = r.outside || null;
  }
  rescore();
}

/* ---------------------------------------------------------- the table */

/* The hits are a pane like any other: same frame, same menu, same place in
   the layout. Its body is the markup the page already had, moved in. */
function openTablePane() {
  if (Desk.get('hits')) { Desk.focus(Desk.get('hits')); return; }
  const pane = Desk.add({
    id: 'hits',
    kind: 'table',
    icon: () => (S.tableMode === 'series' ? 'series' : 'table'),
    title: () => 'Hits',
    subtitle: () => tableCount(),
    menu: () => [
      { label: 'One row per hit', radio: () => S.tableMode !== 'series',
        run: () => { S.tableMode = 'table'; Desk.refresh('hits'); renderAll(); } },
      { label: 'Grouped into series', radio: () => S.tableMode === 'series',
        run: () => { S.tableMode = 'series'; Desk.refresh('hits'); renderAll(); } },
      { sep: true },
      { label: 'Export the hits…', icon: 'export', enabled: () => S.results.length > 0,
        run: exportDialog },
      { label: 'Clear the selection', icon: 'close',
        enabled: () => !!(S.selection && S.selection.size),
        run: () => applySelection([], 'replace') },
    ],
  });
  pane.body.innerHTML = `<div class="tablescroll" id="tablescroll">
      <div class="empty" id="emptyNote">Nothing yet.<br>
        Give it a starting point, pick a search space and a profile, then press Design.</div>
      <table id="table" hidden><thead id="thead"></thead><tbody id="tbody"></tbody></table>
      <div id="rgroups" hidden></div>
    </div>`;
  return pane;
}

function tableCount() {
  if (!S.results.length) return '';
  const shown = visibleResults().length;
  const sel = S.selection ? S.selection.size : 0;
  return `${shown.toLocaleString()}${shown === S.results.length ? '' : ` of ${S.results.length.toLocaleString()}`}`
    + `${sel ? ` · ${sel.toLocaleString()} selected` : ''}`;
}

/* ------------------------------------------------------------- sets */

/* Three kinds of structure meet in the table and they are not the same thing:
   probes are the compounds you already know are interesting, a library is
   what you are looking through, and designs are what the search made. Each
   row says which it is, and a set brought in from a file keeps whatever
   columns the file carried - a measured logD stays measured rather than being
   quietly replaced by a calculated one. */
const ORIGIN_LABELS = {
  probe: ['probe', 'Brought in as a probe — a reference you already trust'],
  library: ['library', 'From the library you are looking through'],
  design: ['design', 'Made by the search'],
  prior: ['earlier', 'A design from an earlier run, brought back in'],
};

function setsState() {
  S.sets = S.sets || { library: null, prior: null };
  return S.sets;
}

/* Everything in a file that is not the structure column and parses as a
   number becomes a property. They are prefixed so an imported logD can sit
   beside the calculated cLogP without one pretending to be the other. */
function adoptColumns(table, structureCol) {
  const keys = [];
  for (const col of table.columns) {
    if (col === structureCol) continue;
    const vals = table.rows.map((r) => Number(r[col])).filter(Number.isFinite);
    if (vals.length < Math.max(2, table.rows.length * 0.5)) continue;
    const key = `f:${col.replace(/[^A-Za-z0-9_.]/g, '_').slice(0, 24)}`;
    const dp = vals.some((v) => Math.abs(v) < 10 && v % 1 !== 0) ? 2 : 1;
    Chem.PROPERTY_LABELS[key] = [col.slice(0, 12), `${col} (from the file)`, dp, 'mid'];
    keys.push([key, col]);
  }
  return keys;
}

function structureColumnOf(table) {
  const looksLike = (c) => {
    const sample = table.rows.slice(0, 20).map((r) => r[c] || '');
    const hits = sample.filter((v) => /[A-Za-z]/.test(v) && /[cCnNoO=#()[\]]/.test(v) && v.length > 3);
    return hits.length >= Math.max(2, sample.length * 0.6);
  };
  return table.columns.find((c) => /^(smiles|structure|canonical_smiles)$/i.test(c))
    || table.columns.find(looksLike)
    || table.columns[0];
}

async function loadSet(kind, text, name) {
  const table = Models.parseTable(text, name);
  if (!table || !table.rows.length) {
    /* a bare list of SMILES is a perfectly good file and has no header */
    const lines = String(text).split(/\r?\n/).map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    if (!lines.length) { toast('Nothing readable in that file.', true); return; }
    setsState()[kind] = {
      name,
      rows: lines.map((l) => ({ smiles: l.split(/\s+/)[0], props: {} })),
      columns: [],
    };
    renderSets();
    save();
    return;
  }
  const col = structureColumnOf(table);
  const cols = adoptColumns(table, col);
  const rows = [];
  for (const r of table.rows) {
    const smiles = String(r[col] || '').trim();
    if (!smiles) continue;
    const props = {};
    for (const [key, source] of cols) {
      const v = Number(r[source]);
      if (Number.isFinite(v)) props[key] = v;
    }
    rows.push({ smiles, props, name: r.Name || r.name || null });
  }
  if (!rows.length) { toast('No structures in that file.', true); return; }
  setsState()[kind] = { name, rows, columns: cols.map(([, c]) => c) };
  renderSets();
  save();
  toast(`${rows.length} structures from ${name}`
    + `${cols.length ? ` with ${cols.length} column${cols.length > 1 ? 's' : ''}` : ''}.`);
}

function renderSets() {
  const sets = setsState();
  const row = (hostId, kind, label, tip) => {
    const host = $(hostId);
    if (!host) return;
    host.textContent = '';
    const set = sets[kind];
    host.append(el('span', { class: 'nm', 'data-tip': tip }, label));
    host.append(el('span', { class: 'ct' },
      set ? `${set.rows.length} from ${set.name}` : 'none'));
    host.append(UI.iconButton('open', `Open a file of ${label.toLowerCase()}`, {
      onClick: () => pickSetFile(kind),
    }));
    host.append(UI.iconButton('flask', 'Use the bundled example', {
      onClick: () => useExampleSet(kind),
    }));
    if (set) {
      host.append(UI.iconButton('trash', `Clear the ${label.toLowerCase()}`, {
        className: 'danger',
        onClick: () => { sets[kind] = null; renderSets(); save(); },
      }));
    }
  };
  row('#rowLibrary', 'library', 'Library', 'Structures to look through, scored alongside the designs');
  row('#rowPrior', 'prior', 'Earlier designs', 'Designs from a previous run, brought back in for comparison');
  updateEstimate();
}

function pickSetFile(kind) {
  const input = $('#setFile');
  input.value = '';
  input.onchange = async () => {
    const f = input.files[0];
    if (f) await loadSet(kind, await f.text(), f.name);
  };
  input.click();
}

async function useExampleSet(kind) {
  const file = kind === 'library' ? 'example-library.csv' : 'example-designs.csv';
  try {
    const text = await (await fetch(`data/${file}`)).text();
    await loadSet(kind, text, file);
  } catch (err) {
    toast('The example could not be loaded.', true);
  }
}

/* Probes can come from a file too, with their own columns. */
async function loadProbeFile(text, name) {
  const table = Models.parseTable(text, name);
  if (table && table.rows.length && table.columns.length > 1) {
    const col = structureColumnOf(table);
    const cols = adoptColumns(table, col);
    S.probeProps = {};
    const smiles = [];
    for (const r of table.rows) {
      const smi = String(r[col] || '').trim();
      if (!smi) continue;
      smiles.push(smi);
      const props = {};
      for (const [key, source] of cols) {
        const v = Number(r[source]);
        if (Number.isFinite(v)) props[key] = v;
      }
      S.probeProps[smi] = props;
    }
    $('#query').value = smiles.join('\n');
    toast(`${smiles.length} probes from ${name}`
      + `${cols.length ? ` with ${cols.length} column${cols.length > 1 ? 's' : ''}` : ''}.`);
  } else {
    S.probeProps = {};
    $('#query').value = text;
  }
  renderQueryCard();
  save();
}

/* What goes into a run besides what the strategy makes: the probes, the
   library and any earlier designs, each carrying its origin and whatever the
   file said about it. */
function preloadRows() {
  const sets = setsState();
  const out = [];
  const seen = new Set();
  const push = (smiles, origin, props) => {
    const key = String(smiles || '').trim();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ smiles: key, origin, props: props || {} });
  };
  for (const smi of queryLines()) push(smi, 'probe', (S.probeProps || {})[smi]);
  if (sets.library) for (const r of sets.library.rows) push(r.smiles, 'library', r.props);
  if (sets.prior) for (const r of sets.prior.rows) push(r.smiles, 'prior', r.props);
  return out;
}

/* ------------------------------------------------------- how long a run is */

/* Three sizes of run. The knobs underneath are the same ones Settings shows;
   these are the combinations worth having, so the common case is one click
   rather than six sliders. Quality here means how much of the space is
   covered and how much 3D is done, not a different algorithm. */
const EFFORTS = {
  fast: {
    label: 'Fast',
    tip: 'A quick look: a small population, few generations and 3D on the very best only',
    settings: { population: 40, generations: 6, rounds: 2, beam: 12, perParent: 20,
      depth: 1, maxCandidates: 1500, shapeTop: 8, nConfs: 2 },
  },
  medium: {
    label: 'Medium',
    tip: 'The sensible default: enough generations to converge and 3D on the best of each batch',
    settings: { population: 80, generations: 25, rounds: 3, beam: 24, perParent: 40,
      depth: 2, maxCandidates: 4000, shapeTop: 25, nConfs: 3 },
  },
  long: {
    label: 'Thorough',
    tip: 'Leave it running: a large population, many generations and more conformers each',
    settings: { population: 160, generations: 80, rounds: 5, beam: 48, perParent: 80,
      depth: 3, maxCandidates: 12000, shapeTop: 60, nConfs: 6 },
  },
};

function applyEffort(name) {
  const effort = EFFORTS[name];
  if (!effort) return;
  S.effort = name;
  Object.assign(S.settings, effort.settings);
  buildEffort();
  buildSettings();
  save();
  updateEstimate();
}

function buildEffort() {
  const host = $('#effortRow');
  if (!host) return;
  host.textContent = '';
  const seg = el('div', { class: 'effort' });
  for (const [id, e] of Object.entries(EFFORTS)) {
    seg.append(el('button', {
      class: S.effort === id ? 'on' : '',
      type: 'button',
      'data-effort': id,
      'data-tip': e.tip,
      onclick: () => applyEffort(id),
    }, e.label));
  }
  host.append(seg);
}

/* How long this will take, before pressing anything.

   The numbers come from the machine this is running on rather than from a
   table: roughly 2,000 cheap properties a second per core-ish, and a shape
   overlay — conformers, alignment, the lot — at about a third of a second
   each. Both are measured once the engine has booted. The answer is rounded
   hard and given as a range, because an estimate pretending to be a
   prediction is worse than no estimate. */
const RATE = { cheap: 2000, shape: 3 };

function candidateCount() {
  const st = S.settings;
  const strategy = S.strategy;
  const seeds = Math.max(1, queryLines().length);
  if (strategy === 'denovo') return (st.population || 80) * (st.generations || 25);
  if (strategy === 'grow') return (st.beam || 24) * (st.perParent || 40) * (st.rounds || 3);
  if (strategy === 'transform') return (st.beam || 24) * 24 * (st.depth || 2);
  if (strategy === 'link') return Math.min(st.maxCandidates || 4000, seeds * seeds * 40);
  if (strategy === 'library') {
    const loaded = setsState().library;
    const typed = ($('#libraryText') || {}).value;
    const n = typed ? typed.split('\n').filter((l) => l.trim()).length
      : (loaded ? loaded.rows.length : 0);
    return n || 0;
  }
  return st.maxCandidates || 4000;
}

/* Scoring is not the whole cost: building the molecules in the first place —
   graph surgery, canonicalisation, dedup — takes longer than scoring them.
   Rather than invent a factor, the page remembers how fast each kind of run
   actually went on this machine and uses that next time. The micro-benchmark
   is only the starting guess, discounted for the construction it does not
   measure. */
const BUILD_FACTOR = 0.25;

function rateKey() {
  const wants3d = S.profile.some((p) => p.use && (p.key === 'shape' || p.key === 'colour'));
  return `${S.strategy}${wants3d ? ':3d' : ''}`;
}

function observedRate() {
  const obs = (S.rates && S.rates.obs) || {};
  return obs[rateKey()] || null;
}

function noteRunRate(scored, seconds) {
  if (!scored || seconds < 2) return;
  S.rates = S.rates || {};
  S.rates.obs = S.rates.obs || {};
  const key = rateKey();
  const now = scored / seconds;
  const was = S.rates.obs[key];
  /* a moving average, so one odd run does not throw the estimate off */
  S.rates.obs[key] = was ? was * 0.6 + now * 0.4 : now;
  try { localStorage.setItem('edgeworth-rates', JSON.stringify(S.rates)); } catch (err) { /* fine */ }
  updateEstimate();
}

function estimateSeconds() {
  const n = candidateCount() + preloadRows().length;
  const wants3d = S.profile.some((p) => p.use && (p.key === 'shape' || p.key === 'colour'));
  const seen = observedRate();
  if (seen) return { seconds: n / seen, n, wants3d, measured: true };
  const cheap = n / ((S.rates && S.rates.cheap ? S.rates.cheap : RATE.cheap) * BUILD_FACTOR);
  let shape = 0;
  if (wants3d) {
    const perBatch = Math.min(S.settings.shapeTop || 25, 200);
    const batches = S.strategy === 'denovo' ? (S.settings.generations || 25)
      : Math.max(1, Math.round(n / 200));
    const rate = S.rates && S.rates.shape ? S.rates.shape : RATE.shape;
    shape = (perBatch * batches) / rate;
  }
  return { seconds: cheap + shape, n, wants3d, measured: false };
}

function sayDuration(secs) {
  if (secs < 25) return 'a few seconds';
  if (secs < 90) return `about ${Math.round(secs / 10) * 10} seconds`;
  if (secs < 3600) {
    const m = secs / 60;
    return m < 10 ? `about ${Math.round(m)} minute${Math.round(m) === 1 ? '' : 's'}`
      : `about ${Math.round(m / 5) * 5} minutes`;
  }
  return 'over an hour';
}

function updateEstimate() {
  const host = $('#runline');
  if (!host || S.running) return;
  const { seconds, n, wants3d, measured } = estimateSeconds();
  if (!n) { host.textContent = 'idle'; return; }
  const bits = [`${n.toLocaleString()} candidates`,
    `${sayDuration(seconds)}${wants3d ? ' with 3D' : ''}${measured ? '' : ', roughly'}`];
  if (seconds > 3600) bits.push('Fast or fewer generations would cut it');
  host.textContent = bits.join(' · ');
}

/* Measure what this machine actually does, once, so the estimate is about
   this laptop rather than about mine. */
function measureRates() {
  if (!S.worker) return;
  if (!S.rates) {
    try { S.rates = JSON.parse(localStorage.getItem('edgeworth-rates') || 'null') || {}; }
    catch (err) { S.rates = {}; }
  }
  S.worker.postMessage({ cmd: 'bench', profile: S.profile, nConfs: S.settings.nConfs || 3 });
}

boot();
