/* Runs Vina off the main thread so the page stays alive — carried over from
   Dock Lens, where the same engine and the same message protocol are used.
   Without this file dock.js falls back to running the search in the page
   itself, which finishes the job but freezes everything until it does.
   Copyright (c) 2026 Nathan Brown, Croftware. */

self.onmessage = async (ev) => {
  const { receptorPDBQT, ligandPDBQT, params } = ev.data;
  const started = Date.now();
  let stdout = '';
  let stderr = '';
  let fs = null;
  let finished = false;

  const done = (msg) => { if (!finished) { finished = true; self.postMessage(msg); } };

  try {
    const mod = await import('../engine/vina.1.0.5.js');
    /* This build is MODULARIZE'd, so the factory already returns a promise for
       the instance: awaiting `.ready` on that promise gives undefined, which
       is what used to send every search back to the main thread. */
    const instance = await new mod.default({
      noInitialRun: true,
      locateFile: (p) => '../engine/' + p,
      preRun: [(self_) => {
        self_.FS.writeFile('/receptor.pdbqt', receptorPDBQT);
        self_.FS.writeFile('/ligand.pdbqt', ligandPDBQT);
        fs = self_;
        // Vina draws its progress bar as a single line of asterisks with no
        // newline until the search ends, so line-buffered output tells us
        // nothing while we wait. Take stdout a character at a time instead.
        let buf = '';
        let stars = 0;
        const out = (code) => {
          if (code === null || code === 10) {
            if (buf) { stdout += buf + '\n'; self.postMessage({ type: 'log', line: buf }); }
            buf = '';
            return;
          }
          const ch = String.fromCharCode(code);
          buf += ch;
          if (ch === '*') {
            stars += 1;
            self.postMessage({ type: 'progress', stars });
          }
        };
        try { self_.FS.init(null, out, out); } catch (e) { /* keep line buffering */ }
      }],
      print: (t) => { stdout += t + '\n'; self.postMessage({ type: 'log', line: t }); },
      printErr: (t) => { stderr += t + '\n'; },
      onExit: () => {
        try {
          const out = params.score_only ? '' : fs.FS.readFile('/ligand_out.pdbqt', { encoding: 'utf8' });
          done({ type: 'done', pdbqt: out, stdout, stderr, seconds: (Date.now() - started) / 1000 });
        } catch (e) {
          done({ type: 'error', message: 'Docking finished but produced no poses. ' + stderr.trim() });
        }
      },
      onAbort: (why) => done({ type: 'error', message: 'The docking engine stopped: ' + why }),
    });
    const m = instance && instance.ready ? await instance.ready : instance;
    if (!m || typeof m.callMain !== 'function') throw new Error('the engine did not start');

    const args = [];
    for (const [k, v] of Object.entries(params)) {
      if (v === false) continue;
      args.push('--' + k);
      if (v !== true) args.push(String(v));
    }
    args.push('--receptor', '/receptor.pdbqt', '--ligand', '/ligand.pdbqt');
    if (!params.score_only) args.push('--out', '/ligand_out.pdbqt');
    m.callMain(args);
  } catch (e) {
    done({ type: 'error', message: (e && e.message) || String(e), fatal: true });
  }
};
