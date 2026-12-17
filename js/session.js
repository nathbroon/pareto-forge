/* session.js — saving and reopening a bench.

   A bench is everything the page is holding: the seeds, the search space and
   its settings, the objective profile, every hit with its properties and any
   3D it has acquired, the models trained in this session, the charts and
   structure panels and where they sit.

   Two routes out. A bench file (.edgeworth.json) is explicit and portable:
   where the browser supports it the file handle is kept, so Save overwrites the
   same file as a desktop application would, and otherwise it downloads. An
   autosave goes to IndexedDB after every run, because a crash or a closed tab
   should not cost an afternoon's work; localStorage is far too small for
   thousands of hits with conformers, so it is not used for this.

   The format carries its own version. Anything unknown is ignored rather than
   rejected, so a bench from an older build still opens. */

const Session = (() => {
  const FORMAT = 2;
  const DB = 'edgeworth';
  const STORE = 'bench';
  const KEY = 'last';

  let api = {};
  let handle = null;        /* FileSystemFileHandle, where the browser has one */
  let name = '';
  let dirty = false;
  let autoTimer = null;
  let hasAuto = false;

  function init(hooks) {
    api = hooks || {};
    probeAutosave();
    window.addEventListener('beforeunload', (e) => {
      if (!dirty || !api.hasWork || !api.hasWork()) return;
      e.preventDefault();
      e.returnValue = '';
    });
  }

  /* --------------------------------------------------------- IndexedDB */

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function put(key, value) {
    const db = await open();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }

  async function get(key) {
    const db = await open();
    const out = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const r = tx.objectStore(STORE).get(key);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    db.close();
    return out;
  }

  async function probeAutosave() {
    try {
      const saved = await get(KEY);
      hasAuto = !!(saved && saved.format);
    } catch (err) { hasAuto = false; }
  }

  function hasAutosave() { return hasAuto; }

  /* Called by the app whenever something worth keeping changed. Writes at most
     once every few seconds, and never while a run is in flight. */
  function touch() {
    dirty = true;
    clearTimeout(autoTimer);
    autoTimer = setTimeout(async () => {
      if (api.isBusy && api.isBusy()) { touch(); return; }
      try {
        await put(KEY, snapshot({ autosave: true }));
        hasAuto = true;
      } catch (err) { /* quota or private browsing: the file route still works */ }
    }, 4000);
  }

  async function restore() {
    let saved = null;
    try { saved = await get(KEY); } catch (err) { saved = null; }
    if (!saved) { api.toast('No autosave found in this browser.', true); return; }
    apply(saved, 'the autosave');
  }

  /* ----------------------------------------------------------- the file */

  function snapshot(opts) {
    const data = api.snapshot ? api.snapshot(opts || {}) : {};
    return Object.assign({
      format: FORMAT,
      app: 'Edgeworth',
      saved: new Date().toISOString(),
    }, data);
  }

  function stamp() {
    return new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  }

  async function saveAs() {
    const text = JSON.stringify(snapshot(), null, 1);
    const suggested = name || `edgeworth-bench-${stamp()}.json`;
    if (window.showSaveFilePicker) {
      try {
        handle = await window.showSaveFilePicker({
          suggestedName: suggested,
          types: [{ description: 'Edgeworth bench', accept: { 'application/json': ['.json'] } }],
        });
        await write(text);
        name = handle.name;
        api.onName(name);
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        /* fall through to a plain download */
      }
    }
    api.download(text, suggested, 'application/json');
    name = suggested;
    api.onName(name);
    dirty = false;
  }

  async function write(text) {
    const w = await handle.createWritable();
    await w.write(text);
    await w.close();
    dirty = false;
    api.toast(`Saved to ${handle.name}.`);
  }

  async function save() {
    if (!handle) { await saveAs(); return; }
    try {
      await write(JSON.stringify(snapshot(), null, 1));
    } catch (err) {
      api.toast('Could not write that file; saving a copy instead.', true);
      handle = null;
      await saveAs();
    }
  }

  async function openBench() {
    if (window.showOpenFilePicker) {
      try {
        const [h] = await window.showOpenFilePicker({
          types: [{ description: 'Edgeworth bench', accept: { 'application/json': ['.json'] } }],
        });
        const file = await h.getFile();
        const data = JSON.parse(await file.text());
        handle = h;
        name = h.name;
        apply(data, h.name);
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = async () => {
      const f = input.files[0];
      if (!f) return;
      try {
        apply(JSON.parse(await f.text()), f.name);
        name = f.name;
      } catch (err) {
        api.toast('That file is not a bench.', true);
      }
    };
    input.click();
  }

  function apply(data, label) {
    if (!data || data.app !== 'Edgeworth') { api.toast('That file is not a bench.', true); return; }
    if (data.format > FORMAT) {
      api.toast('That bench was saved by a newer build; opening it as far as this one understands.');
    }
    api.apply(data);
    dirty = false;
    api.onName(name);
    api.toast(`Opened ${label || 'the bench'}.`);
  }

  function fresh() {
    if (api.hasWork && api.hasWork()
      && !window.confirm('Start a new bench? The hits on screen will be cleared.')) return;
    handle = null;
    name = '';
    api.fresh();
    dirty = false;
    api.onName('');
  }

  function fileName() { return name; }

  return { init, save, saveAs, open: openBench, fresh, restore, hasAutosave, touch, fileName, snapshot };
})();

globalThis.Session = Session;
