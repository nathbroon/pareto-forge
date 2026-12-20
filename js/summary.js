/* What a selection has in common, and what sets it apart.
 *
 * Picking a cloud of points out of a chart is a question — "what are these?"
 * — and until now the only answer was to read the table row by row. This pane
 * answers it directly: how the selected molecules differ from the rest in
 * every property on the table, how alike they are to each other, where they
 * came from, and a small plot of the two properties that separate them best.
 *
 * Everything here is computed from what is already on the candidates, so it
 * costs nothing to keep open while the selection changes. The 2D plot is
 * enough for the question as asked; the same frame would take a 3D plot, a
 * shape overlay or docking of the group later without changing the shape of
 * the pane.
 */

globalThis.Summary = (() => {
  let api = {};
  let pane = null;
  let host = null;
  let canvas = null;
  let last = null;

  function init(handlers) { api = handlers || {}; }

  const results = () => (api.getResults ? api.getResults() : []);
  const selection = () => (api.getSelection ? api.getSelection() : new Set());
  const profile = () => (api.getProfile ? api.getProfile() : []);
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  const ORIGIN_NAMES = {
    probe: ['probe', 'probes'],
    library: ['from the library', 'from the library'],
    prior: ['earlier design', 'earlier designs'],
    design: ['new design', 'new designs'],
  };
  const originName = (o, n) => {
    const pair = ORIGIN_NAMES[o];
    if (!pair) return o;
    return n === 1 ? pair[0] : pair[1];
  };

  function labelOf(key) {
    if (key === 'score') return 'Score';
    const spec = profile().find((p) => p.key === key);
    if (spec && spec.label) return spec.label;
    const known = Chem.PROPERTY_LABELS && Chem.PROPERTY_LABELS[key];
    /* the table is [short, label, decimals, tier] */
    if (Array.isArray(known)) return known[1] || known[0] || key;
    return known || key;
  }

  function decimalsOf(key) {
    const spec = profile().find((p) => p.key === key);
    if (spec && Number.isFinite(spec.decimals)) return spec.decimals;
    const known = Chem.PROPERTY_LABELS && Chem.PROPERTY_LABELS[key];
    return Array.isArray(known) && Number.isFinite(known[2]) ? known[2] : null;
  }

  function valueOf(c, key) {
    if (key === 'score') return c.score;
    return c.props ? c.props[key] : undefined;
  }

  /* every numeric column anyone has on the table, not just the scored ones:
     the property that marks a group out is often one nobody is scoring */
  function candidateKeys(rows) {
    const keys = new Set(['score']);
    rows.slice(0, 200).forEach((c) => {
      Object.keys(c.props || {}).forEach((k) => {
        if (Number.isFinite(c.props[k])) keys.add(k);
      });
    });
    return [...keys];
  }

  function stat(values) {
    const n = values.length;
    if (!n) return null;
    const mean = values.reduce((a, b) => a + b, 0) / n;
    const varc = n > 1
      ? values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1) : 0;
    return { n, mean, sd: Math.sqrt(varc) };
  }

  /* Standardised difference between the group and everything else, pooled on
     both spreads. It is the plain way of saying "this property is what makes
     them different", and it puts properties on wildly different units — a
     molecular weight and a count of donors — on the same footing. */
  function contrasts(picked, rest) {
    const out = [];
    candidateKeys(picked).forEach((key) => {
      const a = stat(picked.map((c) => valueOf(c, key)).filter(Number.isFinite));
      const b = stat(rest.map((c) => valueOf(c, key)).filter(Number.isFinite));
      if (!a || !b || a.n < 2) return;
      const pooled = Math.sqrt(((a.sd ** 2) + (b.sd ** 2)) / 2) || 0;
      const d = pooled ? (a.mean - b.mean) / pooled : 0;
      out.push({ key, here: a, there: b, d });
    });
    return out.sort((p, q) => Math.abs(q.d) - Math.abs(p.d));
  }

  /* How alike the group is to itself. Sampled, because the pairwise count
     grows as the square and nobody needs four decimal places here. */
  function similarity(picked) {
    if (!window.S || !S.rdkit || picked.length < 2) return null;
    const take = picked.slice(0, 60);
    const fps = [];
    take.forEach((c) => {
      let mol = null;
      try {
        mol = S.rdkit.get_mol(c.smiles);
        if (mol && mol.is_valid()) fps.push(mol.get_morgan_fp(JSON.stringify({ radius: 2, nBits: 1024 })));
      } catch (err) { /* a structure RDKit will not read adds nothing here */ } finally {
        if (mol) try { mol.delete(); } catch (err) { /* already gone */ }
      }
    });
    if (fps.length < 2) return null;
    const sims = [];
    for (let i = 0; i < fps.length; i += 1) {
      for (let j = i + 1; j < fps.length; j += 1) {
        let both = 0; let either = 0;
        const a = fps[i]; const b = fps[j];
        for (let k = 0; k < a.length; k += 1) {
          const x = a[k] === '1'; const y = b[k] === '1';
          if (x && y) both += 1;
          if (x || y) either += 1;
        }
        sims.push(either ? both / either : 0);
      }
    }
    sims.sort((x, y) => x - y);
    return {
      n: fps.length,
      median: sims[Math.floor(sims.length / 2)],
      max: sims[sims.length - 1],
    };
  }

  function originMix(picked) {
    const counts = {};
    picked.forEach((c) => {
      const o = c.origin || 'design';
      counts[o] = (counts[o] || 0) + 1;
    });
    return Object.entries(counts).sort((a, b) => b[1] - a[1]);
  }

  function fmt(v, key) {
    if (!Number.isFinite(v)) return '—';
    const dp = decimalsOf(key);
    return v.toFixed(dp === null
      ? (Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2) : dp);
  }

  /* A small plot of the two properties that separate the group best, the
     selection filled and everything else faint behind it. */
  function plot(picked, rest, pair) {
    if (!canvas || !pair) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const pad = { l: 44, r: 10, t: 10, b: 28 };
    const xs = []; const ys = [];
    [...picked, ...rest].forEach((c) => {
      const x = valueOf(c, pair[0]); const y = valueOf(c, pair[1]);
      if (Number.isFinite(x) && Number.isFinite(y)) { xs.push(x); ys.push(y); }
    });
    if (!xs.length) return;
    const xlo = Math.min(...xs); const xhi = Math.max(...xs);
    const ylo = Math.min(...ys); const yhi = Math.max(...ys);
    const sx = (v) => pad.l + ((v - xlo) / (xhi - xlo || 1)) * (w - pad.l - pad.r);
    const sy = (v) => h - pad.b - ((v - ylo) / (yhi - ylo || 1)) * (h - pad.t - pad.b);

    g.strokeStyle = css('--line');
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(pad.l, pad.t);
    g.lineTo(pad.l, h - pad.b);
    g.lineTo(w - pad.r, h - pad.b);
    g.stroke();
    g.fillStyle = css('--muted');
    g.font = '10px ui-monospace, monospace';
    g.textAlign = 'left';
    g.fillText(labelOf(pair[0]), pad.l, h - 8);
    g.save();
    g.translate(11, pad.t + 4);
    g.rotate(-Math.PI / 2);
    g.textAlign = 'right';
    g.fillText(labelOf(pair[1]), 0, 0);
    g.restore();

    const dot = (c, r, colour, alpha) => {
      const x = valueOf(c, pair[0]); const y = valueOf(c, pair[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      g.globalAlpha = alpha;
      g.fillStyle = colour;
      g.beginPath();
      g.arc(sx(x), sy(y), r, 0, Math.PI * 2);
      g.fill();
    };
    rest.forEach((c) => dot(c, 1.8, css('--muted-dot'), 0.45));
    picked.forEach((c) => dot(c, 3, css('--sel'), 1));
    g.globalAlpha = 1;
  }

  function render() {
    if (!pane || !host) return;
    const all = results();
    const sel = selection();
    const picked = all.filter((c) => sel.has(c.smiles));
    const rest = all.filter((c) => !sel.has(c.smiles));
    last = { picked: picked.length, total: all.length };
    Desk.refresh(pane.id);

    if (!picked.length) {
      host.innerHTML = '<div class="snote">Select some structures in any view — '
        + 'lasso them on a chart, or shift-drag in the 3D box — and what they '
        + 'have in common appears here.</div>';
      canvas = null;
      return;
    }

    const marks = contrasts(picked, rest).filter((m) => Math.abs(m.d) > 0.2).slice(0, 5);
    const sim = similarity(picked);
    const mix = originMix(picked);
    const pair = marks.length >= 2 ? [marks[0].key, marks[1].key]
      : [marks[0] ? marks[0].key : 'mw', 'score'];

    const rows = marks.map((m) => `<tr>
        <td class="skey">${labelOf(m.key)}</td>
        <td class="snum">${fmt(m.here.mean, m.key)}</td>
        <td class="snum sdim">${fmt(m.there.mean, m.key)}</td>
        <td class="sbar"><i style="width:${Math.min(100, Math.abs(m.d) * 40)}%;
          margin-left:${m.d < 0 ? `${Math.max(0, 50 - Math.min(50, Math.abs(m.d) * 40))}%` : '50%'};
          background:${m.d < 0 ? css('--cool') : css('--accent')}"></i></td>
      </tr>`).join('');

    host.innerHTML = `
      <div class="shead">${picked.length.toLocaleString()} selected
        <span class="sdim">of ${all.length.toLocaleString()}</span></div>
      <div class="sline">${mix.map(([o, n]) => `${n} ${originName(o, n)}`).join(' · ')}</div>
      ${sim ? `<div class="sline">Tanimoto within the group: median
        ${sim.median.toFixed(2)}, closest pair ${sim.max.toFixed(2)}
        <span class="sdim">${sim.n < picked.length ? `(${sim.n} sampled)` : ''}</span></div>` : ''}
      ${marks.length ? `<table class="stable">
        <thead><tr><th>What marks them out</th><th>these</th><th>the rest</th><th></th></tr></thead>
        <tbody>${rows}</tbody></table>`
    : '<div class="sline sdim">Nothing separates them from the rest by much — '
      + 'on these properties they look like the run as a whole.</div>'}
      <div class="splot"><canvas></canvas></div>
      <div class="sline sdim">Filled points are the selection.</div>`;
    canvas = host.querySelector('.splot canvas');
    requestAnimationFrame(() => plot(picked, rest, pair));
  }

  function open() {
    if (pane) {
      Desk.focus(pane.id);
      render();
      return pane;
    }
    pane = Desk.add({
      id: 'summary',
      kind: 'summary',
      icon: () => 'parallel',
      title: () => 'Selection',
      subtitle: () => (last && last.picked
        ? `${last.picked.toLocaleString()} of ${last.total.toLocaleString()}` : 'nothing selected'),
      menu: () => [
        { label: 'Plot these two properties on their own',
          icon: 'scatter',
          enabled: () => !!(last && last.picked),
          run: () => api.plotPair && api.plotPair(currentPair()) },
        { label: 'Overlay the selection in 3D', icon: 'overlay',
          enabled: () => !!(last && last.picked),
          run: () => api.overlaySelection && api.overlaySelection() },
        { label: 'Dock the selection', icon: 'poses',
          enabled: () => !!(last && last.picked),
          run: () => api.dockSelection && api.dockSelection() },
      ],
      onResize: () => render(),
      onClose: () => { pane = null; host = null; canvas = null; },
    });
    pane.body.innerHTML = '<div class="sbody"></div>';
    host = pane.body.querySelector('.sbody');
    render();
    return pane;
  }

  function currentPair() {
    const all = results();
    const sel = selection();
    const picked = all.filter((c) => sel.has(c.smiles));
    const rest = all.filter((c) => !sel.has(c.smiles));
    const marks = contrasts(picked, rest);
    return marks.length >= 2 ? [marks[0].key, marks[1].key] : ['mw', 'clogp'];
  }

  function isOpen() { return !!pane; }

  return { init, open, render, isOpen };
})();
