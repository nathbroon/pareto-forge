/* Dock Lens — runs AutoDock Vina 1.2.3 (Apache-2.0), compiled to WebAssembly by
   the Webina project (Jacob D. Durrant), entirely on the device.
   Copyright (c) 2026 Nathan Brown, Croftware. */

export const ENGINE = 'AutoDock Vina 1.2.3 (WebAssembly)';

/** True when the browser can run the multi-threaded WASM build. */
export function engineReady() {
  return typeof WebAssembly === 'object' && typeof SharedArrayBuffer === 'function'
    && self.crossOriginIsolated !== false;
}

/** Vina draws a 51-character bar; count it to get a percentage. */
export function progressFromLog(line) {
  const stars = (line.match(/\*/g) || []).length;
  return stars ? Math.min(100, Math.round((stars / 51) * 100)) : null;
}

function buildParams(opts) {
  const {
    box, exhaustiveness = 8, numModes = 9, seed = 42,
    cpu = Math.min(4, navigator.hardwareConcurrency || 2),
    scoreOnly = false, localOnly = false,
  } = opts;
  const params = {
    center_x: box.center_x, center_y: box.center_y, center_z: box.center_z,
    size_x: box.size_x, size_y: box.size_y, size_z: box.size_z,
    cpu, seed, exhaustiveness, num_modes: numModes, energy_range: 3,
  };
  if (scoreOnly) { params.score_only = true; delete params.exhaustiveness; }
  if (localOnly) { params.local_only = true; }
  return params;
}

/**
 * Dock one ligand into one receptor.
 *
 * The search runs in a worker so the page keeps drawing and can be stopped
 * part-way. Where a worker cannot be used — an older WebKit that will not nest
 * the engine's own pthread workers, say — it falls back to the main thread,
 * which finishes the job but freezes the page while it does.
 *
 * @returns {{promise: Promise, cancel: function, inWorker: boolean}}
 */
export function dock(opts) {
  const {
    receptorPDBQT, ligandPDBQT, onLog = () => {}, onProgress = () => {},
    timeoutSeconds = 0,
  } = opts;
  const params = buildParams(opts);
  const started = performance.now();

  let worker = null;
  let cancelled = false;
  let settled = false;
  let abort = null;
  let timer = null;

  const promise = new Promise((resolve, reject) => {
    const finish = (fn, v) => {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = null; }
      fn(v);
    };

    /* A search that never comes back is worse than one that fails: the engine
       can abort inside WebAssembly without calling back, and then the queue
       behind it waits for ever. Past the limit the worker is killed and the
       ligand is reported as timed out, so the rest of the queue runs. */
    if (timeoutSeconds > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        if (worker) { try { worker.terminate(); } catch (e) { /* gone */ } worker = null; }
        const e = new Error(`gave up after ${timeoutSeconds}s`);
        e.timedOut = true;
        finish(reject, e);
      }, timeoutSeconds * 1000);
    }
    abort = () => {
      const e = new Error('Search stopped');
      e.cancelled = true;
      finish(reject, e);
    };

    const handleLine = (line) => {
      onLog(line);
      const pct = progressFromLog(line);
      if (pct !== null) onProgress(pct);
    };

    const runOnMainThread = () => {
      onLog('Running in the page itself; it will not redraw until the search ends.');
      mainThreadDock(params, receptorPDBQT, ligandPDBQT, handleLine, started)
        .then((r) => finish(resolve, r), (e) => finish(reject, e));
    };

    try {
      worker = new Worker(new URL('./dock.worker.js', import.meta.url), { type: 'module' });
    } catch (e) {
      runOnMainThread();
      return;
    }

    worker.onmessage = (ev) => {
      const m = ev.data;
      if (m.type === 'log') { handleLine(m.line); return; }
      if (m.type === 'progress') { onProgress(Math.min(100, Math.round((m.stars / 51) * 100))); return; }
      if (m.type === 'done') {
        worker.terminate();
        finish(resolve, { pdbqt: m.pdbqt, stdout: m.stdout, stderr: m.stderr, seconds: m.seconds });
        return;
      }
      if (m.type === 'error') {
        worker.terminate();
        if (m.fatal && !cancelled) { runOnMainThread(); return; }  // worker couldn't start
        finish(reject, new Error(m.message));
      }
    };
    worker.onerror = () => { try { worker.terminate(); } catch (e) { /* ignore */ } if (!cancelled) runOnMainThread(); };
    worker.postMessage({ receptorPDBQT, ligandPDBQT, params });
  });

  return {
    promise,
    inWorker: !!worker,
    cancel() {
      cancelled = true;
      if (timer) { clearTimeout(timer); timer = null; }
      if (worker) { worker.terminate(); worker = null; }
      if (abort) abort();
    },
  };
}

/** The original in-page path, kept as a fallback. */
function mainThreadDock(params, receptorPDBQT, ligandPDBQT, onLine, started) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let fs = null;
    let settled = false;
    const fail = (e) => {
      if (settled) return;
      settled = true;
      reject(e instanceof Error ? e : new Error(String(e || 'The docking engine stopped unexpectedly')));
    };

    import('../engine/vina.1.0.5.js')
      .then((mod) => new mod.default({
        noInitialRun: true,
        locateFile: (p) => 'engine/' + p,
        preRun: [(self_) => {
          self_.FS.writeFile('/receptor.pdbqt', receptorPDBQT);
          self_.FS.writeFile('/ligand.pdbqt', ligandPDBQT);
          fs = self_;
        }],
        print: (t) => { stdout += t + '\n'; onLine(t); },
        printErr: (t) => { stderr += t + '\n'; },
        onExit: () => {
          if (settled) return;
          try {
            const out = params.score_only ? '' : fs.FS.readFile('/ligand_out.pdbqt', { encoding: 'utf8' });
            settled = true;
            resolve({ pdbqt: out, stdout, stderr, seconds: (performance.now() - started) / 1000 });
          } catch (e) {
            fail(new Error('Docking finished but produced no poses. ' + (stderr.trim() || '')));
          }
        },
        onError: fail,
        catchError: fail,
      }))
      .then((m) => m.ready)
      .then((m) => {
        const args = [];
        for (const [k, v] of Object.entries(params)) {
          if (v === false) continue;
          args.push('--' + k);
          if (v !== true) args.push(String(v));
        }
        args.push('--receptor', '/receptor.pdbqt', '--ligand', '/ligand.pdbqt');
        if (!params.score_only) args.push('--out', '/ligand_out.pdbqt');
        m.callMain(args);
      })
      .catch(fail);
  });
}

/** Pull the affinity out of a score-only run. */
export function parseScoreOnly(stdout) {
  const m = stdout.match(/Estimated Free Energy of Binding\s*:\s*(-?\d+\.\d+)/);
  return m ? parseFloat(m[1]) : null;
}
