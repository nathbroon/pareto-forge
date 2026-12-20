/* models.js — building models on the page: the data import, the dialog that
   sets a run up, the registry of what has been trained, and the report.

   The mathematics is in qsar.js and the training itself happens in the design
   worker, which already has RDKit and the descriptor code loaded. This file is
   the part a person touches. */

const Models = (() => {
  let api = {};
  const store = [];          /* trained models, in the order they were made */
  const reports = new Map(); /* name -> the full report from training */
  let pending = null;        /* the import waiting in the build dialog */

  function init(hooks) { api = hooks || {}; }

  const $ = (sel) => document.querySelector(sel);
  const list = () => store;
  const report = (name) => reports.get(name) || null;
  const get = (name) => store.find((m) => m.name === name) || null;
  const fmt = (v, dp) => (v === null || v === undefined || Number.isNaN(v) ? '—' : Number(v).toFixed(dp === undefined ? 2 : dp));

  /* --------------------------------------------------------- the data */

  /* A table out of CSV, TSV or SDF. Delimiters are sniffed rather than asked
     about, because a file that opens without a conversation is one fewer
     thing in the way. */
  function parseTable(text, filename) {
    if (/\$\$\$\$/.test(text) || /\n\s*M  END/.test(text)) return parseSdf(text);
    /* files often open with a note about where they came from; a line that
       starts with # is a comment, not the header */
    const lines = text.split(/\r?\n/)
      .filter((l) => l.trim().length && !l.trim().startsWith('#'));
    if (!lines.length) return null;
    const counts = [[',', 0], ['\t', 0], [';', 0]].map(([d]) => [d, (lines[0].match(new RegExp(`\\${d}`, 'g')) || []).length]);
    const sep = counts.sort((a, b) => b[1] - a[1])[0][1] ? counts[0][0] : /\s+/;
    const cut = (line) => (sep === /\s+/
      ? line.trim().split(/\s+/)
      : splitCsv(line, sep));
    const head = cut(lines[0]).map((h) => h.trim().replace(/^"|"$/g, ''));
    const rows = [];
    for (let i = 1; i < lines.length; i++) {
      const cells = cut(lines[i]);
      if (!cells.length) continue;
      const row = {};
      head.forEach((h, j) => { row[h] = (cells[j] === undefined ? '' : String(cells[j]).trim().replace(/^"|"$/g, '')); });
      rows.push(row);
    }
    return { columns: head, rows, source: filename };
  }

  function splitCsv(line, sep) {
    const out = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (quoted && line[i + 1] === '"') { cur += '"'; i += 1; } else quoted = !quoted;
      } else if (ch === sep && !quoted) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    return out;
  }

  /* An SD file: the structure comes from the molblock, the endpoint from the
     data tags. */
  function parseSdf(text) {
    if (!api.rdkit()) return null;
    const records = text.split(/\$\$\$\$\s*/).filter((r) => r.trim().length);
    const rows = [];
    const columns = new Set(['SMILES']);
    for (const rec of records) {
      const end = rec.indexOf('M  END');
      if (end < 0) continue;
      const molblock = rec.slice(0, end + 6);
      let smiles = null;
      let mol = null;
      try {
        mol = api.rdkit().get_mol(molblock);
        if (mol && mol.is_valid()) smiles = mol.get_smiles();
      } catch (err) { smiles = null; } finally { if (mol) mol.delete(); }
      if (!smiles) continue;
      const row = { SMILES: smiles };
      const tags = rec.slice(end + 6);
      const re = />\s*<([^>]+)>\s*\n([^\n]*)/g;
      let m = re.exec(tags);
      while (m) {
        row[m[1]] = m[2].trim();
        columns.add(m[1]);
        m = re.exec(tags);
      }
      rows.push(row);
    }
    return { columns: [...columns], rows, source: 'SD file' };
  }

  function looksLikeStructure(column, rows) {
    const sample = rows.slice(0, 25).map((r) => r[column] || '');
    const hits = sample.filter((v) => /[A-Za-z]/.test(v) && /[cCnNoO=#()[\]]/.test(v) && v.length > 3).length;
    return hits >= Math.max(3, sample.length * 0.6);
  }

  function numericity(column, rows) {
    const vals = rows.map((r) => Number(r[column])).filter(Number.isFinite);
    return vals.length / Math.max(1, rows.length);
  }

  /* ----------------------------------------------------- build dialog */

  function openFileFor(then) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,.tsv,.txt,.smi,.sdf,.sd';
    input.onchange = async () => {
      const f = input.files[0];
      if (!f) return;
      const table = parseTable(await f.text(), f.name);
      if (!table || !table.rows.length) { api.toast('Nothing readable in that file.', true); return; }
      then(table);
    };
    input.click();
  }

  function buildDialog() {
    if (!api.ready()) { api.toast('The chemistry engine is still starting.', true); return; }
    const dlg = $('#dlgModel');
    dlg.innerHTML = `<h3>Build a model</h3>
      <p class="hint">A file of structures with one measured endpoint. CSV, TSV or SD.</p>
      <div class="btnrow"><button class="btn primary" id="mdlPick">Choose a file…</button>
        <button class="btn" id="mdlCancel">Cancel</button></div>`;
    $('#mdlPick').onclick = () => openFileFor((table) => { pending = table; renderBuild(); });
    $('#mdlCancel').onclick = () => dlg.close();
    dlg.showModal();
  }

  function renderBuild() {
    const dlg = $('#dlgModel');
    const t = pending;
    const structure = t.columns.find((c) => looksLikeStructure(c, t.rows)) || t.columns[0];
    const numeric = t.columns
      .filter((c) => c !== structure)
      .map((c) => [c, numericity(c, t.rows)])
      .sort((a, b) => b[1] - a[1]);
    const endpoint = numeric.length ? numeric[0][0] : t.columns[1];
    const opt = (v, label, on) => `<option value="${v}"${on ? ' selected' : ''}>${label}</option>`;

    dlg.innerHTML = `<h3>Build a model</h3>
      <p class="hint">${t.rows.length.toLocaleString()} rows from ${t.source}.</p>
      <div class="frow"><label>Structures</label>
        <select id="mdlSmiles">${t.columns.map((c) => opt(c, c, c === structure)).join('')}</select></div>
      <div class="frow"><label>Endpoint</label>
        <select id="mdlY">${t.columns.filter((c) => c !== structure).map((c) => opt(c, `${c} — ${Math.round(numericity(c, t.rows) * 100)}% numeric`, c === endpoint)).join('')}</select></div>
      <div class="frow"><label>Name</label>
        <input type="text" id="mdlName" value="${String(endpoint).replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 20) || 'model'}"
          data-tip="Predictions appear in the property list under this name"></div>
      <div class="frow"><label>Kind</label>
        <select id="mdlTask">
          ${opt('regression', 'Regression — predict the value', true)}
          ${opt('classification', 'Classification — predict a class')}
        </select></div>
      <div class="frow" id="mdlCutRow" hidden><label>Active at</label>
        <input type="number" id="mdlCut" step="any" placeholder="leave empty if the column is already 0/1">
        <span class="unit">and above</span></div>
      <div class="frow"><label>Algorithm</label>
        <select id="mdlAlgo">
          ${opt('forest', 'Random forest — the sensible default', true)}
          ${opt('ridge', 'Ridge regression — linear, fast, interpretable')}
          ${opt('knn', 'k nearest neighbours — the similarity baseline')}
        </select></div>
      <div class="frow"><label>Features</label>
        <select id="mdlFeat">
          ${opt('both', 'Descriptors and Morgan fingerprint', true)}
          ${opt('desc', 'Descriptors only')}
          ${opt('fp', 'Fingerprint only')}
        </select></div>
      <div class="frow"><label>Test set</label>
        <select id="mdlSplit">
          ${opt('random', 'Random', true)}
          ${opt('kennard-stone', 'Kennard–Stone — training set spans the space')}
          ${opt('cluster', 'Whole clusters — the hardest test')}
        </select>
        <input type="number" id="mdlFrac" value="25" min="10" max="50" step="5" style="flex:0 0 72px">
        <span class="unit">%</span></div>
      <details id="mdlMore"><summary>Finer control</summary>
        <div class="frow"><label>Trees</label>
          <input type="number" id="mdlTrees" value="150" min="20" max="600" step="10"></div>
        <div class="frow"><label>CV folds</label>
          <input type="number" id="mdlFolds" value="5" min="3" max="10"></div>
        <div class="frow"><label>Scrambles</label>
          <input type="number" id="mdlScram" value="10" min="0" max="50"
            data-tip="Refits on permuted responses: the check that the correlation is real"></div>
        <div class="frow"><label>Seed</label>
          <input type="number" id="mdlSeed" value="42"></div>
        <div class="frow"><label>Duplicates</label>
          <input type="number" id="mdlTol" value="1" step="any"
            data-tip="Repeat measurements further apart than this disagree, and both are dropped">
          <span class="unit">tolerance</span></div>
      </details>
      <div class="bar" id="mdlBar" hidden><i></i></div>
      <div class="runline" id="mdlLine" hidden></div>
      <div class="btnrow">
        <button class="btn primary" id="mdlGo">Train</button>
        <button class="btn" id="mdlBack">Another file…</button>
        <button class="btn" id="mdlCancel">Cancel</button></div>`;

    const taskSel = $('#mdlTask');
    const sync = () => { $('#mdlCutRow').hidden = taskSel.value !== 'classification'; };
    taskSel.onchange = sync;
    sync();
    $('#mdlCancel').onclick = () => dlg.close();
    $('#mdlBack').onclick = () => openFileFor((table) => { pending = table; renderBuild(); });
    $('#mdlGo').onclick = () => start(t);
  }

  function start(t) {
    const smilesCol = $('#mdlSmiles').value;
    const yCol = $('#mdlY').value;
    const name = ($('#mdlName').value || 'model').trim().replace(/[^A-Za-z0-9_.-]/g, '');
    if (!name) { api.toast('Give the model a name.', true); return; }
    if (get(name) && !window.confirm(`Replace the model called ${name}?`)) return;
    const feat = $('#mdlFeat').value;
    const cutText = $('#mdlCut') ? $('#mdlCut').value : '';
    const job = {
      name,
      endpoint: yCol,
      task: $('#mdlTask').value,
      algo: $('#mdlAlgo').value,
      split: $('#mdlSplit').value,
      testFraction: Math.min(0.5, Math.max(0.1, Number($('#mdlFrac').value) / 100)),
      folds: Number($('#mdlFolds').value) || 5,
      nTrees: Number($('#mdlTrees').value) || 150,
      yRandom: Number($('#mdlScram').value) || 0,
      seed: Number($('#mdlSeed').value) || 42,
      duplicateTolerance: Number($('#mdlTol').value),
      threshold: cutText === '' ? null : Number(cutText),
      useDescriptors: feat !== 'fp',
      useFingerprint: feat !== 'desc',
      rows: t.rows.map((r) => ({ smiles: r[smilesCol], y: r[yCol] })).filter((r) => r.smiles),
    };
    $('#mdlBar').hidden = false;
    $('#mdlLine').hidden = false;
    $('#mdlLine').textContent = 'starting…';
    $('#mdlGo').disabled = true;
    api.train(job);
  }

  function onProgress(m) {
    const bar = $('#mdlBar');
    if (!bar) return;
    bar.querySelector('i').style.width = `${Math.round((m.frac || 0) * 100)}%`;
    const line = $('#mdlLine');
    if (line) line.textContent = m.stage;
  }

  function onError(message) {
    const line = $('#mdlLine');
    if (line) { line.textContent = message; line.classList.add('bad'); }
    const go = $('#mdlGo');
    if (go) go.disabled = false;
  }

  /* ------------------------------------------------------ the registry */

  function onTrained(model, rep) {
    const at = store.findIndex((m) => m.name === model.name);
    const entry = Object.assign({}, model, { on: true });
    if (at >= 0) store[at] = entry; else store.push(entry);
    reports.set(model.name, rep);
    registerProperty(entry, rep);
    const dlg = $('#dlgModel');
    if (dlg.open) dlg.close();
    renderList();
    api.onChange();
    reportDialog(model.name);
  }

  /* A model's predictions become a property like any other, so they can be
     plotted, sorted, put in a profile and given a desirability curve. */
  function registerProperty(model, rep) {
    const key = `m:${model.name}`;
    const dir = model.task === 'classification' ? 'hi' : 'mid';
    api.labels()[key] = [model.name, `${model.endpoint || model.name} predicted`
      + ` (${model.algorithm}${model.task === 'classification' ? ', probability' : ''})`,
    model.decimals === undefined ? 2 : model.decimals, dir];
    if (!rep) return;
    /* a sensible first curve: the span the training data covered */
    const obs = (rep.points && rep.points.train ? rep.points.train.map((p) => p.obs) : []).sort((a, b) => a - b);
    if (obs.length > 4) {
      const q = (f) => obs[Math.min(obs.length - 1, Math.max(0, Math.round(f * (obs.length - 1))))];
      api.suggestCurve(key, model.task === 'classification'
        ? { lo_hard: 0, lo_ideal: 0.5, hi_ideal: 1, hi_hard: 1 }
        : { lo_hard: q(0), lo_ideal: q(0.5), hi_ideal: q(1), hi_hard: q(1) });
    }
  }

  function toggle(name) {
    const m = get(name);
    if (!m) return;
    m.on = !m.on;
    renderList();
    api.onChange();
  }

  function remove(name) {
    const at = store.findIndex((m) => m.name === name);
    if (at < 0) return;
    store.splice(at, 1);
    reports.delete(name);
    delete api.labels()[`m:${name}`];
    api.dropProperty(`m:${name}`);
    renderList();
    api.onChange();
  }

  function removeDialog() {
    if (!store.length) return;
    UI.popupMenu(window.innerWidth / 2 - 100, 120, store.map((m) => ({
      label: `Remove ${m.name}`,
      icon: 'trash',
      run: () => remove(m.name),
    })));
  }

  /* The card for each model in the rail: what it predicts, how well, and
     whether it is being used. */
  function renderList() {
    const host = $('#modelList');
    if (!host) return;
    host.textContent = '';
    for (const m of store) {
      const rep = reports.get(m.name);
      const head = rep
        ? (m.task === 'classification'
          ? `AUC ${fmt(rep.external.auc)} · MCC ${fmt(rep.external.mcc)}`
          : `Q²ₑₓₜ ${fmt(rep.external.q2)} · RMSE ${fmt(rep.external.rmse)}`)
        : 'loaded';
      const card = document.createElement('div');
      card.className = 'mcard';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = !!m.on;
      box.dataset.tip = 'Score candidates with this model';
      box.onchange = () => toggle(m.name);
      const text = document.createElement('div');
      text.innerHTML = `<div class="nm">${m.name}</div><div class="sub">${head}</div>`;
      const sp = document.createElement('span');
      sp.className = 'sp';
      card.append(box, text, sp);
      card.append(UI.iconButton('modelfit', `Report for ${m.name}`, { onClick: () => reportDialog(m.name) }));
      card.append(UI.iconButton('trash', `Remove ${m.name}`, { className: 'danger', onClick: () => remove(m.name) }));
      host.append(card);
    }
    const count = $('#modelCount');
    if (count) count.textContent = store.length ? `${store.filter((m) => m.on).length}/${store.length} on` : '';
  }

  /* --------------------------------------------------------- report */

  function reportDialog(name) {
    const which = name || (store.length ? store[store.length - 1].name : null);
    if (!which) { api.toast('No models yet.'); return; }
    const rep = reports.get(which);
    const dlg = $('#dlgModelReport');
    if (!rep) {
      dlg.innerHTML = `<h3>${which}</h3><p class="hint">This model came from a file,
        so the validation report it was built with is not here. Its predictions still
        work; retrain from the data to see the statistics.</p>
        <div class="btnrow"><button class="btn" id="repClose">Close</button></div>`;
      $('#repClose').onclick = () => dlg.close();
      dlg.showModal();
      return;
    }
    const cls = rep.task === 'classification';
    const tile = (v, label, good) => `<div class="stat${good === undefined ? '' : (good ? ' good' : ' bad')}">
      <b>${v}</b><span>${label}</span></div>`;
    const crit = rep.criteria
      ? `<div class="mhead" style="padding-left:0">Acceptability (Golbraikh &amp; Tropsha)</div>
         <div class="mlog">${rep.criteria.checks.map((c) => `${c.pass ? '✓' : '✗'} ${c.label}  —  ${fmt(c.value, 3)}`).join('\n')}</div>`
      : '';
    const scram = rep.scramble && rep.scramble.runs.length
      ? tile(fmt(rep.scramble.mean, 2), cls ? 'scrambled AUC' : 'scrambled Q²',
        cls ? rep.scramble.mean < 0.65 : rep.scramble.mean < 0.3)
      : '';
    dlg.innerHTML = `<h3>${which} <span class="hint" style="font-weight:400">
        ${rep.algorithm}, ${rep.task}, ${rep.n.toLocaleString()} molecules</span></h3>
      <div class="mgrid">
        ${cls
    ? tile(fmt(rep.external.auc), 'AUC (test)', rep.external.auc > 0.7)
      + tile(fmt(rep.external.balanced), 'balanced accuracy')
      + tile(fmt(rep.external.mcc), 'MCC', rep.external.mcc > 0.4)
      + tile(fmt(rep.cv.auc), 'AUC (CV)')
    : tile(fmt(rep.external.q2), 'Q² (test)', rep.external.q2 > 0.5)
      + tile(fmt(rep.cv.q2), 'Q² (CV)', rep.cv.q2 > 0.5)
      + tile(fmt(rep.external.rmse), 'RMSE (test)')
      + tile(fmt(rep.external.mae), 'MAE (test)')}
        ${scram}
        ${tile(`${rep.inDomain}/${rep.nTest}`, 'test set in domain')}
        ${tile(`${rep.nTrain}/${rep.nTest}`, 'train / test')}
      </div>
      ${crit}
      <div class="mhead" style="padding-left:0">What it is using</div>
      <div class="mlog">${rep.importance.length
    ? rep.importance.map((d) => `${d.name.padEnd(10)} ${'█'.repeat(Math.max(1, Math.round(d.value * 24)))} ${fmt(d.value, 2)}`).join('\n')
    : 'The chosen algorithm does not report feature importance.'}</div>
      <div class="mhead" style="padding-left:0">Curation and setup</div>
      <div class="mlog">${rep.log.join('\n')}
${rep.domain.hStar === null ? '' : `Leverage warning limit h* = ${fmt(rep.domain.hStar, 3)}.
`}Similarity to the nearest training molecule must reach ${fmt(rep.domain.similarityCutoff, 2)}
(mean ${fmt(rep.domain.meanNearest, 2)}, sd ${fmt(rep.domain.sdNearest, 2)}).</div>
      <div class="btnrow">
        <button class="btn primary" id="repPlot">Plot it</button>
        <button class="btn" id="repSave">Save the model…</button>
        <button class="btn" id="repClose">Close</button></div>`;
    $('#repClose').onclick = () => dlg.close();
    $('#repSave').onclick = () => saveFile(which);
    $('#repPlot').onclick = () => { dlg.close(); api.plot(which); };
    dlg.showModal();
  }

  /* ------------------------------------------------------- files, bench */

  /* Typed arrays do not survive JSON, so a saved model carries its trees as
     plain arrays. They are the bulk of the file; a hundred trees is a few
     megabytes, which is the price of a model that reopens exactly as trained. */
  function plain(model) {
    const out = JSON.parse(JSON.stringify(model, (k, v) => {
      if (ArrayBuffer.isView(v)) return Array.from(v);
      return v;
    }));
    return out;
  }

  function serialise() { return store.map((m) => Object.assign(plain(m), { on: !!m.on, report: reports.get(m.name) || null })); }

  function load(saved) {
    store.length = 0;
    reports.clear();
    for (const m of saved || []) {
      const rep = m.report || null;
      const entry = Object.assign({}, m);
      delete entry.report;
      store.push(entry);
      if (rep) reports.set(entry.name, rep);
      registerProperty(entry, null);
    }
    renderList();
    api.onChange();
  }

  function saveFile(name) {
    const m = get(name) || store[store.length - 1];
    if (!m) return;
    api.download(JSON.stringify({
      app: 'Edgeworth', kind: 'model', format: 1, model: plain(m), report: reports.get(m.name) || null,
    }), `edgeworth-model-${m.name}.json`, 'application/json');
  }

  function openModelFile() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = async () => {
      const f = input.files[0];
      if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        if (data.kind !== 'model' || !data.model) throw new Error('not a model');
        const entry = Object.assign({}, data.model, { on: true });
        const at = store.findIndex((x) => x.name === entry.name);
        if (at >= 0) store[at] = entry; else store.push(entry);
        if (data.report) reports.set(entry.name, data.report);
        registerProperty(entry, data.report);
        renderList();
        api.onChange();
        api.toast(`Model ${entry.name} is ready.`);
      } catch (err) {
        api.toast('That file is not a model.', true);
      }
    };
    input.click();
  }

  return {
    init,
    list,
    get,
    report,
    reports: () => reports,
    buildDialog,
    reportDialog,
    removeDialog,
    remove,
    toggle,
    renderList,
    serialise,
    load,
    saveFile,
    openFile: openModelFile,
    onTrained,
    onProgress,
    onError,
    parseTable,
  };
})();

globalThis.Models = Models;
