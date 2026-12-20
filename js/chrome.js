const Chrome = (() => {
  const { icon, iconButton, menuBar, paintIcons } = UI;
/* chrome.js — the page furniture: the menu bar, the tool rows in the rail and
   the three bars over the views, the structures and the table.

   This module only builds controls. The buttons keep the ids the rest of the
   app already uses, so behaviour stays where it was and this file can be read
   as a description of the interface rather than of the logic behind it. */


const $ = (sel) => document.querySelector(sel);

function fill(host, buttons) {
  const el = typeof host === 'string' ? $(host) : host;
  if (!el) return;
  el.textContent = '';
  for (const b of buttons) el.append(b);
}

function sep() {
  return Object.assign(document.createElement('span'), { className: 'div' });
}

function spacer() {
  return Object.assign(document.createElement('span'), { className: 'sp' });
}

function label(text, id) {
  const el = document.createElement('span');
  el.className = 'lbl';
  el.textContent = text;
  if (id) el.id = id;
  return el;
}

/* A row of mutually exclusive icon buttons — the layout pickers. */
function segment(id, opts, onPick) {
  const host = document.createElement('span');
  host.className = 'iseg';
  host.id = id;
  for (const o of opts) {
    const b = iconButton(o.icon, o.label, { onClick: () => onPick(o.value) });
    b.dataset.layout = o.value;
    host.append(b);
  }
  return host;
}

function buildChrome(a) {
  paintIcons(document);

  /* ----------------------------------------------------- the rail */

  fill('#queryTools', [
    iconButton('sketch', 'Draw a structure', { id: 'btnSketch' }),
    iconButton('open', 'Open a file of structures', { id: 'btnQueryFile' }),
    iconButton('flask', 'Use an example', { id: 'btnQueryExample' }),
  ]);

  fill('#poolTools', [
    iconButton('plus', 'Harvest fragments from the library', { id: 'btnHarvest', text: 'Harvest' }),
    iconButton('fresh', 'Go back to the built-in fragment set', { id: 'btnPoolReset', text: 'Built-in' }),
  ]);

  fill('#patternTools', [
    iconButton('save', 'Save the profile as it stands', { id: 'btnPatternNew' }),
    iconButton('trash', 'Delete the saved profile', { id: 'btnPatternDelete', className: 'danger' }),
  ]);

  fill('#profileTools', [
    iconButton('plus', 'Add a property to the profile', { id: 'btnAddProp', text: 'Property' }),
    iconButton('export', 'Export the profile as JSON', { id: 'btnProfileSave' }),
    iconButton('open', 'Import a profile', { id: 'btnProfileLoad' }),
  ]);

  fill('#modelTools', [
    iconButton('model', 'Train a model on measured data', { id: 'btnModelNew', text: 'Build a model' }),
    iconButton('open', 'Open a model saved earlier', { id: 'btnModelLoad' }),
  ]);

  fill('#runTools', [
    iconButton('design', 'Start the design run', {
      id: 'btnRun', text: 'Design', className: 'primary', key: '⌘↵', disabled: true,
    }),
    iconButton('stop', 'Stop the run and keep what it found', { id: 'btnStop', text: 'Stop', className: 'danger' }),
    iconButton('clear', 'Clear the hits', { id: 'btnClear' }),
  ]);
  $('#btnStop').hidden = true;

  fill('#receptorTools', [
    iconButton('target', 'Fetch and prepare this receptor', { id: 'btnReceptor' }),
    iconButton('open', 'Open a PDB or PDBQT file', { id: 'btnReceptorFile' }),
  ]);

  fill('#dockTools', [
    iconButton('poses', 'Dock the top hits', { id: 'btnDockTop', text: 'Dock top hits', disabled: true }),
    iconButton('stop', 'Stop docking', { id: 'btnDockStop', text: 'Stop', className: 'danger' }),
  ]);
  $('#btnDockStop').hidden = true;

  /* ---------------------------------------------------- the desk bar */

  /* One bar over one desk. Adding a pane is a single button with a menu
     behind it, because there are eight kinds and eight icons in a row is a
     wall rather than a choice. */
  fill('#deskbar', [
    iconButton('plus', 'Add a pane', {
      id: 'btnAddPane', text: 'Add', onClick: (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        UI.popupMenu(r.left, r.bottom + 4, [
          { head: true, label: 'Charts' },
          { label: 'Scatter', icon: 'scatter', run: () => a.addChart('scatter') },
          { label: '3D scatter', icon: 'scatter3d', run: () => a.addChart('scatter3d') },
          { label: 'Histogram', icon: 'histogram', run: () => a.addChart('histogram') },
          { label: 'Box and whisker', icon: 'box', run: () => a.addChart('box') },
          { label: 'Profile across objectives', icon: 'parallel', run: () => a.addChart('parallel') },
          { label: 'Model fit', icon: 'modelfit', run: () => a.addChart('model') },
          { sep: true },
          { head: true, label: 'Structures' },
          { label: 'Shape overlay', icon: 'overlay', run: () => a.addPanel('overlay') },
          { label: 'Docked poses', icon: 'poses', run: () => a.addPanel('poses') },
          { sep: true },
          { label: 'Hits table', icon: 'table', run: () => a.addTable() },
        ]);
      },
    }),
    sep(),
    segment('deskLayoutSeg', [
      { icon: 'grid', label: 'Tile in a grid', value: 'grid' },
      { icon: 'rows', label: 'One per row', value: 'rows' },
      { icon: 'cols', label: 'One per column', value: 'cols' },
      { icon: 'tabs', label: 'One at a time', value: 'tabs' },
      { icon: 'free', label: 'Free layout — drag and resize', value: 'free' },
    ], a.deskLayout),
    iconButton('tidy', 'Tidy the free layout', { id: 'btnTidy', key: '⌘J', onClick: () => a.tidy() }),
    spacer(),
    label('', 'selInfo'),
    iconButton('parallel', 'Summarise what is selected', { id: 'btnSelSummary', onClick: () => a.summarise() }),
    iconButton('overlay', 'Overlay the selected structures on the 3D query',
      { id: 'btnSelShape', onClick: () => a.overlaySelection() }),
    iconButton('poses', 'Dock the selected structures',
      { id: 'btnSelDock', onClick: () => a.dockSelection() }),
    iconButton('keep', 'Keep only the selected candidates', { id: 'btnSelOnly' }),
    iconButton('close', 'Clear the selection', { id: 'btnSelClear' }),
  ]);
  ['btnSelOnly', 'btnSelClear', 'btnSelSummary', 'btnSelShape', 'btnSelDock']
    .forEach((id) => { $(`#${id}`).hidden = true; });

  /* ------------------------------------------------ header tools */

  fill('#headTools', [
    iconButton('theme', 'Switch between light and dark', { onClick: a.cycleTheme }),
    iconButton('settings', 'Settings', { id: 'btnSettings' }),
    iconButton('info', 'About Edgeworth', { id: 'btnAbout' }),
  ]);

  /* --------------------------------------------------- menu bar */

  const layoutItems = [
    { label: 'Grid', value: 'grid' }, { label: 'Rows', value: 'rows' },
    { label: 'Columns', value: 'cols' }, { label: 'One at a time', value: 'tabs' },
    { label: 'Free windows', value: 'free' },
  ].map((o) => ({
    label: o.label,
    radio: () => a.deskLayoutIs(o.value),
    run: () => a.deskLayout(o.value),
  }));

  menuBar($('#mbar'), [
    {
      label: 'Bench',
      tip: 'The whole state of the page: seeds, profile, hits, models and windows',
      items: () => [
        { label: 'New bench', icon: 'fresh', run: a.benchNew },
        { label: 'Open bench…', icon: 'open', key: '⌘O', run: a.benchOpen },
        { label: 'Save bench', icon: 'save', key: '⌘S', run: a.benchSave },
        { label: 'Save bench as…', icon: 'save', run: a.benchSaveAs },
        { sep: true },
        { label: 'Restore the last autosave', icon: 'fresh', enabled: a.hasAutosave, run: a.benchRestore },
        { sep: true },
        { head: true, label: 'Export' },
        { label: 'Hits as CSV', icon: 'export', enabled: a.hasHits, run: () => a.exportRows('csv') },
        { label: 'Hits as TSV', icon: 'export', enabled: a.hasHits, run: () => a.exportRows('tsv') },
        { label: 'Hits as SDF', icon: 'export', enabled: a.hasHits, run: () => a.exportRows('sdf') },
        { label: 'Export…', icon: 'export', enabled: a.hasHits, run: a.exportDialog },
        { sep: true },
        { label: 'Profile as JSON', icon: 'profile', run: a.exportProfile },
      ],
    },
    {
      label: 'Design',
      tip: 'The search itself',
      items: () => [
        { label: 'Run the design', icon: 'design', key: '⌘↵', enabled: () => !a.isRunning(), run: a.run },
        { label: 'Stop', icon: 'stop', enabled: a.isRunning, run: a.stop },
        { label: 'Score again with this profile', icon: 'profile', enabled: a.hasHits, run: a.rescore },
        { label: 'Clear the hits', icon: 'clear', enabled: a.hasHits, run: a.clear },
        { sep: true },
        { head: true, label: 'Profile' },
        { label: 'Add a property…', icon: 'plus', run: a.addProperty },
        { label: 'Back to the five basics', icon: 'fresh', run: a.resetProfile },
        { label: 'Import a profile…', icon: 'open', run: a.importProfile },
        { sep: true },
        { head: true, label: 'Presets' },
        ...a.presets().map((p) => ({ label: p.label, radio: () => a.presetIs(p.name), run: () => a.usePreset(p.name) })),
        ...(a.patterns().length ? [{ sep: true }, { head: true, label: 'Saved profiles' }] : []),
        ...a.patterns().map((n) => ({ label: n, icon: 'profile', run: () => a.usePattern(n) })),
        { sep: true },
        { label: 'Run settings…', icon: 'settings', run: a.runSettings },
      ],
    },
    {
      label: 'Models',
      tip: 'Models trained here on your own data',
      items: () => [
        { label: 'Build a model…', icon: 'model', run: a.modelNew },
        { label: 'Open a model…', icon: 'open', run: a.modelLoad },
        ...(a.models().length ? [{ sep: true }, { head: true, label: 'Trained' }] : []),
        ...a.models().map((m) => ({
          label: `${m.name} — ${m.task === 'classification' ? 'AUC' : 'Q²'} ${m.headline}`,
          check: () => m.on,
          keepOpen: true,
          run: () => a.modelToggle(m.name),
        })),
        ...(a.models().length ? [
          { sep: true },
          { label: 'Model report…', icon: 'modelfit', run: a.modelReport },
          { label: 'Add a model fit plot', icon: 'modelfit', run: () => a.addChart('model') },
          { label: 'Save a model…', icon: 'save', run: a.modelSave },
          { label: 'Remove a model…', icon: 'trash', run: a.modelRemove },
        ] : []),
      ],
    },
    {
      label: 'Views',
      tip: 'Panes on the desk and how they are arranged',
      items: () => [
        { head: true, label: 'Add a pane' },
        { label: 'Scatter', icon: 'scatter', run: () => a.addChart('scatter') },
        { label: '3D scatter', icon: 'scatter3d', run: () => a.addChart('scatter3d') },
        { label: 'Histogram', icon: 'histogram', run: () => a.addChart('histogram') },
        { label: 'Box and whisker', icon: 'box', run: () => a.addChart('box') },
        { label: 'Profile across objectives', icon: 'parallel', run: () => a.addChart('parallel') },
        { label: 'Model fit', icon: 'modelfit', run: () => a.addChart('model') },
        { label: 'Shape overlay', icon: 'overlay', run: () => a.addPanel('overlay') },
        { label: 'Docked poses', icon: 'poses', run: () => a.addPanel('poses') },
        { label: 'Hits table', icon: 'table', run: () => a.addTable() },
        { sep: true },
        { head: true, label: 'Layout' },
        ...layoutItems,
        { sep: true },
        { label: 'Tidy the free windows', icon: 'tidy', key: '⌘J', run: () => a.tidy() },
        { label: 'Reset the layout', icon: 'fresh', run: a.resetLayout },
        { sep: true },
        { label: 'Colour the charts by…', icon: 'palette', run: a.colourMenu },
        { label: 'Clear the selection', icon: 'close', enabled: a.hasSelection, run: a.clearSelection },
        { label: 'Keep only the selection', icon: 'keep', enabled: a.hasSelection, run: a.keepSelection },
      ],
    },
  ]);
}

/* The layout pickers show which mode is live. */
function markLayout(id, mode) {
  for (const b of document.querySelectorAll(`#${id} .ibtn`)) {
    b.classList.toggle('on', b.dataset.layout === mode);
  }
}


  return { buildChrome, markLayout };
})();
globalThis.Chrome = Chrome;
