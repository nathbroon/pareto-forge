/* Views: the charts, and the selection they share.

   Every chart reads the same hits and writes to the same selection, so
   anything picked in one is picked in all of them and in the table. Four
   kinds, each with the interaction that suits it:

     scatter    two properties; drag to select, shift-drag or the wheel to
                zoom, double-click to go back to the whole set
     histogram  one property; click or drag across bins to select them
     box        one property, split by a second; click a box to take it
     parallel   every scored objective; drag down an axis to brush a range

   A chart never owns the selection - it asks for it and reports changes, so
   the table and the structure panels stay in step.

   Classic script. Copyright (c) 2026 Nathan Brown, Croftware. MIT. */

const CHART_TYPES = {
  scatter: { label: 'Scatter', icon: 'scatter', axes: ['x', 'y', 'colour'] },
  scatter3d: { label: '3D scatter', icon: 'scatter3d', axes: ['x', 'y', 'z', 'colour'] },
  histogram: { label: 'Histogram', icon: 'histogram', axes: ['x', 'colour'] },
  box: { label: 'Box and whisker', icon: 'box', axes: ['props', 'split', 'scale', 'colour'] },
  parallel: { label: 'Profile', icon: 'parallel', axes: ['colour'] },
  model: { label: 'Model fit', icon: 'modelfit', axes: ['model', 'colour'] },
};

/* Bands for a continuous colouring, and the palette a categorical one uses. */
/* the non-property things a chart can be coloured by */
const COLOUR_EXTRAS = [['none', 'one colour'], ['front', 'Pareto front'],
  ['origin', 'where it came from']];

const BAND_COLOURS = ['#4f7fd8', '#45c8bf', '#6fcf88', '#e0a33c', '#e2695f'];
const CATEGORY_COLOURS = ['#e0a33c', '#9b8cf0', '#45c8bf', '#6fcf88', '#e2695f',
  '#5a8dde', '#d2569f', '#c3b53f'];

const Charts = (() => {
  const charts = [];
  let seq = 0;
  let api = {};
  let layout = 'grid';

  /* Charts no longer own a dock: they are panes on the desk, which owns the
     layout, the window behaviour and the frame around each one. */
  function init(handlers) {
    api = handlers || {};
  }

  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const results = () => (api.getResults ? api.getResults() : []);
  const profile = () => (api.getProfile ? api.getProfile() : []);
  const selection = () => (api.getSelection ? api.getSelection() : new Set());
  const specOf = (key) => profile().find((p) => p.key === key) || { key, label: key, decimals: 2 };
  const valueOf = (c, key) => {
    if (key === 'score') return c.score;
    if (key === 'rank') return c.rank;
    if (key === 'front') return (c.front || 0) + 1;
    return c.props[key];
  };
  const labelOf = (key) => {
    if (key === 'score') return 'Score';
    if (key === 'rank') return 'Rank';
    if (key === 'front') return 'Pareto front';
    return specOf(key).label || key;
  };

  function shortOf(key) {
    if (key === 'score') return 'Score';
    if (key === 'rank') return 'Rank';
    if (key === 'front') return 'Front';
    const spec = specOf(key);
    return spec.short || key;
  }

  function keys() {
    const out = ['score'];
    profile().forEach((p) => out.push(p.key));
    out.push('front');
    return out;
  }

  function setLayout(mode) { Desk.setLayout(mode); }

  function currentLayout() { return Desk.currentLayout(); }

  /* ------------------------------------------------------------- panels */

  function open(type, opts) {
    seq += 1;
    const chart = Object.assign({
      id: `c${seq}`,
      type,
      x: 'mw',
      y: 'clogp',
      z: 'tpsa',
      yaw: 0.72,
      pitch: 0.34,
      zoom: 1,
      colour: 'score',
      split: 'none',
      props: null,          // a box chart can show several properties at once
      scale: 'desirability',
      bins: 24,
      view: null,
      brush: null,
      el: null,
      canvas: null,
    }, opts || {});
    if (type === 'histogram') chart.x = chart.x || 'score';
    charts.push(chart);
    build(chart);
    if (api.onCount) api.onCount(charts.length);
    draw(chart);
    return chart;
  }

  function build(chart) {
    const pane = Desk.add({
      id: chart.id,
      kind: 'chart',
      icon: () => CHART_TYPES[chart.type].icon,
      title: () => titleOf(chart),
      subtitle: () => chart.count || '',
      menu: () => menuItems(chart),
      onResize: () => { if (chart.el) draw(chart); },
      onClose: () => {
        const at = charts.indexOf(chart);
        if (at >= 0) charts.splice(at, 1);
        if (api.onCount) api.onCount(charts.length);
      },
    });
    chart.pane = pane;
    chart.el = pane.el;
    pane.body.innerHTML = '<div class="cbody"><canvas></canvas><div class="ctip" hidden></div></div>'
      + '<div class="plegend" hidden></div>';
    chart.canvas = pane.body.querySelector('canvas');
    bindPointer(chart);
  }

  /* What the pane header says. It reads as a sentence about the chart rather
     than as a row of controls, and the controls that used to be there are all
     in the menu behind the icon. */
  function titleOf(chart) {
    if (chart.type === 'scatter') return `${shortOf(chart.x)} × ${shortOf(chart.y)}`;
    if (chart.type === 'scatter3d') {
      return `${shortOf(chart.x)} × ${shortOf(chart.y)} × ${shortOf(chart.z)}`;
    }
    if (chart.type === 'histogram') return shortOf(chart.x);
    if (chart.type === 'box') {
      const list = chart.props && chart.props.length ? chart.props : [chart.x];
      const names = list.map(shortOf);
      return names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', ');
    }
    if (chart.type === 'model') {
      const view = { williams: 'domain', roc: 'ROC', cv: 'cross-validation', all: 'fit' };
      return `${chart.model || 'no model'} · ${view[chart.fitView] || 'held-out set'}`;
    }
    return 'Profile across objectives';
  }

  /* Everything that was a row of dropdowns, as one menu. Each entry changes
     one thing and redraws; nothing is on the pane until you ask for it. */
  function menuItems(chart) {
    /* one line per choice, showing what it is set to now; picking it opens
       the list of values */
    const pick = (which, label, extra) => ({
      label: `${label}: ${(extra || []).reduce((a, [v, l]) => (v === chart[which] ? l : a),
        shortOf(chart[which]))}`,
      icon: 'chevron',
      run: () => {
        const choices = [...(extra || []), ...keys().map((k) => [k, labelOf(k)])];
        UI.popupMenu(lastMenuX, lastMenuY, choices.map(([v, l]) => ({
          label: l,
          radio: () => chart[which] === v,
          run: () => {
            chart[which] = v;
            chart.view = null;
            redrawOne(chart);
          },
        })));
      },
    });
    const common = [
      { label: 'Change the chart kind', icon: CHART_TYPES[chart.type].icon, run: () => typeMenu(chart) },
    ];
    const zoom = [
      { label: 'Back to the whole range', icon: 'zoom', enabled: () => !!(chart.view || chart.brush),
        run: () => { chart.view = null; chart.brush = null; redrawOne(chart); } },
    ];

    if (chart.type === 'scatter') {
      return [...common,
        pick('x', 'Across'),
        pick('y', 'Up'),
        pick('colour', 'Colour', COLOUR_EXTRAS),
        ...zoom];
    }
    if (chart.type === 'scatter3d') {
      return [...common,
        pick('x', 'Across'),
        pick('y', 'Up'),
        pick('z', 'Depth'),
        pick('colour', 'Colour', COLOUR_EXTRAS),
        { label: 'Straighten up', icon: 'zoom',
          run: () => { chart.yaw = 0.72; chart.pitch = 0.34; chart.zoom = 1; redrawOne(chart); } }];
    }
    if (chart.type === 'histogram') {
      return [...common,
        pick('x', 'Showing'),
        pick('colour', 'Colour', COLOUR_EXTRAS),
        { label: `Bins: ${chart.bins}`, icon: 'histogram', keepOpen: true,
          run: () => { chart.bins = chart.bins >= 48 ? 12 : chart.bins + 12; redrawOne(chart); } },
        ...zoom];
    }
    if (chart.type === 'box') {
      const chosen = chart.props && chart.props.length ? chart.props : [chart.x];
      return [...common,
        { label: `Properties: ${chosen.length} shown`, icon: 'box', run: () => propsMenu(chart) },
        { label: `Axis: ${{ desirability: 'desirability', z: 'standardised', raw: 'raw values' }[chart.scale]}`,
          icon: 'chevron',
          run: () => UI.popupMenu(lastMenuX, lastMenuY,
            [['desirability', 'as desirability'], ['z', 'standardised'], ['raw', 'raw values']]
              .map(([v, l]) => ({ label: l, radio: () => chart.scale === v,
                run: () => { chart.scale = v; redrawOne(chart); } }))) },
        pick('split', 'Split', [['none', 'all together'], ['front', 'by Pareto front'],
          ['feasible', 'by filters'], ['quartile', 'by score quartile']]),
        pick('colour', 'Colour', COLOUR_EXTRAS)];
    }
    if (chart.type === 'model') {
      const names = (globalThis.Models ? Models.list() : []).map((m) => m.name);
      return [...common,
        { label: `Model: ${chart.model || 'none yet'}`, icon: 'model', enabled: () => names.length > 0,
          run: () => UI.popupMenu(lastMenuX, lastMenuY, names.map((n) => ({
            label: n, radio: () => chart.model === n,
            run: () => { chart.model = n; redrawOne(chart); } }))) },
        { label: 'View of the fit…', icon: 'modelfit',
          run: () => UI.popupMenu(lastMenuX, lastMenuY,
            [['test', 'held-out set'], ['cv', 'cross-validation'], ['all', 'training and test'],
              ['williams', 'applicability domain'], ['roc', 'ROC curve']].map(([v, l]) => ({
              label: l, radio: () => (chart.fitView || 'test') === v,
              run: () => { chart.fitView = v; redrawOne(chart); } }))) }];
    }
    return [...common,
      pick('colour', 'Colour', COLOUR_EXTRAS),
      ...zoom];
  }

  /* Submenus open where the last menu was, so a chain of choices stays put
     instead of jumping around the screen. */
  let lastMenuX = 120;
  let lastMenuY = 120;
  document.addEventListener('pointerdown', (e) => {
    if (e.target.closest && e.target.closest('.menu, .pico, .pane>header')) {
      lastMenuX = Math.min(e.clientX, window.innerWidth - 240);
      lastMenuY = Math.min(e.clientY, window.innerHeight - 260);
    }
  }, true);

  function typeMenu(chart) {
    UI.popupMenu(lastMenuX, lastMenuY, Object.entries(CHART_TYPES).map(([id, t]) => ({
      label: t.label,
      icon: t.icon,
      radio: () => chart.type === id,
      run: () => { chart.type = id; chart.view = null; redrawOne(chart); },
    })));
  }

  function propsMenu(chart) {
    const chosen = new Set(chart.props && chart.props.length ? chart.props : [chart.x]);
    UI.popupMenu(lastMenuX, lastMenuY, keys().map((k) => ({
      label: labelOf(k),
      check: () => chosen.has(k),
      keepOpen: true,
      run: () => {
        if (chosen.has(k)) chosen.delete(k); else chosen.add(k);
        if (!chosen.size) chosen.add(k);
        chart.props = [...chosen];
        chart.x = chart.props[0];
        redrawOne(chart);
      },
    })));
  }

  function redrawOne(chart) {
    Desk.refresh(chart.id);
    draw(chart);
  }

  function move(chart, by) { Desk.move(chart.id, by); }

  function close(chart) { Desk.close(chart.id); }

  function closeAll() { charts.slice().forEach(close); }

  function redrawAll() {
    charts.forEach((c) => {
      Desk.refresh(c.id);
      draw(c);
    });
  }

  /* --------------------------------------------------------- geometry */

  function sized(chart) {
    const body = chart.el.querySelector('.cbody');
    const cv = chart.canvas;
    const dpr = window.devicePixelRatio || 1;
    const w = body.clientWidth;
    const h = body.clientHeight;
    if (!w || !h) return null;
    cv.width = w * dpr;
    cv.height = h * dpr;
    cv.style.width = `${w}px`;
    cv.style.height = `${h}px`;
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    return { g, w, h };
  }

  function axesFrame(g, w, h, pad, xlo, xhi, ylo, yhi, xLabel, yLabel, yTicksAre, xTicks) {
    g.strokeStyle = css('--line');
    g.fillStyle = css('--dim');
    g.font = '11px system-ui';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(pad.l, pad.t);
    g.lineTo(pad.l, h - pad.b);
    g.lineTo(w - pad.r, h - pad.b);
    g.stroke();
    const fmt = (v) => (Math.abs(v) >= 1000 ? v.toFixed(0)
      : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));
    g.textAlign = 'center';
    /* a box chart's x axis is categorical: its groups are labelled underneath
       and numeric ticks there would be meaningless */
    if (xTicks !== false) {
      for (let i = 0; i <= 4; i += 1) {
        const v = xlo + ((xhi - xlo) * i) / 4;
        const x = pad.l + (i / 4) * (w - pad.l - pad.r);
        g.fillText(fmt(v), x, h - pad.b + 15);
      }
    }
    g.textAlign = 'right';
    for (let i = 0; i <= 4; i += 1) {
      const v = ylo + ((yhi - ylo) * i) / 4;
      const y = h - pad.b - (i / 4) * (h - pad.t - pad.b);
      g.fillText(yTicksAre === 'count' ? v.toFixed(0) : fmt(v), pad.l - 7, y + 3);
    }
    g.fillStyle = css('--ink2');
    g.textAlign = 'center';
    g.fillText(xLabel, (pad.l + w - pad.r) / 2, h - 5);
    if (yLabel) {
      g.save();
      g.translate(12, (pad.t + h - pad.b) / 2);
      g.rotate(-Math.PI / 2);
      g.fillText(yLabel, 0, 0);
      g.restore();
    }
  }

  /* The counts live in the pane's subtitle: small, grey and out of the way of
     the data. */
  function countLine(chart, shown, total) {
    const sel = selection().size;
    chart.count = total
      ? `${shown.toLocaleString()}${shown === total ? '' : ` of ${total.toLocaleString()}`}`
        + `${sel ? ` · ${sel.toLocaleString()} selected` : ''}`
      : '';
    const sub = chart.el && chart.el.querySelector('.psub');
    if (sub) sub.textContent = chart.count;
  }

  function quantile(sorted, q) {
    if (!sorted.length) return NaN;
    const pos = (sorted.length - 1) * q;
    const base = Math.floor(pos);
    const rest = pos - base;
    return sorted[base + 1] !== undefined
      ? sorted[base] + rest * (sorted[base + 1] - sorted[base]) : sorted[base];
  }

  /* A colouring is either categorical (the Pareto front, pass or fail) or
     continuous (any property, or the score), in which case it is cut into five
     bands so a legend can show what the colours mean. */
  function colouring(chart, all) {
    const key = chart.colour;
    if (!key || key === 'none') return null;
    if (key === 'origin') {
      const names = { probe: 'probe', library: 'library', prior: 'earlier design', design: 'new design' };
      const seen = ['probe', 'library', 'prior', 'design']
        .filter((o) => all.some((c) => (c.origin || 'design') === o));
      return {
        kind: 'category',
        label: 'Came from',
        bands: seen.map((o, i) => ({
          name: names[o] || o,
          hex: CATEGORY_COLOURS[i % CATEGORY_COLOURS.length],
          test: (c) => (c.origin || 'design') === o,
        })),
      };
    }
    if (key === 'front') {
      const fronts = [...new Set(all.map((c) => (c.front || 0)))].sort((a, b) => a - b).slice(0, 8);
      return {
        kind: 'category',
        label: 'Pareto front',
        bands: fronts.map((f, i) => ({
          name: `front ${f + 1}`,
          hex: CATEGORY_COLOURS[i % CATEGORY_COLOURS.length],
          test: (c) => (c.front || 0) === f,
        })),
      };
    }
    const vals = all.map((c) => valueOf(c, key)).filter(Number.isFinite).sort((a, b) => a - b);
    if (!vals.length) return null;
    const cuts = [0.2, 0.4, 0.6, 0.8].map((q) => quantile(vals, q));
    const edges = [vals[0], ...cuts, vals[vals.length - 1]];
    const fmt = (v) => (Math.abs(v) >= 100 ? v.toFixed(0)
      : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));
    /* Quantile edges collapse when a property is piled up on one value, and
       two bands reading "1.00-1.00" say nothing: keep the ones that cover a
       real span. */
    const ranges = [];
    for (let i = 0; i < BAND_COLOURS.length; i += 1) {
      const lo = edges[i];
      const hi = edges[i + 1];
      if (lo === hi && ranges.length) {
        /* a pile of identical values at the top: let the band below it own
           them rather than showing "1.00" on its own under "0.97-1.00" */
        ranges[ranges.length - 1].closed = true;
        continue;
      }
      ranges.push({ lo, hi, hex: BAND_COLOURS[i], closed: i === BAND_COLOURS.length - 1 });
    }
    const bands = ranges.map((r) => ({
      lo: r.lo,
      hi: r.hi,
      name: r.lo === r.hi ? fmt(r.lo) : `${fmt(r.lo)}–${fmt(r.hi)}`,
      hex: r.hex,
      test: (c) => {
        const v = valueOf(c, key);
        if (!Number.isFinite(v)) return false;
        return v >= r.lo && (r.closed ? v <= r.hi : v < r.hi);
      },
    }));
    const seen = new Set();
    return {
      kind: 'scale',
      label: labelOf(key),
      bands: bands.filter((b) => (seen.has(b.name) ? false : seen.add(b.name))),
    };
  }

  function bandOf(colouring_, c) {
    if (!colouring_) return null;
    return colouring_.bands.find((b) => b.test(c)) || null;
  }

  /* The legend is HTML under the plot rather than a box drawn on it. Nothing
     is hidden behind it, the plot keeps the full width of the pane, and each
     entry is a button: clicking one selects the candidates in that band, which
     is the thing people were trying to do by lassoing them anyway. */
  function renderLegend(chart, colouring_) {
    const host = chart.el && chart.el.querySelector('.plegend');
    if (!host) return;
    host.textContent = '';
    if (!colouring_ || !colouring_.bands || colouring_.bands.length < 2) {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    host.append(Object.assign(document.createElement('span'),
      { className: 'lkey', textContent: colouring_.label }));
    for (const band of colouring_.bands) {
      const b = document.createElement('button');
      b.type = 'button';
      const sw = document.createElement('i');
      sw.style.background = band.hex;
      b.append(sw, Object.assign(document.createElement('span'), { textContent: band.name }));
      b.dataset.tip = `Select the candidates in ${band.name}`;
      b.onclick = (e) => {
        const rows = (api.getResults ? api.getResults() : []).filter((c) => band.test(c));
        if (api.onSelect) api.onSelect(rows.map((c) => c.smiles), e.shiftKey ? 'add' : 'replace');
      };
      host.append(b);
    }
  }

  function colourFor(chart, c) {
    const key = chart.colour;
    if (key === 'none') return css('--accent');
    if (key === 'front') {
      return ['#e0a33c', '#9b8cf0', '#45c8bf', '#6fcf88', '#7d8b9e'][Math.min(c.front || 0, 4)];
    }
    if (key === 'score') {
      const t = Math.max(0, Math.min(1, c.score));
      return `hsl(${Math.round(20 + t * 130)} 70% 50%)`;
    }
    const spec = specOf(key);
    const v = valueOf(c, key);
    const d = spec.use ? Objectives.desirability(v, spec) : null;
    if (d === null) return css('--neutral');
    return `hsl(${Math.round(20 + d * 130)} 70% 50%)`;
  }

  /* --------------------------------------------------------- the charts */

  function draw(chart) {
    const frame = sized(chart);
    if (!frame) return;
    const { g, w, h } = frame;
    /* each draw path puts its own legend back if it has one */
    renderLegend(chart, null);
    if (chart.type === 'model') { drawModelFit(chart, g, w, h); return; }
    const all = results();
    if (!all.length) {
      g.fillStyle = css('--dim');
      g.font = '13px system-ui';
      g.textAlign = 'center';
      g.fillText('This fills in once a run finishes.', w / 2, h / 2);
      countLine(chart, 0, 0);
      return;
    }
    if (chart.type === 'scatter') drawScatter(chart, g, w, h, all);
    else if (chart.type === 'scatter3d') drawScatter3d(chart, g, w, h, all);
    else if (chart.type === 'histogram') drawHistogram(chart, g, w, h, all);
    else if (chart.type === 'box') drawBox(chart, g, w, h, all);
    else drawParallel(chart, g, w, h, all);
  }


  /* ------------------------------------------------------- model fit */

  /* Observed against predicted for a trained model, with the identity line
     and the held-out set marked out from the training set. The point of the
     plot is the test set: the training points are there to show how much
     better the fit is than the prediction, which is the thing a QSAR report
     is for. */
  function drawModelFit(chart, g, w, h) {
    const names = (globalThis.Models ? Models.list() : []).map((m) => m.name);
    if (!chart.model || !names.includes(chart.model)) chart.model = names[0] || null;
    const rep = chart.model && globalThis.Models ? Models.report(chart.model) : null;
    if (!rep) {
      g.fillStyle = css('--dim');
      g.font = '13px system-ui';
      g.textAlign = 'center';
      g.fillText(names.length ? 'That model has no stored report to plot.'
        : 'Build a model and its fit appears here.', w / 2, h / 2);
      countLine(chart, 0, 0);
      return;
    }
    const mode = chart.fitView || (rep.task === 'classification' ? 'roc' : 'test');
    if (mode === 'roc') { drawRoc(chart, g, w, h, rep); return; }
    if (mode === 'williams') { drawWilliams(chart, g, w, h, rep); return; }

    const sets = [];
    if (mode !== 'test') sets.push({ pts: rep.points.train, colour: css('--muted-dot'), label: 'training' });
    if (mode === 'cv') sets.push({ pts: rep.points.cv, colour: css('--cool'), label: 'cross-validated' });
    sets.push({ pts: rep.points.test, colour: css('--accent'), label: 'held out' });

    const every = sets.flatMap((s) => s.pts).filter((p) => Number.isFinite(p.pred) && Number.isFinite(p.obs));
    if (!every.length) { countLine(chart, 0, 0); return; }
    let lo = Math.min(...every.map((p) => Math.min(p.obs, p.pred)));
    let hi = Math.max(...every.map((p) => Math.max(p.obs, p.pred)));
    const padv = (hi - lo) * 0.06 || 1;
    lo -= padv; hi += padv;
    const pad = { l: 56, r: 14, t: 14, b: 38 };
    const X = (v) => pad.l + ((v - lo) / (hi - lo)) * (w - pad.l - pad.r);
    const Y = (v) => h - pad.b - ((v - lo) / (hi - lo)) * (h - pad.t - pad.b);

    axesFrame(g, w, h, pad, lo, hi, lo, hi, `observed ${rep.endpoint || ''}`, 'predicted');

    g.strokeStyle = css('--muted-line');
    g.setLineDash([4, 4]);
    g.beginPath();
    g.moveTo(X(lo), Y(lo));
    g.lineTo(X(hi), Y(hi));
    g.stroke();
    g.setLineDash([]);

    for (const set of sets) {
      g.fillStyle = set.colour;
      for (const p of set.pts) {
        if (!Number.isFinite(p.pred)) continue;
        g.beginPath();
        g.arc(X(p.obs), Y(p.pred), set.label === 'held out' ? 3.4 : 2.4, 0, Math.PI * 2);
        g.fill();
      }
    }

    const s = mode === 'cv' ? rep.cv : rep.external;
    g.fillStyle = css('--ink2');
    g.font = '11.5px system-ui';
    g.textAlign = 'left';
    const bits = rep.task === 'classification'
      ? [`AUC ${s.auc.toFixed(2)}`, `MCC ${s.mcc.toFixed(2)}`]
      : [`Q² ${s.q2.toFixed(2)}`, `RMSE ${s.rmse.toFixed(2)}`, `k ${s.k.toFixed(2)}`];
    g.fillText(`${chart.model} · ${mode === 'cv' ? 'cross-validation' : 'test set'} · ${bits.join('  ')}`,
      pad.l + 6, pad.t + 12);
    countLine(chart, rep.nTest, rep.n);
  }

  /* The Williams plot: standardised residual against leverage, with the
     warning limits drawn in. Anything beyond h* is an extrapolation and
     anything beyond three standard residuals is an outlier. */
  function drawWilliams(chart, g, w, h, rep) {
    const pts = rep.points.test.filter((p) => Number.isFinite(p.h));
    if (!pts.length) {
      g.fillStyle = css('--dim');
      g.textAlign = 'center';
      g.font = '13px system-ui';
      g.fillText('No leverage was computed for this model.', w / 2, h / 2);
      return;
    }
    const res = pts.map((p) => p.obs - p.pred);
    const sd = Math.sqrt(res.reduce((a, b) => a + b * b, 0) / Math.max(1, res.length - 1)) || 1;
    const std = res.map((r) => r / sd);
    const hStar = rep.domain.hStar || Math.max(...pts.map((p) => p.h));
    const xhi = Math.max(hStar * 1.25, ...pts.map((p) => p.h)) * 1.05;
    const ylim = Math.max(3.5, ...std.map(Math.abs)) * 1.1;
    const pad = { l: 52, r: 14, t: 14, b: 38 };
    const X = (v) => pad.l + (v / xhi) * (w - pad.l - pad.r);
    const Y = (v) => h - pad.b - ((v + ylim) / (2 * ylim)) * (h - pad.t - pad.b);
    axesFrame(g, w, h, pad, 0, xhi, -ylim, ylim, 'leverage h', 'standardised residual');
    g.strokeStyle = css('--bad');
    g.setLineDash([5, 4]);
    for (const level of [3, -3]) {
      g.beginPath(); g.moveTo(pad.l, Y(level)); g.lineTo(w - pad.r, Y(level)); g.stroke();
    }
    g.beginPath(); g.moveTo(X(hStar), pad.t); g.lineTo(X(hStar), h - pad.b); g.stroke();
    g.setLineDash([]);
    pts.forEach((p, i) => {
      const bad = Math.abs(std[i]) > 3 || p.h > hStar;
      g.fillStyle = bad ? css('--bad') : css('--accent');
      g.beginPath();
      g.arc(X(p.h), Y(std[i]), 3.2, 0, Math.PI * 2);
      g.fill();
    });
    g.fillStyle = css('--ink2');
    g.font = '11.5px system-ui';
    g.textAlign = 'left';
    g.fillText(`${chart.model} · applicability domain · h* = ${hStar.toFixed(3)}`, pad.l + 6, pad.t + 12);
    countLine(chart, pts.filter((p, i) => Math.abs(std[i]) <= 3 && p.h <= hStar).length, pts.length);
  }

  function drawRoc(chart, g, w, h, rep) {
    const pad = { l: 52, r: 14, t: 14, b: 38 };
    const X = (v) => pad.l + v * (w - pad.l - pad.r);
    const Y = (v) => h - pad.b - v * (h - pad.t - pad.b);
    axesFrame(g, w, h, pad, 0, 1, 0, 1, 'false positive rate', 'true positive rate');
    g.strokeStyle = css('--muted-line');
    g.setLineDash([4, 4]);
    g.beginPath(); g.moveTo(X(0), Y(0)); g.lineTo(X(1), Y(1)); g.stroke();
    g.setLineDash([]);
    g.strokeStyle = css('--accent');
    g.lineWidth = 2;
    g.beginPath();
    (rep.roc || []).forEach(([x, y], i) => (i ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y))));
    g.stroke();
    g.lineWidth = 1;
    g.fillStyle = css('--ink2');
    g.font = '11.5px system-ui';
    g.textAlign = 'left';
    g.fillText(`${chart.model} · AUC ${rep.external.auc.toFixed(3)}`, pad.l + 6, pad.t + 12);
    countLine(chart, rep.nTest, rep.n);
  }

  function scatterScales(chart, w, h, pts, padRight) {
    const pad = { l: 58, r: padRight || 16, t: 14, b: 40 };
    let xlo; let xhi; let ylo; let yhi;
    if (chart.view) {
      ({ xlo, xhi, ylo, yhi } = chart.view);
    } else {
      const xs = pts.map((c) => valueOf(c, chart.x));
      const ys = pts.map((c) => valueOf(c, chart.y));
      xlo = Math.min(...xs); xhi = Math.max(...xs);
      ylo = Math.min(...ys); yhi = Math.max(...ys);
      const px = (xhi - xlo) * 0.04 || 1;
      const py = (yhi - ylo) * 0.06 || 1;
      xlo -= px; xhi += px; ylo -= py; yhi += py;
    }
    const sx = (v) => pad.l + ((v - xlo) / (xhi - xlo || 1)) * (w - pad.l - pad.r);
    const sy = (v) => h - pad.b - ((v - ylo) / (yhi - ylo || 1)) * (h - pad.t - pad.b);
    const ux = (px) => xlo + ((px - pad.l) / (w - pad.l - pad.r)) * (xhi - xlo);
    const uy = (py) => ylo + ((h - pad.b - py) / (h - pad.t - pad.b)) * (yhi - ylo);
    return {
      pad, xlo, xhi, ylo, yhi, sx, sy, ux, uy,
    };
  }

  function drawScatter(chart, g, w, h, all) {
    const pts = all.filter((c) => Number.isFinite(valueOf(c, chart.x))
      && Number.isFinite(valueOf(c, chart.y)));
    if (!pts.length) { countLine(chart, 0, all.length); return; }
    const col = colouring(chart, all);
    const sc = scatterScales(chart, w, h, pts, 16);
    chart.scales = sc;
    const sel = selection();

    /* the profile's ideal window, so the plot carries the objective too */
    [['x', chart.x], ['y', chart.y]].forEach(([axis, key]) => {
      const spec = specOf(key);
      if (!spec.use) return;
      const a = spec.lo_ideal; const b = spec.hi_ideal;
      if ((a === null || a === undefined) && (b === null || b === undefined)) return;
      g.fillStyle = css('--band');
      if (axis === 'x') {
        const x1 = sc.sx(a === null || a === undefined ? sc.xlo : a);
        const x2 = sc.sx(b === null || b === undefined ? sc.xhi : b);
        g.fillRect(Math.max(sc.pad.l, x1), sc.pad.t,
          Math.min(w - sc.pad.r, x2) - Math.max(sc.pad.l, x1), h - sc.pad.t - sc.pad.b);
      } else {
        const y1 = sc.sy(b === null || b === undefined ? sc.yhi : b);
        const y2 = sc.sy(a === null || a === undefined ? sc.ylo : a);
        g.fillRect(sc.pad.l, Math.max(sc.pad.t, y1), w - sc.pad.l - sc.pad.r,
          Math.min(h - sc.pad.b, y2) - Math.max(sc.pad.t, y1));
      }
    });

    axesFrame(g, w, h, sc.pad, sc.xlo, sc.xhi, sc.ylo, sc.yhi,
      labelOf(chart.x), labelOf(chart.y));

    const hexFor = (c) => {
      if (!c.ok) return css('--muted-dot');
      const band = bandOf(col, c);
      return band ? band.hex : css('--accent');
    };
    let shown = 0;
    const selected = [];
    pts.forEach((c) => {
      const x = sc.sx(valueOf(c, chart.x));
      const y = sc.sy(valueOf(c, chart.y));
      if (x < sc.pad.l - 2 || x > w - sc.pad.r + 2 || y < sc.pad.t - 2 || y > h - sc.pad.b + 2) return;
      shown += 1;
      if (sel.has(c.smiles)) { selected.push([x, y, c]); return; }
      g.beginPath();
      g.arc(x, y, 2.6, 0, Math.PI * 2);
      g.fillStyle = hexFor(c);
      g.globalAlpha = sel.size ? 0.3 : 1;
      g.fill();
      g.globalAlpha = 1;
    });
    selected.forEach(([x, y, c]) => {
      g.beginPath();
      g.arc(x, y, 4.6, 0, Math.PI * 2);
      g.fillStyle = hexFor(c);
      g.fill();
      g.strokeStyle = css('--ink');
      g.lineWidth = 1.2;
      g.stroke();
    });
    renderLegend(chart, col);
    if (chart.drag && chart.drag.mode) {
      const d = chart.drag;
      g.strokeStyle = css('--accent');
      g.setLineDash([4, 3]);
      g.lineWidth = 1;
      g.strokeRect(Math.min(d.x0, d.x1), Math.min(d.y0, d.y1),
        Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
      g.setLineDash([]);
      g.fillStyle = d.mode === 'zoom' ? '#45c8bf18' : '#e0a33c18';
      g.fillRect(Math.min(d.x0, d.x1), Math.min(d.y0, d.y1),
        Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
    }
    countLine(chart, shown, all.length);
  }


  /* ------------------------------------------------------- 3D scatter */

  /* Three properties at once, in a box you can turn. Everything is drawn on
     the same 2D canvas as the other charts: the points are projected by hand,
     sorted back to front and shaded by depth, which is cheap enough for the
     tens of thousands of candidates a run produces and keeps the chart in the
     same selection, colouring and legend machinery as the rest. */
  function cubeFrame(chart, w, h) {
    const scale = Math.min(w, h) * 0.30 * (chart.zoom || 1);
    const cx = w / 2;
    const cy = h / 2 + 6;
    const cyw = Math.cos(chart.yaw); const syw = Math.sin(chart.yaw);
    const cp = Math.cos(chart.pitch); const sp = Math.sin(chart.pitch);
    /* u, v, t each run -1..1 over the data range of the three axes */
    const project = (u, v, t) => {
      const x1 = u * cyw + t * syw;
      const z1 = t * cyw - u * syw;
      const y2 = v * cp - z1 * sp;
      const z2 = v * sp + z1 * cp;
      const k = 1 / (1 + z2 * 0.16);
      return [cx + x1 * scale * k, cy - y2 * scale * k, z2];
    };
    return { project, scale, cx, cy };
  }

  function axisRanges(chart, pts) {
    const span = (key) => {
      const vs = pts.map((c) => valueOf(c, key)).filter(Number.isFinite);
      let lo = Math.min(...vs); let hi = Math.max(...vs);
      if (!(hi > lo)) { lo -= 0.5; hi += 0.5; }
      const pad = (hi - lo) * 0.05;
      return [lo - pad, hi + pad];
    };
    return { x: span(chart.x), y: span(chart.y), z: span(chart.z) };
  }

  function unitFor(ranges, chart, c) {
    const u = (valueOf(c, chart.x) - ranges.x[0]) / (ranges.x[1] - ranges.x[0]) * 2 - 1;
    const v = (valueOf(c, chart.y) - ranges.y[0]) / (ranges.y[1] - ranges.y[0]) * 2 - 1;
    const t = (valueOf(c, chart.z) - ranges.z[0]) / (ranges.z[1] - ranges.z[0]) * 2 - 1;
    return [u, v, t];
  }

  const CUBE_EDGES = [
    [[-1, -1, -1], [1, -1, -1]], [[1, -1, -1], [1, -1, 1]], [[1, -1, 1], [-1, -1, 1]],
    [[-1, -1, 1], [-1, -1, -1]], [[-1, 1, -1], [1, 1, -1]], [[1, 1, -1], [1, 1, 1]],
    [[1, 1, 1], [-1, 1, 1]], [[-1, 1, 1], [-1, 1, -1]], [[-1, -1, -1], [-1, 1, -1]],
    [[1, -1, -1], [1, 1, -1]], [[1, -1, 1], [1, 1, 1]], [[-1, -1, 1], [-1, 1, 1]],
  ];

  function drawCube(chart, g, w, h, fr, ranges) {
    const line = css('--line');
    const muted = css('--muted');
    CUBE_EDGES.forEach(([a, b]) => {
      const pa = fr.project(a[0], a[1], a[2]);
      const pb = fr.project(b[0], b[1], b[2]);
      const far = (pa[2] + pb[2]) / 2 > 0;
      g.strokeStyle = line;
      g.globalAlpha = far ? 0.35 : 0.9;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(pa[0], pa[1]);
      g.lineTo(pb[0], pb[1]);
      g.stroke();
    });
    g.globalAlpha = 1;

    /* Ticks and a name on one edge of each axis. The edge is chosen for the
       way the box happens to be turned — the nearest bottom edge for the two
       horizontal axes, the leftmost upright for the vertical one — and every
       label is then pushed outwards from the middle of the box, so nothing is
       ever written over the points. */
    const centre = fr.project(0, 0, 0);
    const edgeFor = (axis) => {
      const ends = [];
      if (axis === 'x') ends.push([[0, -1, -1], [-1, -1, -1], [1, -1, -1]], [[0, -1, 1], [-1, -1, 1], [1, -1, 1]]);
      else if (axis === 'z') ends.push([[-1, -1, 0], [-1, -1, -1], [-1, -1, 1]], [[1, -1, 0], [1, -1, -1], [1, -1, 1]]);
      else {
        ends.push([[-1, 0, -1], [-1, -1, -1], [-1, 1, -1]], [[-1, 0, 1], [-1, -1, 1], [-1, 1, 1]],
          [[1, 0, -1], [1, -1, -1], [1, 1, -1]], [[1, 0, 1], [1, -1, 1], [1, 1, 1]]);
      }
      let best = null; let score = -1e9;
      ends.forEach(([mid, lo, hi]) => {
        const pm = fr.project(mid[0], mid[1], mid[2]);
        /* lower on screen wins for the floor edges, further left for the upright */
        const s2 = axis === 'y' ? -pm[0] - pm[2] * 8 : pm[1] - pm[2] * 8;
        if (s2 > score) { score = s2; best = { mid, lo, hi }; }
      });
      return best;
    };
    const outward = (p, by) => {
      const dx = p[0] - centre[0];
      const dy = p[1] - centre[1];
      const len = Math.hypot(dx, dy) || 1;
      return [p[0] + (dx / len) * by, p[1] + (dy / len) * by];
    };
    const fmt = (v) => (Math.abs(v) >= 100 ? v.toFixed(0)
      : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));
    g.font = '10px ui-monospace, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    /* corners of the box meet, so two axes can want a label in the same spot;
       whatever is placed first keeps it and the clash is simply dropped */
    const placed = [];
    const place = (text, x, y, colour) => {
      const half = g.measureText(text).width / 2 + 3;
      /* keep it on the canvas: a turned box can throw a label off the edge */
      x = Math.max(half + 2, Math.min(w - half - 2, x));
      y = Math.max(9, Math.min(h - 9, y));
      const box = [x - half, y - 7, x + half, y + 7];
      if (placed.some((b) => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))) return;
      placed.push(box);
      g.fillStyle = colour;
      g.fillText(text, x, y);
    };
    const along = {};
    ['x', 'y', 'z'].forEach((axis) => {
      const edge = edgeFor(axis);
      along[axis] = (f) => {
        const t = (f + 1) / 2;
        const pt = edge.lo.map((v, i) => v + (edge.hi[i] - v) * t);
        return fr.project(pt[0], pt[1], pt[2]);
      };
    });
    /* names first: an axis that loses its name to a clash is worse than one
       that loses a number */
    ['x', 'y', 'z'].forEach((axis) => {
      const [nx, ny] = outward(along[axis](1.42), 20);
      place(shortOf(chart[axis]), nx, ny, css('--fg'));
    });
    ['x', 'y', 'z'].forEach((axis) => {
      const [lo, hi] = ranges[axis];
      [0, -1, 1].forEach((f) => {
        const [lx, ly] = outward(along[axis](f), 15);
        place(fmt(lo + ((f + 1) / 2) * (hi - lo)), lx, ly, muted);
      });
    });
  }

  /* the slab of the box that meets the profile on each axis, so the objective
     is visible in 3D the way the shaded band shows it in 2D */
  function drawIdealBox(chart, g, fr, ranges) {
    const limits = ['x', 'y', 'z'].map((axis) => {
      const spec = specOf(chart[axis]);
      const [lo, hi] = ranges[axis];
      const unit = (v) => Math.max(-1, Math.min(1, ((v - lo) / (hi - lo)) * 2 - 1));
      if (!spec.use) return null;
      const a = spec.lo_ideal; const b = spec.hi_ideal;
      if ((a === null || a === undefined) && (b === null || b === undefined)) return null;
      return [a === null || a === undefined ? -1 : unit(a), b === null || b === undefined ? 1 : unit(b)];
    });
    if (!limits.some(Boolean)) return;
    const box = limits.map((l) => l || [-1, 1]);
    g.strokeStyle = css('--accent');
    g.globalAlpha = 0.5;
    g.setLineDash([3, 3]);
    CUBE_EDGES.forEach(([a, b]) => {
      const map = (pt) => fr.project(box[0][(pt[0] + 1) / 2], box[1][(pt[1] + 1) / 2],
        box[2][(pt[2] + 1) / 2]);
      const pa = map(a); const pb = map(b);
      g.beginPath();
      g.moveTo(pa[0], pa[1]);
      g.lineTo(pb[0], pb[1]);
      g.stroke();
    });
    g.setLineDash([]);
    g.globalAlpha = 1;
  }

  function drawScatter3d(chart, g, w, h, all) {
    const pts = all.filter((c) => Number.isFinite(valueOf(c, chart.x))
      && Number.isFinite(valueOf(c, chart.y)) && Number.isFinite(valueOf(c, chart.z)));
    if (!pts.length) { countLine(chart, 0, all.length); return; }
    const col = colouring(chart, all);
    const fr = cubeFrame(chart, w, h);
    const ranges = axisRanges(chart, pts);
    chart.scales = { fr, ranges, kind: '3d' };
    const sel = selection();

    drawCube(chart, g, w, h, fr, ranges);
    drawIdealBox(chart, g, fr, ranges);

    /* back to front, so near points sit on top of far ones */
    const screen = pts.map((c) => {
      const [u, v, t] = unitFor(ranges, chart, c);
      const p = fr.project(u, v, t);
      return { c, x: p[0], y: p[1], z: p[2] };
    }).sort((a, b) => b.z - a.z);
    chart.projected = screen;

    /* A selection inside a cloud has to win against hundreds of neighbours,
       so the rest of the cloud steps back: faint, small and grey, while the
       chosen points keep their colour, gain a ring and are drawn last. */
    const anySel = sel.size > 0;
    const selected = [];
    screen.forEach((s) => {
      if (sel.has(s.c.smiles)) { selected.push(s); return; }
      const near = 1 - Math.max(0, Math.min(1, (s.z + 1.4) / 2.8));
      g.globalAlpha = anySel ? 0.12 + near * 0.1 : 0.35 + near * 0.55;
      g.fillStyle = anySel ? css('--muted-dot')
        : (s.c.ok === false ? css('--muted-dot')
          : (bandOf(col, s.c) || { hex: css('--accent') }).hex);
      g.beginPath();
      g.arc(s.x, s.y, (anySel ? 1.5 : 1.9) + near * 1.6, 0, Math.PI * 2);
      g.fill();
    });
    g.globalAlpha = 1;
    selected.forEach((s) => {
      const near = 1 - Math.max(0, Math.min(1, (s.z + 1.4) / 2.8));
      const r = 4.2 + near * 1.8;
      /* a halo in the pane's own background colour cuts the point out of
         whatever is behind it */
      g.beginPath();
      g.arc(s.x, s.y, r + 2.4, 0, Math.PI * 2);
      g.fillStyle = css('--card');
      g.globalAlpha = 0.85;
      g.fill();
      g.globalAlpha = 1;
      g.beginPath();
      g.arc(s.x, s.y, r, 0, Math.PI * 2);
      g.fillStyle = (bandOf(col, s.c) || { hex: css('--accent') }).hex;
      g.fill();
      g.lineWidth = 1.6;
      g.strokeStyle = css('--sel');
      g.stroke();
    });

    if (chart.drag && chart.drag.mode === 'select') {
      const d = chart.drag;
      g.strokeStyle = css('--accent');
      g.setLineDash([4, 3]);
      g.strokeRect(Math.min(d.x0, d.x1), Math.min(d.y0, d.y1),
        Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
      g.setLineDash([]);
    }
    renderLegend(chart, col);
    countLine(chart, screen.length, all.length);
  }

  function pick3d(chart, px, py) {
    if (!chart.projected) return null;
    let best = null; let bd = 1e9;
    /* nearest in screen space, near points winning ties */
    for (let i = chart.projected.length - 1; i >= 0; i -= 1) {
      const s = chart.projected[i];
      const d = (s.x - px) ** 2 + (s.y - py) ** 2;
      if (d < bd) { bd = d; best = s.c; }
    }
    return bd < 120 ? best : null;
  }

  function binsFor(chart, all) {
    const vals = all.map((c) => valueOf(c, chart.x)).filter(Number.isFinite);
    if (!vals.length) return null;
    const lo = chart.view ? chart.view.xlo : Math.min(...vals);
    const hi = chart.view ? chart.view.xhi : Math.max(...vals);
    const n = Math.max(6, Math.min(60, chart.bins));
    const width = (hi - lo) / n || 1;
    const counts = new Array(n).fill(0);
    const selCounts = new Array(n).fill(0);
    const members = new Array(n).fill(null).map(() => []);
    const sel = selection();
    all.forEach((c) => {
      const v = valueOf(c, chart.x);
      if (!Number.isFinite(v) || v < lo || v > hi) return;
      const i = Math.min(n - 1, Math.max(0, Math.floor((v - lo) / width)));
      counts[i] += 1;
      members[i].push(c);
      if (sel.has(c.smiles)) selCounts[i] += 1;
    });
    return {
      lo, hi, n, width, counts, selCounts, members,
    };
  }

  function drawHistogram(chart, g, w, h, all) {
    const b = binsFor(chart, all);
    if (!b) { countLine(chart, 0, all.length); return; }
    const col = colouring(chart, all);
    const pad = { l: 58, r: 16, t: 14, b: 40 };
    const top = Math.max(1, Math.max(...b.counts));
    const sx = (v) => pad.l + ((v - b.lo) / (b.hi - b.lo || 1)) * (w - pad.l - pad.r);
    const sy = (v) => h - pad.b - (v / top) * (h - pad.t - pad.b);
    chart.scales = {
      pad, sx, sy, xlo: b.lo, xhi: b.hi, bins: b,
    };

    const spec = specOf(chart.x);
    if (spec.use && (spec.lo_ideal !== null || spec.hi_ideal !== null)) {
      g.fillStyle = css('--band');
      const x1 = sx(spec.lo_ideal === null || spec.lo_ideal === undefined ? b.lo : spec.lo_ideal);
      const x2 = sx(spec.hi_ideal === null || spec.hi_ideal === undefined ? b.hi : spec.hi_ideal);
      g.fillRect(Math.max(pad.l, x1), pad.t,
        Math.min(w - pad.r, x2) - Math.max(pad.l, x1), h - pad.t - pad.b);
    }
    axesFrame(g, w, h, pad, b.lo, b.hi, 0, top, labelOf(chart.x), 'candidates', 'count');

    const bw = (w - pad.l - pad.r) / b.n;
    b.counts.forEach((count, i) => {
      if (!count) return;
      const x = pad.l + i * bw;
      if (col) {
        /* stacked by colour band, so the make-up of each bin is visible */
        let base = 0;
        col.bands.forEach((band) => {
          const n = b.members[i].filter((c) => band.test(c)).length;
          if (!n) return;
          g.fillStyle = band.hex;
          g.globalAlpha = selection().size ? 0.4 : 0.9;
          g.fillRect(x + 0.5, sy(base + n), Math.max(1, bw - 1), sy(base) - sy(base + n));
          g.globalAlpha = 1;
          base += n;
        });
      } else {
        g.fillStyle = selection().size ? css('--muted-dot') : css('--accent');
        g.globalAlpha = selection().size ? 0.55 : 0.85;
        g.fillRect(x + 0.5, sy(count), Math.max(1, bw - 1), h - pad.b - sy(count));
        g.globalAlpha = 1;
      }
      if (b.selCounts[i]) {
        g.fillStyle = css('--ink');
        g.globalAlpha = 0.75;
        g.fillRect(x + 0.5, sy(b.selCounts[i]), Math.max(1, bw - 1), h - pad.b - sy(b.selCounts[i]));
        g.globalAlpha = 1;
      }
    });
    renderLegend(chart, col);
    if (chart.drag && chart.drag.mode) {
      const d = chart.drag;
      g.fillStyle = '#e0a33c22';
      g.fillRect(Math.min(d.x0, d.x1), pad.t, Math.abs(d.x1 - d.x0), h - pad.t - pad.b);
    }
    countLine(chart, b.counts.reduce((a, c) => a + c, 0), all.length);
  }

  function groupsFor(chart, all) {
    const groups = new Map();
    const put = (name, c) => {
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(c);
    };
    if (chart.split === 'front') {
      all.forEach((c) => put(`front ${(c.front || 0) + 1}`, c));
    } else if (chart.split === 'feasible') {
      all.forEach((c) => put(c.ok ? 'passes' : 'fails a filter', c));
    } else if (chart.split === 'quartile') {
      const scores = all.map((c) => c.score).sort((a, b) => a - b);
      const q1 = quantile(scores, 0.25);
      const q2 = quantile(scores, 0.5);
      const q3 = quantile(scores, 0.75);
      all.forEach((c) => put(c.score >= q3 ? 'top quarter'
        : c.score >= q2 ? 'second' : c.score >= q1 ? 'third' : 'bottom quarter', c));
    } else {
      all.forEach((c) => put('all', c));
    }
    return [...groups.entries()]
      .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
      .slice(0, 8);
  }

  /** The value a box chart plots: a property as it stands, as its desirability,
   *  or standardised, so several properties can share one axis. */
  function boxValue(chart, key, c, stats) {
    const v = valueOf(c, key);
    if (!Number.isFinite(v)) return NaN;
    if (chart.scale === 'desirability') return Objectives.desirability(v, specOf(key));
    if (chart.scale === 'z') {
      const st = stats[key];
      return st && st.sd ? (v - st.mean) / st.sd : 0;
    }
    return v;
  }

  function boxSeries(chart, all) {
    const props = (chart.props && chart.props.length) ? chart.props : [chart.x];
    const groups = groupsFor(chart, all);
    const stats = {};
    props.forEach((key) => {
      const vals = all.map((c) => valueOf(c, key)).filter(Number.isFinite);
      const mean = vals.reduce((a, b) => a + b, 0) / (vals.length || 1);
      const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / (vals.length || 1));
      stats[key] = { mean, sd };
    });
    const series = [];
    props.forEach((key) => {
      groups.forEach(([gname, members]) => {
        const name = props.length > 1
          ? (groups.length > 1 ? `${shortOf(key)} · ${gname}` : shortOf(key))
          : gname;
        series.push({
          key,
          name,
          members,
          values: members.map((c) => boxValue(chart, key, c, stats))
            .filter(Number.isFinite).sort((a, b) => a - b),
        });
      });
    });
    return series.filter((x) => x.values.length).slice(0, 12);
  }

  function drawBox(chart, g, w, h, all) {
    const series = boxSeries(chart, all);
    const col = colouring(chart, all);
    const pad = { l: 58, r: 16, t: 14, b: 56 };
    if (!series.length) { countLine(chart, 0, all.length); return; }
    const every = series.flatMap((x) => x.values);
    let lo = Math.min(...every);
    let hi = Math.max(...every);
    const padv = (hi - lo) * 0.08 || 1;
    lo -= padv; hi += padv;
    const sy = (v) => h - pad.b - ((v - lo) / (hi - lo || 1)) * (h - pad.t - pad.b);
    const props = (chart.props && chart.props.length) ? chart.props : [chart.x];
    const yLabel = chart.scale === 'desirability' ? 'desirability'
      : chart.scale === 'z' ? 'standardised'
        : (props.length === 1 ? labelOf(props[0]) : 'value');
    axesFrame(g, w, h, pad, 0, 1, lo, hi, '', yLabel, null, false);
    /* the x axis is categorical, so its numeric ticks are painted over */
    g.fillStyle = css('--card');
    g.fillRect(pad.l + 1, h - pad.b + 4, w - pad.l - pad.r, 18);

    const band = (w - pad.l - pad.r) / series.length;
    const sel = selection();
    chart.scales = { pad, band, groups: series.map((x) => [x.name, x.members]), sy };

    series.forEach((ser, i) => {
      const xs = pad.l + band * (i + 0.5);
      const sorted = ser.values;
      const q1 = quantile(sorted, 0.25);
      const med = quantile(sorted, 0.5);
      const q3 = quantile(sorted, 0.75);
      const iqr = q3 - q1;
      const loWhisk = Math.max(sorted[0], q1 - 1.5 * iqr);
      const hiWhisk = Math.min(sorted[sorted.length - 1], q3 + 1.5 * iqr);
      const bw = Math.min(58, band * 0.55);
      const anySelected = ser.members.some((c) => sel.has(c.smiles));
      /* a box takes the colour of whichever band most of its members are in */
      let hex = css('--accent');
      if (col) {
        const tally = new Map();
        ser.members.forEach((c) => {
          const b = bandOf(col, c);
          if (b) tally.set(b.hex, (tally.get(b.hex) || 0) + 1);
        });
        const top = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];
        if (top) [hex] = top;
      }
      g.strokeStyle = anySelected ? css('--ink') : hex;
      g.fillStyle = `${hex}33`;
      g.lineWidth = anySelected ? 1.8 : 1.2;
      g.beginPath();
      g.moveTo(xs, sy(loWhisk));
      g.lineTo(xs, sy(q1));
      g.moveTo(xs, sy(q3));
      g.lineTo(xs, sy(hiWhisk));
      g.moveTo(xs - bw / 3, sy(loWhisk));
      g.lineTo(xs + bw / 3, sy(loWhisk));
      g.moveTo(xs - bw / 3, sy(hiWhisk));
      g.lineTo(xs + bw / 3, sy(hiWhisk));
      g.stroke();
      g.beginPath();
      g.rect(xs - bw / 2, sy(q3), bw, Math.max(1, sy(q1) - sy(q3)));
      g.fill();
      g.stroke();
      g.beginPath();
      g.moveTo(xs - bw / 2, sy(med));
      g.lineTo(xs + bw / 2, sy(med));
      g.strokeStyle = hex;
      g.lineWidth = 2.2;
      g.stroke();
      /* outliers, spread sideways by their position in the list so the dots
         do not stack into a line */
      sorted.forEach((v, k) => {
        if (v >= loWhisk && v <= hiWhisk) return;
        const jitter = (((k * 37) % 13) / 13 - 0.5) * bw * 0.7;
        g.beginPath();
        g.arc(xs + jitter, sy(v), 1.7, 0, Math.PI * 2);
        g.fillStyle = css('--dim');
        g.globalAlpha = 0.75;
        g.fill();
        g.globalAlpha = 1;
      });
      g.fillStyle = anySelected ? css('--ink') : css('--ink2');
      g.font = '10.5px system-ui';
      g.textAlign = 'center';
      g.fillText(ser.name.slice(0, 18), xs, h - pad.b + 18);
      g.fillStyle = css('--dim');
      g.fillText(`n=${ser.members.length}`, xs, h - pad.b + 31);
    });
    renderLegend(chart, col);
    countLine(chart, all.length, all.length);
  }

  function drawParallel(chart, g, w, h, all) {
    const specs = profile().filter((p) => p.use);
    if (!specs.length) {
      g.fillStyle = css('--dim');
      g.font = '13px system-ui';
      g.textAlign = 'center';
      g.fillText('Give at least one property a weight to see the profile.', w / 2, h / 2);
      countLine(chart, 0, all.length);
      return;
    }
    const col = colouring(chart, all);
    const pad = { l: 40, r: 26, t: 20, b: 44 };
    const n = specs.length;
    const ax = (i) => pad.l + (i * (w - pad.l - pad.r)) / Math.max(1, n - 1);
    const y = (d) => h - pad.b - d * (h - pad.t - pad.b);
    chart.scales = { pad, ax, y, specs };
    g.strokeStyle = css('--line');
    specs.forEach((s, i) => {
      g.beginPath();
      g.moveTo(ax(i), pad.t);
      g.lineTo(ax(i), h - pad.b);
      g.stroke();
    });
    const sel = selection();
    const rows = all.slice(0, 400);
    const brushed = chart.brush;
    rows.forEach((c) => {
      const isSel = sel.has(c.smiles);
      g.beginPath();
      specs.forEach((s, i) => {
        const d = Objectives.desirability(valueOf(c, s.key), s);
        const px = ax(i); const py = y(d);
        if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
      });
      if (isSel) {
        g.strokeStyle = css('--ink');
        g.lineWidth = 2;
      } else {
        const band = bandOf(col, c);
        const hex = band ? band.hex : css('--accent');
        g.strokeStyle = hex + (sel.size ? '22' : '55');
        g.lineWidth = 1;
      }
      g.stroke();
    });
    if (brushed) {
      g.fillStyle = '#e0a33c22';
      g.strokeStyle = css('--accent');
      const x = ax(brushed.axis);
      g.fillRect(x - 9, Math.min(brushed.y0, brushed.y1), 18, Math.abs(brushed.y1 - brushed.y0));
      g.strokeRect(x - 9, Math.min(brushed.y0, brushed.y1), 18, Math.abs(brushed.y1 - brushed.y0));
    }
    g.fillStyle = css('--ink2');
    g.font = '11px system-ui';
    g.textAlign = 'center';
    specs.forEach((s, i) => g.fillText(s.short, ax(i), h - pad.b + 16));
    g.fillStyle = css('--dim');
    g.textAlign = 'left';
    g.fillText('desirability 1', 6, pad.t + 4);
    g.fillText('0', 6, h - pad.b);
    renderLegend(chart, col);
    countLine(chart, rows.length, all.length);
  }

  /* ------------------------------------------------------ interaction */

  function pick(chart, px, py) {
    const all = results();
    if (chart.type !== 'scatter' || !chart.scales) return null;
    let best = null;
    let bd = 1e9;
    all.forEach((c) => {
      const x = chart.scales.sx(valueOf(c, chart.x));
      const y = chart.scales.sy(valueOf(c, chart.y));
      const d = (x - px) ** 2 + (y - py) ** 2;
      if (d < bd) { bd = d; best = c; }
    });
    return bd < 200 ? best : null;
  }

  function bindPointer(chart) {
    const cv = chart.canvas;
    const pos = (e) => {
      const r = cv.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };

    cv.addEventListener('pointerdown', (e) => {
      const [x, y] = pos(e);
      /* a model fit is about the model's own molecules, not the hits, so it
         takes no part in the shared selection */
      if (chart.type === 'model') return;
      cv.setPointerCapture(e.pointerId);
      if (chart.type === 'parallel' && chart.scales) {
        const { ax, specs } = chart.scales;
        let axis = 0;
        let bd = 1e9;
        specs.forEach((s, i) => {
          const d = Math.abs(ax(i) - x);
          if (d < bd) { bd = d; axis = i; }
        });
        if (bd < 26) chart.brush = { axis, y0: y, y1: y };
        return;
      }
      if (chart.type === 'scatter3d') {
        /* the box turns under the pointer; holding shift draws a selection
           rectangle instead, which is the 2D gesture people already know */
        chart.drag = {
          x0: x, y0: y, x1: x, y1: y, mode: e.shiftKey ? 'select' : 'spin',
          add: e.metaKey || e.ctrlKey, yaw0: chart.yaw, pitch0: chart.pitch,
        };
        return;
      }
      chart.drag = {
        x0: x, y0: y, x1: x, y1: y, mode: e.shiftKey ? 'zoom' : 'select', add: e.metaKey || e.ctrlKey,
      };
    });

    cv.addEventListener('pointermove', (e) => {
      const [x, y] = pos(e);
      if (chart.brush) { chart.brush.y1 = y; draw(chart); return; }
      if (chart.drag && chart.drag.mode === 'spin') {
        const d = chart.drag;
        d.x1 = x; d.y1 = y;
        /* the pointer holds the box: dragging right brings the right-hand
           face towards you, dragging down tips the top towards you */
        chart.yaw = d.yaw0 - (x - d.x0) * 0.01;
        chart.pitch = Math.max(-1.05, Math.min(1.05, d.pitch0 - (y - d.y0) * 0.01));
        draw(chart);
        return;
      }
      if (chart.drag) { chart.drag.x1 = x; chart.drag.y1 = y; draw(chart); return; }
      if (chart.type === 'scatter3d') {
        const hit = pick3d(chart, x, y);
        const tip = chart.el.querySelector('.ctip');
        if (hit) {
          tip.hidden = false;
          tip.style.left = `${Math.min(x + 12, cv.clientWidth - 150)}px`;
          tip.style.top = `${y + 10}px`;
          tip.innerHTML = `#${hit.rank} · score ${hit.score.toFixed(3)}<br>`
            + `${labelOf(chart.x)} ${Number(valueOf(hit, chart.x)).toFixed(2)}<br>`
            + `${labelOf(chart.y)} ${Number(valueOf(hit, chart.y)).toFixed(2)}<br>`
            + `${labelOf(chart.z)} ${Number(valueOf(hit, chart.z)).toFixed(2)}`;
        } else tip.hidden = true;
        return;
      }
      if (chart.type === 'scatter') {
        const hit = pick(chart, x, y);
        const tip = chart.el.querySelector('.ctip');
        if (hit) {
          tip.hidden = false;
          tip.style.left = `${Math.min(x + 12, cv.clientWidth - 150)}px`;
          tip.style.top = `${y + 10}px`;
          tip.innerHTML = `#${hit.rank} · score ${hit.score.toFixed(3)}<br>`
            + `${labelOf(chart.x)} ${Number(valueOf(hit, chart.x)).toFixed(2)}<br>`
            + `${labelOf(chart.y)} ${Number(valueOf(hit, chart.y)).toFixed(2)}`;
        } else tip.hidden = true;
      }
    });

    cv.addEventListener('pointerup', (e) => {
      const [x, y] = pos(e);
      if (chart.brush) {
        applyParallelBrush(chart);
        return;
      }
      const d = chart.drag;
      chart.drag = null;
      if (!d) return;
      const moved = Math.abs(d.x1 - d.x0) > 4 || Math.abs(d.y1 - d.y0) > 4;
      if (chart.type === 'scatter3d') {
        if (d.mode === 'spin') { draw(chart); return; }
        if (!moved) {
          const hit = pick3d(chart, x, y);
          if (hit) api.onSelect([hit.smiles], d.add ? 'toggle' : 'replace');
          else if (!d.add) api.onSelect([], 'replace');
          draw(chart);
          return;
        }
        const x0 = Math.min(d.x0, d.x1); const x1 = Math.max(d.x0, d.x1);
        const y0 = Math.min(d.y0, d.y1); const y1 = Math.max(d.y0, d.y1);
        const inside = (chart.projected || []).filter((s2) => s2.x >= x0 && s2.x <= x1
          && s2.y >= y0 && s2.y <= y1).map((s2) => s2.c.smiles);
        api.onSelect(inside, d.add ? 'add' : 'replace');
        draw(chart);
        return;
      }
      if (!moved) {
        if (chart.type === 'scatter') {
          const hit = pick(chart, x, y);
          if (hit) api.onSelect([hit.smiles], d.add ? 'toggle' : 'replace');
          else if (!d.add) api.onSelect([], 'replace');
        } else if (chart.type === 'histogram' && chart.scales && chart.scales.bins) {
          const b = chart.scales.bins;
          const bw = (chart.el.querySelector('.cbody').clientWidth
            - chart.scales.pad.l - chart.scales.pad.r) / b.n;
          const i = Math.floor((x - chart.scales.pad.l) / bw);
          if (i >= 0 && i < b.n) {
            api.onSelect(b.members[i].map((c) => c.smiles), d.add ? 'add' : 'replace');
          }
        } else if (chart.type === 'box' && chart.scales) {
          const i = Math.floor((x - chart.scales.pad.l) / chart.scales.band);
          const grp = chart.scales.groups[i];
          if (grp) api.onSelect(grp[1].map((c) => c.smiles), d.add ? 'add' : 'replace');
        }
        draw(chart);
        return;
      }
      if (chart.type === 'scatter' && chart.scales) {
        const sc = chart.scales;
        const x0 = Math.min(d.x0, d.x1); const x1 = Math.max(d.x0, d.x1);
        const y0 = Math.min(d.y0, d.y1); const y1 = Math.max(d.y0, d.y1);
        if (d.mode === 'zoom') {
          chart.view = {
            xlo: sc.ux(x0), xhi: sc.ux(x1), ylo: sc.uy(y1), yhi: sc.uy(y0),
          };
          draw(chart);
        } else {
          const inside = results().filter((c) => {
            const px = sc.sx(valueOf(c, chart.x));
            const py = sc.sy(valueOf(c, chart.y));
            return px >= x0 && px <= x1 && py >= y0 && py <= y1;
          }).map((c) => c.smiles);
          api.onSelect(inside, d.add ? 'add' : 'replace');
        }
      } else if (chart.type === 'histogram' && chart.scales && chart.scales.bins) {
        const b = chart.scales.bins;
        const bw = (chart.el.querySelector('.cbody').clientWidth
          - chart.scales.pad.l - chart.scales.pad.r) / b.n;
        const i0 = Math.max(0, Math.floor((Math.min(d.x0, d.x1) - chart.scales.pad.l) / bw));
        const i1 = Math.min(b.n - 1, Math.floor((Math.max(d.x0, d.x1) - chart.scales.pad.l) / bw));
        const picked = [];
        for (let i = i0; i <= i1; i += 1) b.members[i].forEach((c) => picked.push(c.smiles));
        api.onSelect(picked, d.add ? 'add' : 'replace');
      }
    });

    cv.addEventListener('dblclick', () => {
      chart.view = null;
      chart.brush = null;
      if (chart.type === 'scatter3d') { chart.yaw = 0.72; chart.pitch = 0.34; chart.zoom = 1; }
      draw(chart);
    });

    cv.addEventListener('wheel', (e) => {
      if (chart.type === 'scatter3d') {
        e.preventDefault();
        chart.zoom = Math.max(0.4, Math.min(4, (chart.zoom || 1) * (e.deltaY > 0 ? 1 / 1.12 : 1.12)));
        draw(chart);
        return;
      }
      if (chart.type !== 'scatter' && chart.type !== 'histogram') return;
      if (!chart.scales) return;
      e.preventDefault();
      const [x, y] = pos(e);
      const sc = chart.scales;
      const factor = e.deltaY > 0 ? 1.15 : 1 / 1.15;
      if (chart.type === 'scatter') {
        const cx = sc.ux(x); const cy = sc.uy(y);
        const view = chart.view || {
          xlo: sc.xlo, xhi: sc.xhi, ylo: sc.ylo, yhi: sc.yhi,
        };
        chart.view = {
          xlo: cx - (cx - view.xlo) * factor,
          xhi: cx + (view.xhi - cx) * factor,
          ylo: cy - (cy - view.ylo) * factor,
          yhi: cy + (view.yhi - cy) * factor,
        };
      } else {
        const cx = sc.xlo + ((x - sc.pad.l)
          / (chart.el.querySelector('.cbody').clientWidth - sc.pad.l - sc.pad.r))
          * (sc.xhi - sc.xlo);
        const view = chart.view || { xlo: sc.xlo, xhi: sc.xhi };
        chart.view = {
          xlo: cx - (cx - view.xlo) * factor,
          xhi: cx + (view.xhi - cx) * factor,
        };
      }
      draw(chart);
    }, { passive: false });

    cv.addEventListener('pointerleave', () => {
      const tip = chart.el.querySelector('.ctip');
      if (tip) tip.hidden = true;
    });
  }

  function applyParallelBrush(chart) {
    const b = chart.brush;
    if (!b || !chart.scales) return;
    if (Math.abs(b.y1 - b.y0) < 5) {
      chart.brush = null;
      api.onSelect([], 'replace');
      draw(chart);
      return;
    }
    const { y, specs } = chart.scales;
    const spec = specs[b.axis];
    const dHi = (Math.min(b.y0, b.y1) - chart.scales.pad.t)
      / (chart.el.querySelector('.cbody').clientHeight - chart.scales.pad.t - chart.scales.pad.b);
    const picked = results().filter((c) => {
      const d = Objectives.desirability(valueOf(c, spec.key), spec);
      const py = y(d);
      return py >= Math.min(b.y0, b.y1) && py <= Math.max(b.y0, b.y1);
    }).map((c) => c.smiles);
    if (dHi >= 0) api.onSelect(picked, 'replace');
    draw(chart);
  }

  /* Set the colour field on every chart that has one — the quick way to make
     the whole wall of charts tell the same story. */
  function colourAll(key) {
    for (const c of charts) {
      if (CHART_TYPES[c.type].axes.includes('colour')) {
        c.colour = key;
        if (c.head) buildHead(c);
        draw(c);
      }
    }
  }

  /* The charts as plain data, for a bench file. The zoom and brush go with
     them: where someone had zoomed in is part of what they were looking at. */
  function describe() {
    return charts.map((c) => ({
      id: c.id,
      type: c.type,
      x: c.x,
      y: c.y,
      z: c.z,
      yaw: c.yaw,
      pitch: c.pitch,
      zoom: c.zoom,
      colour: c.colour,
      split: c.split,
      props: c.props,
      scale: c.scale,
      bins: c.bins,
      model: c.model,
      fitView: c.fitView,
      view: c.view,
    }));
  }

  /* Rebuilding from a bench: the count callback is held back, or the page
     would helpfully open a scatter into the empty dock halfway through. */
  function restore(list) {
    const notify = api.onCount;
    api.onCount = null;
    try {
      closeAll();
      for (const spec of list || []) open(spec.type, spec);
    } finally {
      api.onCount = notify;
    }
    if (!charts.length) open('scatter', { x: 'mw', y: 'clogp', colour: 'score' });
    if (api.onCount) api.onCount(charts.length);
  }

  return {
    init,
    describe,
    restore,
    open,
    close,
    colourAll,
    closeAll,
    redrawAll,
    setLayout,
    currentLayout,
    list: () => charts,
    TYPES: CHART_TYPES,
  };
})();

globalThis.Charts = Charts;
