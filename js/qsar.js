/* qsar.js — the modelling mathematics: forests, ridge regression, nearest
   neighbours, and the validation that makes a model worth trusting.

   The practice here follows what Tropsha and co-workers have argued for two
   decades: curate the data first, keep a test set out of every decision, judge
   a model by prediction on that set rather than by its fit, check that the
   correlation is not an artefact by scrambling the response, and state the
   domain in which the model may be applied. A model that passes internal
   cross-validation and nothing else is not a predictive model.

   No chemistry in this file and no browser API: it takes numbers and returns
   numbers, so it runs identically in a worker, in Node for the test harness,
   and on the page.

   Features arrive column-major as Float32Arrays, which is what both the
   histogram split search and the linear algebra want. Continuous columns are
   binned once, up front; from then on the forest sees small integers, which is
   what makes a few hundred trees over a thousand descriptors tractable in a
   browser. */

const QSAR = (() => {
  /* ------------------------------------------------------------ random */

  /* A seeded generator, so a model trained twice from the same data and the
     same seed is the same model. */
  function rng(seed) {
    let a = (seed || 1) >>> 0;
    return () => {
      a += 0x6d2b79f5;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffled(list, rand) {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const t = out[i]; out[i] = out[j]; out[j] = t;
    }
    return out;
  }

  /* -------------------------------------------------------- statistics */

  const mean = (v) => v.reduce((a, b) => a + b, 0) / (v.length || 1);

  function sd(v) {
    if (v.length < 2) return 0;
    const m = mean(v);
    return Math.sqrt(v.reduce((a, b) => a + (b - m) * (b - m), 0) / (v.length - 1));
  }

  function pearson(a, b) {
    const n = Math.min(a.length, b.length);
    if (n < 3) return NaN;
    const ma = mean(a); const mb = mean(b);
    let sab = 0; let saa = 0; let sbb = 0;
    for (let i = 0; i < n; i++) {
      const da = a[i] - ma; const db = b[i] - mb;
      sab += da * db; saa += da * da; sbb += db * db;
    }
    return saa && sbb ? sab / Math.sqrt(saa * sbb) : NaN;
  }

  function spearman(a, b) {
    const rank = (v) => {
      const order = v.map((x, i) => [x, i]).sort((p, q) => p[0] - q[0]);
      const r = new Array(v.length);
      for (let i = 0; i < order.length;) {
        let j = i;
        while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j += 1;
        const avg = (i + j) / 2 + 1;
        for (let k = i; k <= j; k++) r[order[k][1]] = avg;
        i = j + 1;
      }
      return r;
    };
    return pearson(rank(a), rank(b));
  }

  /* Regression statistics, including the ones Tropsha's acceptability
     criteria are written in terms of: the regressions through the origin of
     observed on predicted and the other way round, and the concordance
     correlation. */
  function stats(obs, pred, trainMean) {
    const n = obs.length;
    const out = {
      n,
      r: pearson(obs, pred),
      rmse: NaN,
      mae: NaN,
      r2: NaN,
      q2: NaN,
      bias: NaN,
      k: NaN,
      kPrime: NaN,
      r2_0: NaN,
      r2_0Prime: NaN,
      ccc: NaN,
      spearman: spearman(obs, pred),
    };
    if (!n) return out;
    let se = 0; let ae = 0; let bias = 0;
    for (let i = 0; i < n; i++) {
      const d = pred[i] - obs[i];
      se += d * d; ae += Math.abs(d); bias += d;
    }
    out.rmse = Math.sqrt(se / n);
    out.mae = ae / n;
    out.bias = bias / n;
    out.r2 = out.r * out.r;
    /* Q² against the mean of the *training* response, which is the honest
       baseline for a held-out set; against the test set's own mean it would
       flatter a narrow test set. */
    const base = trainMean === undefined ? mean(obs) : trainMean;
    let ss = 0;
    for (let i = 0; i < n; i++) ss += (obs[i] - base) * (obs[i] - base);
    out.q2 = ss > 0 ? 1 - se / ss : NaN;

    /* slopes through the origin, both ways round */
    let num = 0; let den = 0; let num2 = 0; let den2 = 0;
    for (let i = 0; i < n; i++) {
      num += obs[i] * pred[i]; den += pred[i] * pred[i];
      num2 += obs[i] * pred[i]; den2 += obs[i] * obs[i];
    }
    out.k = den ? num / den : NaN;
    out.kPrime = den2 ? num2 / den2 : NaN;
    const mo = mean(obs);
    let ssTot = 0; let ss0 = 0; let ss0p = 0;
    for (let i = 0; i < n; i++) {
      ssTot += (obs[i] - mo) * (obs[i] - mo);
      const fit = out.k * pred[i];
      ss0 += (obs[i] - fit) * (obs[i] - fit);
      const fitP = out.kPrime * obs[i];
      ss0p += (pred[i] - fitP) * (pred[i] - fitP);
    }
    out.r2_0 = ssTot ? 1 - ss0 / ssTot : NaN;
    let ssPred = 0;
    const mp = mean(pred);
    for (let i = 0; i < n; i++) ssPred += (pred[i] - mp) * (pred[i] - mp);
    out.r2_0Prime = ssPred ? 1 - ss0p / ssPred : NaN;
    const vo = ssTot / n; const vp = ssPred / n;
    const cov = (() => { let c = 0; for (let i = 0; i < n; i++) c += (obs[i] - mo) * (pred[i] - mp); return c / n; })();
    out.ccc = (vo + vp + (mo - mp) * (mo - mp)) ? (2 * cov) / (vo + vp + (mo - mp) * (mo - mp)) : NaN;
    return out;
  }

  /* The checklist from Golbraikh & Tropsha (2002), with the concordance
     criterion that later work added. Each one is reported separately so the
     reason a model fails is visible, not just that it did. */
  function acceptability(s) {
    const checks = [
      { id: 'q2', label: 'Q² (external) > 0.5', pass: s.q2 > 0.5, value: s.q2 },
      { id: 'r2', label: 'R² > 0.6', pass: s.r2 > 0.6, value: s.r2 },
      { id: 'r20', label: '(R² − R²₀)/R² < 0.1', pass: Math.abs((s.r2 - s.r2_0) / s.r2) < 0.1, value: (s.r2 - s.r2_0) / s.r2 },
      { id: 'slope', label: '0.85 ≤ k ≤ 1.15', pass: s.k >= 0.85 && s.k <= 1.15, value: s.k },
      { id: 'diff', label: '|R²₀ − R′²₀| < 0.3', pass: Math.abs(s.r2_0 - s.r2_0Prime) < 0.3, value: Math.abs(s.r2_0 - s.r2_0Prime) },
      { id: 'ccc', label: 'CCC ≥ 0.85', pass: s.ccc >= 0.85, value: s.ccc },
    ];
    return { checks, passed: checks.filter((c) => c.pass).length, total: checks.length };
  }

  /* Classification statistics. Balanced accuracy and Matthews' coefficient,
     because accuracy alone is meaningless on the lopsided sets that
     bioactivity data usually gives. */
  function classStats(obs, score, cut) {
    const t = cut === undefined ? 0.5 : cut;
    let tp = 0; let tn = 0; let fp = 0; let fn = 0;
    for (let i = 0; i < obs.length; i++) {
      const p = score[i] >= t ? 1 : 0;
      if (obs[i] === 1 && p === 1) tp += 1;
      else if (obs[i] === 0 && p === 0) tn += 1;
      else if (p === 1) fp += 1;
      else fn += 1;
    }
    const sens = tp + fn ? tp / (tp + fn) : NaN;
    const spec = tn + fp ? tn / (tn + fp) : NaN;
    const mccDen = Math.sqrt((tp + fp) * (tp + fn) * (tn + fp) * (tn + fn));
    return {
      n: obs.length,
      tp, tn, fp, fn,
      sensitivity: sens,
      specificity: spec,
      precision: tp + fp ? tp / (tp + fp) : NaN,
      accuracy: (tp + tn) / (obs.length || 1),
      balanced: (sens + spec) / 2,
      mcc: mccDen ? ((tp * tn - fp * fn) / mccDen) : NaN,
      kappa: kappaOf(tp, tn, fp, fn),
      auc: auc(obs, score),
    };
  }

  function kappaOf(tp, tn, fp, fn) {
    const n = tp + tn + fp + fn;
    if (!n) return NaN;
    const po = (tp + tn) / n;
    const pe = (((tp + fp) * (tp + fn)) + ((tn + fn) * (tn + fp))) / (n * n);
    return pe === 1 ? NaN : (po - pe) / (1 - pe);
  }

  /* Area under the ROC curve by rank, ties averaged. */
  function auc(obs, score) {
    const pairs = obs.map((o, i) => [score[i], o]).sort((a, b) => a[0] - b[0]);
    let pos = 0; let neg = 0;
    for (const o of obs) (o === 1 ? pos += 1 : neg += 1);
    if (!pos || !neg) return NaN;
    let rank = 1; let sumPos = 0;
    for (let i = 0; i < pairs.length;) {
      let j = i;
      while (j + 1 < pairs.length && pairs[j + 1][0] === pairs[i][0]) j += 1;
      const avg = (rank + (rank + (j - i))) / 2;
      for (let k = i; k <= j; k++) if (pairs[k][1] === 1) sumPos += avg;
      rank += j - i + 1;
      i = j + 1;
    }
    return (sumPos - (pos * (pos + 1)) / 2) / (pos * neg);
  }

  /* ROC curve points, for the report. */
  function roc(obs, score) {
    const pairs = obs.map((o, i) => [score[i], o]).sort((a, b) => b[0] - a[0]);
    let pos = 0; let neg = 0;
    for (const o of obs) (o === 1 ? pos += 1 : neg += 1);
    const pts = [[0, 0]];
    let tp = 0; let fp = 0;
    for (const [, o] of pairs) {
      if (o === 1) tp += 1; else fp += 1;
      pts.push([neg ? fp / neg : 0, pos ? tp / pos : 0]);
    }
    return pts;
  }

  /* ------------------------------------------------------------- folds */

  function folds(n, k, rand) {
    const idx = shuffled([...Array(n).keys()], rand);
    const out = Array.from({ length: k }, () => []);
    idx.forEach((v, i) => out[i % k].push(v));
    return out;
  }

  /* -------------------------------------------------------- binning */

  /* Quantile edges, so a skewed descriptor still splits where the data is.
     Columns with two values (fingerprint bits) collapse to two bins. */
  function binColumns(cols, nBins, rows) {
    const bins = [];
    const edges = [];
    const idx = rows || [...Array(cols[0] ? cols[0].length : 0).keys()];
    for (const col of cols) {
      const vals = [];
      for (const i of idx) { const v = col[i]; if (Number.isFinite(v)) vals.push(v); }
      vals.sort((a, b) => a - b);
      const uniq = [];
      for (let i = 0; i < vals.length; i++) if (!i || vals[i] !== vals[i - 1]) uniq.push(vals[i]);
      let edge;
      if (uniq.length <= 1) edge = [];
      else if (uniq.length <= nBins) edge = uniq.slice(0, -1).map((v, i) => (v + uniq[i + 1]) / 2);
      else {
        edge = [];
        for (let b = 1; b < nBins; b++) {
          const at = Math.floor((b / nBins) * vals.length);
          const v = (vals[at - 1] + vals[at]) / 2;
          if (!edge.length || v > edge[edge.length - 1]) edge.push(v);
        }
      }
      const e = Float32Array.from(edge);
      const b = new Uint8Array(col.length);
      for (let i = 0; i < col.length; i++) b[i] = bucket(col[i], e);
      bins.push(b);
      edges.push(e);
    }
    return { bins, edges };
  }

  function bucket(v, edge) {
    if (!Number.isFinite(v)) return 0;
    let lo = 0; let hi = edge.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (v <= edge[mid]) hi = mid; else lo = mid + 1;
    }
    return lo;
  }

  /* Columns that never vary carry no information and cost time in every split
     search; dropping them is the single biggest speed-up on fingerprint
     blocks, where most bits are empty in a set of a few hundred molecules. */
  function activeColumns(cols, rows, minCount) {
    const need = minCount === undefined ? 2 : minCount;
    const keep = [];
    for (let j = 0; j < cols.length; j++) {
      const col = cols[j];
      let first = null; let differing = 0;
      for (const i of rows) {
        const v = col[i];
        if (first === null) { first = v; continue; }
        if (v !== first) { differing += 1; if (differing >= need) break; }
      }
      if (differing >= need) keep.push(j);
    }
    return keep;
  }

  /* ------------------------------------------------------------ forest */

  /* One regression or classification tree, grown on bootstrap rows with a
     fresh random subset of features considered at every node. Nodes are held
     in flat arrays: a tree of a few thousand nodes then costs a few tens of
     kilobytes and serialises straight into a bench file. */
  function growTree(ctx, rows, rand) {
    const { bins, edges, y, feats, task } = ctx;
    const maxNodes = Math.max(32, rows.length * 4);
    const feat = new Int32Array(maxNodes).fill(-1);
    const thr = new Float32Array(maxNodes);
    const left = new Int32Array(maxNodes).fill(-1);
    const right = new Int32Array(maxNodes).fill(-1);
    const value = new Float32Array(maxNodes);
    const count = new Int32Array(maxNodes);
    let nodes = 0;

    const nBins = ctx.nBins;
    const hSum = new Float64Array(nBins);
    const hCount = new Int32Array(nBins);

    const stack = [{ rows, depth: 0, node: 0 }];
    nodes = 1;

    while (stack.length) {
      const job = stack.pop();
      const r = job.rows;
      let sum = 0;
      for (const i of r) sum += y[i];
      const node = job.node;
      value[node] = sum / r.length;
      count[node] = r.length;
      const impure = task === 'classification'
        ? value[node] > 0 && value[node] < 1
        : (() => { for (const i of r) if (y[i] !== y[r[0]]) return true; return false; })();
      if (r.length < ctx.minSplit || !impure
        || (ctx.maxDepth && job.depth >= ctx.maxDepth)) continue;

      /* try a random subset of the features */
      let bestGain = 0; let bestFeat = -1; let bestBin = -1;
      const tries = Math.min(ctx.mtry, feats.length);
      const picked = new Set();
      for (let t = 0; t < tries; t++) {
        let f = feats[Math.floor(rand() * feats.length)];
        let guard = 0;
        while (picked.has(f) && guard < 8) { f = feats[Math.floor(rand() * feats.length)]; guard += 1; }
        picked.add(f);
        const b = bins[f];
        hSum.fill(0); hCount.fill(0);
        for (const i of r) { const k = b[i]; hSum[k] += y[i]; hCount[k] += 1; }
        let sl = 0; let nl = 0;
        const parentSum = sum; const parentN = r.length;
        const nEdge = edges[f].length;
        for (let k = 0; k < nEdge; k++) {
          sl += hSum[k]; nl += hCount[k];
          const nr = parentN - nl;
          if (nl < ctx.minLeaf || nr < ctx.minLeaf) continue;
          const sr = parentSum - sl;
          const gain = task === 'classification'
            ? giniGain(parentSum, parentN, sl, nl, sr, nr)
            : (sl * sl) / nl + (sr * sr) / nr - (parentSum * parentSum) / parentN;
          if (gain > bestGain) { bestGain = gain; bestFeat = f; bestBin = k; }
        }
      }
      if (bestFeat < 0 || nodes + 2 > maxNodes) continue;

      const b = bins[bestFeat];
      const goLeft = [];
      const goRight = [];
      for (const i of r) (b[i] <= bestBin ? goLeft : goRight).push(i);
      if (!goLeft.length || !goRight.length) continue;

      feat[node] = bestFeat;
      thr[node] = edges[bestFeat][bestBin];
      ctx.importance[bestFeat] = (ctx.importance[bestFeat] || 0) + bestGain;
      left[node] = nodes; right[node] = nodes + 1;
      nodes += 2;
      stack.push({ rows: goLeft, depth: job.depth + 1, node: left[node] });
      stack.push({ rows: goRight, depth: job.depth + 1, node: right[node] });
    }

    return {
      feat: feat.slice(0, nodes),
      thr: thr.slice(0, nodes),
      left: left.slice(0, nodes),
      right: right.slice(0, nodes),
      value: value.slice(0, nodes),
      count: count.slice(0, nodes),
    };
  }

  function giniGain(parentSum, parentN, sl, nl, sr, nr) {
    const gp = 2 * (parentSum / parentN) * (1 - parentSum / parentN);
    const gl = 2 * (sl / nl) * (1 - sl / nl);
    const gr = 2 * (sr / nr) * (1 - sr / nr);
    return parentN * gp - nl * gl - nr * gr;
  }

  function treePredict(tree, row) {
    let n = 0;
    while (tree.feat[n] >= 0) {
      n = row[tree.feat[n]] <= tree.thr[n] ? tree.left[n] : tree.right[n];
    }
    return tree.value[n];
  }

  /* The same walk, reading straight out of the column arrays. Used for every
     molecule that is already in the table — which is all of them during
     training, cross-validation and scoring — so no per-row copy is made. */
  function treePredictAt(tree, cols, i) {
    let n = 0;
    while (tree.feat[n] >= 0) {
      n = cols[tree.feat[n]][i] <= tree.thr[n] ? tree.left[n] : tree.right[n];
    }
    return tree.value[n];
  }

  /* A forest, with the out-of-bag estimate that comes free with bagging: every
     tree leaves about a third of the data behind, and predicting those rows
     with the trees that never saw them is an internal validation that costs
     nothing extra. */
  function trainForest(opts) {
    const {
      cols, y, rows, task, seed, nTrees, progress,
    } = opts;
    const rand = rng(seed || 42);
    const nBins = opts.nBins || 16;
    const binned = opts.binned || binColumns(cols, nBins, rows);
    const feats = opts.feats || activeColumns(cols, rows, 2);
    const mtry = opts.mtry || Math.max(1, task === 'classification'
      ? Math.round(Math.sqrt(feats.length))
      : Math.max(2, Math.round(feats.length / 3)));
    const ctx = {
      bins: binned.bins,
      edges: binned.edges,
      y,
      feats,
      task,
      nBins: nBins + 1,
      mtry,
      minLeaf: opts.minLeaf || (task === 'classification' ? 1 : 3),
      minSplit: opts.minSplit || (task === 'classification' ? 2 : 6),
      maxDepth: opts.maxDepth || 0,
      importance: new Float64Array(cols.length),
    };
    const trees = [];
    const oobSum = new Float64Array(y.length);
    const oobN = new Int32Array(y.length);
    const total = nTrees || 100;
    for (let t = 0; t < total; t++) {
      const bag = new Array(rows.length);
      const inBag = new Uint8Array(y.length);
      for (let i = 0; i < rows.length; i++) {
        const pick = rows[Math.floor(rand() * rows.length)];
        bag[i] = pick;
        inBag[pick] = 1;
      }
      const tree = growTree(ctx, bag, rand);
      trees.push(tree);
      for (const i of rows) {
        if (inBag[i]) continue;
        oobSum[i] += treePredictAt(tree, cols, i);
        oobN[i] += 1;
      }
      if (progress && (t % 5 === 4 || t === total - 1)) progress((t + 1) / total);
    }
    const oobObs = [];
    const oobPred = [];
    for (const i of rows) {
      if (!oobN[i]) continue;
      oobObs.push(y[i]);
      oobPred.push(oobSum[i] / oobN[i]);
    }
    const imp = [...ctx.importance];
    const impMax = Math.max(...imp, 1e-12);
    return {
      kind: 'forest',
      task,
      trees,
      mtry,
      nTrees: total,
      importance: imp.map((v) => v / impMax),
      oob: { obs: oobObs, pred: oobPred },
    };
  }

  function rowOf(cols, i) {
    const row = new Float32Array(cols.length);
    for (let j = 0; j < cols.length; j++) row[j] = cols[j][i];
    return row;
  }

  function forestPredict(model, row) {
    let s = 0;
    for (const t of model.trees) s += treePredict(t, row);
    return s / model.trees.length;
  }

  function forestPredictAt(model, cols, i) {
    let s = 0;
    for (const t of model.trees) s += treePredictAt(t, cols, i);
    return s / model.trees.length;
  }

  /* ------------------------------------------------------------- ridge */

  /* Ridge regression on standardised columns. Cholesky on the normal
     equations: p is at most a few thousand here, and the penalty keeps the
     matrix well behaved even when p exceeds n. */
  function trainRidge(opts) {
    const { cols, y, rows, lambda } = opts;
    const feats = opts.feats || activeColumns(cols, rows, 2);
    const p = feats.length;
    const n = rows.length;
    const mu = new Float64Array(p);
    const sg = new Float64Array(p);
    for (let j = 0; j < p; j++) {
      const col = cols[feats[j]];
      let s = 0;
      for (const i of rows) s += col[i];
      mu[j] = s / n;
      let v = 0;
      for (const i of rows) { const d = col[i] - mu[j]; v += d * d; }
      sg[j] = Math.sqrt(v / Math.max(1, n - 1)) || 1;
    }
    const X = new Float64Array(n * p);
    for (let r = 0; r < n; r++) {
      const i = rows[r];
      for (let j = 0; j < p; j++) X[r * p + j] = (cols[feats[j]][i] - mu[j]) / sg[j];
    }
    let yMean = 0;
    for (const i of rows) yMean += y[i];
    yMean /= n;

    const A = new Float64Array(p * p);
    const b = new Float64Array(p);
    for (let r = 0; r < n; r++) {
      const dy = y[rows[r]] - yMean;
      for (let j = 0; j < p; j++) {
        const xj = X[r * p + j];
        if (!xj) continue;
        b[j] += xj * dy;
        for (let k = j; k < p; k++) A[j * p + k] += xj * X[r * p + k];
      }
    }
    const lam = lambda === undefined ? 1 : lambda;
    for (let j = 0; j < p; j++) A[j * p + j] += lam;
    for (let j = 0; j < p; j++) for (let k = 0; k < j; k++) A[j * p + k] = A[k * p + j];
    const beta = solveSymmetric(A, b, p);
    return {
      kind: 'ridge', task: opts.task, feats, mu: [...mu], sg: [...sg], beta: [...beta], intercept: yMean, lambda: lam,
    };
  }

  function solveSymmetric(A, b, p) {
    /* Cholesky with a growing jitter if the matrix is not quite positive
       definite — cheaper and steadier than a general solver here. */
    const L = new Float64Array(p * p);
    let jitter = 0;
    for (let attempt = 0; attempt < 6; attempt++) {
      L.fill(0);
      let ok = true;
      for (let i = 0; i < p && ok; i++) {
        for (let j = 0; j <= i; j++) {
          let s = A[i * p + j] + (i === j ? jitter : 0);
          for (let k = 0; k < j; k++) s -= L[i * p + k] * L[j * p + k];
          if (i === j) {
            if (s <= 0) { ok = false; break; }
            L[i * p + j] = Math.sqrt(s);
          } else {
            L[i * p + j] = s / L[j * p + j];
          }
        }
      }
      if (ok) break;
      jitter = jitter ? jitter * 10 : 1e-6;
    }
    const z = new Float64Array(p);
    for (let i = 0; i < p; i++) {
      let s = b[i];
      for (let k = 0; k < i; k++) s -= L[i * p + k] * z[k];
      z[i] = L[i * p + i] ? s / L[i * p + i] : 0;
    }
    const x = new Float64Array(p);
    for (let i = p - 1; i >= 0; i--) {
      let s = z[i];
      for (let k = i + 1; k < p; k++) s -= L[k * p + i] * x[k];
      x[i] = L[i * p + i] ? s / L[i * p + i] : 0;
    }
    return x;
  }

  function ridgePredictAt(model, cols, i) {
    let s = model.intercept;
    for (let j = 0; j < model.feats.length; j++) {
      const v = cols[model.feats[j]][i];
      if (!Number.isFinite(v)) continue;
      s += model.beta[j] * ((v - model.mu[j]) / model.sg[j]);
    }
    return s;
  }

  function ridgePredict(model, row) {
    let s = model.intercept;
    for (let j = 0; j < model.feats.length; j++) {
      const v = row[model.feats[j]];
      if (!Number.isFinite(v)) continue;
      s += model.beta[j] * ((v - model.mu[j]) / model.sg[j]);
    }
    return s;
  }

  /* -------------------------------------------------- nearest neighbours */

  /* Similarity-weighted k nearest neighbours over the fingerprint. Often the
     most honest baseline there is: if a forest cannot beat it, the dataset is
     telling you it has nothing but similarity in it. */
  function trainKnn(opts) {
    return {
      kind: 'knn',
      task: opts.task,
      k: opts.k || 5,
      rows: opts.rows.slice(),
      y: opts.rows.map((i) => opts.y[i]),
      fps: opts.rows.map((i) => opts.fps[i]),
    };
  }

  function knnPredict(model, fp) {
    const sims = [];
    for (let i = 0; i < model.fps.length; i++) sims.push([tanimoto(fp, model.fps[i]), model.y[i]]);
    sims.sort((a, b) => b[0] - a[0]);
    const top = sims.slice(0, model.k);
    let w = 0; let s = 0;
    for (const [sim, val] of top) { const ww = Math.max(sim, 1e-6); w += ww; s += ww * val; }
    return w ? s / w : NaN;
  }

  /* Fingerprints are packed into 32-bit words once, so similarity is a few
     popcounts rather than a walk over a string. */
  function packBits(bitstring) {
    const n = Math.ceil(bitstring.length / 32);
    const out = new Uint32Array(n);
    for (let i = 0; i < bitstring.length; i++) {
      if (bitstring[i] === '1') out[i >>> 5] |= (1 << (i & 31));
    }
    return out;
  }

  function popcount(v) {
    let x = v - ((v >>> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    x = (x + (x >>> 4)) & 0x0f0f0f0f;
    return (x * 0x01010101) >>> 24;
  }

  function tanimoto(a, b) {
    let both = 0; let either = 0;
    for (let i = 0; i < a.length; i++) {
      both += popcount(a[i] & b[i]);
      either += popcount(a[i] | b[i]);
    }
    return either ? both / either : 0;
  }

  /* ------------------------------------------------- applicability domain */

  /* Two complementary statements of where a model may be used: leverage in the
     descriptor space, which is the classic Williams-plot h > h* test, and
     similarity to the nearest training molecule, which is what a chemist
     actually means by "we have seen things like this". */
  function leverageSetup(cols, rows, feats) {
    const p = feats.length;
    const n = rows.length;
    const mu = new Float64Array(p);
    const sg = new Float64Array(p);
    for (let j = 0; j < p; j++) {
      const col = cols[feats[j]];
      let s = 0;
      for (const i of rows) s += col[i];
      mu[j] = s / n;
      let v = 0;
      for (const i of rows) { const d = col[i] - mu[j]; v += d * d; }
      sg[j] = Math.sqrt(v / Math.max(1, n - 1)) || 1;
    }
    const A = new Float64Array(p * p);
    for (const i of rows) {
      for (let j = 0; j < p; j++) {
        const xj = (cols[feats[j]][i] - mu[j]) / sg[j];
        for (let k = 0; k < p; k++) A[j * p + k] += xj * ((cols[feats[k]][i] - mu[k]) / sg[k]);
      }
    }
    for (let j = 0; j < p; j++) A[j * p + j] += 1e-6;
    const inv = invert(A, p);
    return { feats, mu: [...mu], sg: [...sg], inv: inv ? [...inv] : null, p, n, hStar: (3 * (p + 1)) / n };
  }

  function invert(A, p) {
    const M = new Float64Array(p * 2 * p);
    for (let i = 0; i < p; i++) {
      for (let j = 0; j < p; j++) M[i * 2 * p + j] = A[i * p + j];
      M[i * 2 * p + p + i] = 1;
    }
    for (let c = 0; c < p; c++) {
      let piv = c;
      for (let r = c + 1; r < p; r++) {
        if (Math.abs(M[r * 2 * p + c]) > Math.abs(M[piv * 2 * p + c])) piv = r;
      }
      if (Math.abs(M[piv * 2 * p + c]) < 1e-12) return null;
      if (piv !== c) {
        for (let j = 0; j < 2 * p; j++) {
          const t = M[c * 2 * p + j]; M[c * 2 * p + j] = M[piv * 2 * p + j]; M[piv * 2 * p + j] = t;
        }
      }
      const d = M[c * 2 * p + c];
      for (let j = 0; j < 2 * p; j++) M[c * 2 * p + j] /= d;
      for (let r = 0; r < p; r++) {
        if (r === c) continue;
        const f = M[r * 2 * p + c];
        if (!f) continue;
        for (let j = 0; j < 2 * p; j++) M[r * 2 * p + j] -= f * M[c * 2 * p + j];
      }
    }
    const out = new Float64Array(p * p);
    for (let i = 0; i < p; i++) for (let j = 0; j < p; j++) out[i * p + j] = M[i * 2 * p + p + j];
    return out;
  }

  function leverage(setup, row) {
    if (!setup.inv) return NaN;
    const { feats, mu, sg, inv, p } = setup;
    const x = new Float64Array(p);
    for (let j = 0; j < p; j++) {
      const v = row[feats[j]];
      x[j] = Number.isFinite(v) ? (v - mu[j]) / sg[j] : 0;
    }
    let h = 0;
    for (let j = 0; j < p; j++) {
      let s = 0;
      for (let k = 0; k < p; k++) s += inv[j * p + k] * x[k];
      h += x[j] * s;
    }
    return h;
  }

  /* The similarity cutoff: the mean nearest-neighbour similarity inside the
     training set, less a tolerance in its own standard deviations. */
  function similarityCutoff(fps, z) {
    const near = [];
    for (let i = 0; i < fps.length; i++) {
      let best = 0;
      for (let j = 0; j < fps.length; j++) {
        if (i === j) continue;
        const s = tanimoto(fps[i], fps[j]);
        if (s > best) best = s;
      }
      near.push(best);
    }
    const m = mean(near);
    const s = sd(near);
    return { cutoff: Math.max(0.05, m - (z === undefined ? 1 : z) * s), meanNN: m, sdNN: s };
  }

  function maxSimilarity(fp, fps) {
    let best = 0;
    for (const other of fps) {
      const s = tanimoto(fp, other);
      if (s > best) best = s;
    }
    return best;
  }

  /* ------------------------------------------------------------- splits */

  /* Kennard–Stone: start from the two most distant molecules and keep adding
     whichever is furthest from everything chosen so far, so the training set
     spans the space and the test set sits inside it. */
  function kennardStone(fps, nTrain) {
    const n = fps.length;
    const chosen = [];
    const taken = new Uint8Array(n);
    let a = 0; let b = 1; let worst = -1;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const d = 1 - tanimoto(fps[i], fps[j]);
        if (d > worst) { worst = d; a = i; b = j; }
      }
    }
    chosen.push(a, b); taken[a] = 1; taken[b] = 1;
    const minDist = new Float64Array(n).fill(Infinity);
    for (let i = 0; i < n; i++) {
      if (taken[i]) continue;
      minDist[i] = Math.min(1 - tanimoto(fps[i], fps[a]), 1 - tanimoto(fps[i], fps[b]));
    }
    while (chosen.length < nTrain) {
      let pick = -1; let best = -1;
      for (let i = 0; i < n; i++) {
        if (taken[i]) continue;
        if (minDist[i] > best) { best = minDist[i]; pick = i; }
      }
      if (pick < 0) break;
      taken[pick] = 1;
      chosen.push(pick);
      for (let i = 0; i < n; i++) {
        if (taken[i]) continue;
        const d = 1 - tanimoto(fps[i], fps[pick]);
        if (d < minDist[i]) minDist[i] = d;
      }
    }
    const test = [];
    for (let i = 0; i < n; i++) if (!taken[i]) test.push(i);
    return { train: chosen, test };
  }

  /* Taylor–Butina clustering on the fingerprints, then take test molecules
     from whole clusters, which is the harder and more realistic split. */
  function butina(fps, cut) {
    const n = fps.length;
    const neighbours = Array.from({ length: n }, () => []);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (tanimoto(fps[i], fps[j]) >= cut) { neighbours[i].push(j); neighbours[j].push(i); }
      }
    }
    const order = [...Array(n).keys()].sort((x, y) => neighbours[y].length - neighbours[x].length);
    const assigned = new Int32Array(n).fill(-1);
    const clusters = [];
    for (const centre of order) {
      if (assigned[centre] >= 0) continue;
      const id = clusters.length;
      const members = [centre];
      assigned[centre] = id;
      for (const nb of neighbours[centre]) {
        if (assigned[nb] < 0) { assigned[nb] = id; members.push(nb); }
      }
      clusters.push(members);
    }
    return clusters;
  }

  function clusterSplit(fps, frac, cut, rand) {
    const clusters = butina(fps, cut === undefined ? 0.6 : cut);
    const want = Math.round(fps.length * frac);
    const test = [];
    for (const c of shuffled(clusters, rand)) {
      if (test.length >= want) break;
      test.push(...c);
    }
    const inTest = new Set(test);
    const train = [];
    for (let i = 0; i < fps.length; i++) if (!inTest.has(i)) train.push(i);
    return { train, test: [...inTest], clusters: clusters.length };
  }

  function randomSplit(n, frac, rand) {
    const idx = shuffled([...Array(n).keys()], rand);
    const cut = Math.round(n * (1 - frac));
    return { train: idx.slice(0, cut), test: idx.slice(cut) };
  }

  return {
    rng,
    shuffled,
    mean,
    sd,
    pearson,
    spearman,
    stats,
    acceptability,
    classStats,
    auc,
    roc,
    folds,
    binColumns,
    activeColumns,
    trainForest,
    forestPredict,
    forestPredictAt,
    trainRidge,
    ridgePredict,
    ridgePredictAt,
    trainKnn,
    knnPredict,
    packBits,
    tanimoto,
    maxSimilarity,
    similarityCutoff,
    leverageSetup,
    leverage,
    kennardStone,
    butina,
    clusterSplit,
    randomSplit,
    rowOf,
  };
})();

if (typeof globalThis !== 'undefined') globalThis.QSAR = QSAR;
if (typeof module !== 'undefined' && module.exports) module.exports = QSAR;
