/* train.js — building a predictive model from a table of structures and one
   measured endpoint, and using it afterwards.

   The sequence is deliberate and is the one Tropsha and colleagues have long
   argued for:

     1  curate      parse, take the largest fragment, canonicalise, and
                    reconcile duplicate structures before anything is fitted
     2  split       hold a test set out, by chance, by Kennard-Stone coverage
                    or by whole clusters, and never look at it again
     3  cross       k-fold cross-validation inside the training set, which is
                    what tunes expectations - not what proves the model
     4  fit         one model on the whole training set
     5  predict     the held-out set, scored with the acceptability criteria
     6  scramble    refit on permuted responses several times; a model whose
                    scrambled Q2 is respectable has learnt the noise
     7  domain      leverage in descriptor space and similarity to the nearest
                    training molecule, so a prediction can be qualified

   Nothing about the test set touches steps 3 to 6. The report carries the
   numbers and the points behind them, so the page can draw the observed
   against predicted plot, the Williams plot and the scrambling histogram
   without asking for anything more. */

const Train = (() => {
  /* The descriptor block. Query-relative properties (similarity to the seed,
     novelty, shape) are deliberately absent: they are properties of a
     comparison, not of a molecule, and would not transfer. */
  const DESCRIPTORS = ['mw', 'clogp', 'logs', 'tpsa', 'hbd', 'hba', 'rotb', 'rings',
    'rings_ar', 'hetero', 'fsp3', 'heavy', 'stereo', 'spiro', 'bridge', 'amide',
    'mr', 'asa', 'qed', 'sync', 'alerts'];

  const bitAt = (fp, i) => ((fp[i >> 3] >> (i & 7)) & 1);

  /* --------------------------------------------------------- curation */

  function curate(rows, env, opts) {
    const log = [];
    const kept = new Map();
    let unparsed = 0;
    let noValue = 0;
    let stripped = 0;
    for (const row of rows) {
      const value = Number(row.y);
      if (!Number.isFinite(value)) { noValue += 1; continue; }
      const parsed = env.featurise(row.smiles, true);
      if (!parsed) { unparsed += 1; continue; }
      if (parsed.stripped) stripped += 1;
      const at = kept.get(parsed.smiles);
      if (at) at.values.push(value);
      else kept.set(parsed.smiles, { smiles: parsed.smiles, props: parsed.props, fp: parsed.fp, values: [value] });
    }
    if (unparsed) log.push(`${unparsed} structures could not be parsed and were dropped.`);
    if (noValue) log.push(`${noValue} rows had no numeric value for the endpoint.`);
    if (stripped) log.push(`${stripped} structures were salts or mixtures; the largest fragment was kept.`);

    const tol = opts.duplicateTolerance === undefined ? 1 : opts.duplicateTolerance;
    const data = [];
    let merged = 0;
    let conflicting = 0;
    for (const rec of kept.values()) {
      if (rec.values.length === 1) {
        data.push({ smiles: rec.smiles, props: rec.props, fp: rec.fp, y: rec.values[0] });
        continue;
      }
      const lo = Math.min(...rec.values);
      const hi = Math.max(...rec.values);
      if (opts.task === 'classification') {
        const ones = rec.values.filter((v) => v > 0).length;
        if (ones * 2 === rec.values.length) { conflicting += 1; continue; }
        merged += 1;
        data.push({ smiles: rec.smiles, props: rec.props, fp: rec.fp, y: ones * 2 > rec.values.length ? 1 : 0 });
        continue;
      }
      if (hi - lo > tol) { conflicting += 1; continue; }
      merged += 1;
      data.push({
        smiles: rec.smiles,
        props: rec.props,
        fp: rec.fp,
        y: rec.values.reduce((a, b) => a + b, 0) / rec.values.length,
      });
    }
    if (merged) log.push(`${merged} duplicate structures were averaged.`);
    if (conflicting) {
      log.push(`${conflicting} duplicate structures disagreed by more than ${tol} and were dropped,`
        + ' which is safer than averaging a contradiction.');
    }
    return { data, log };
  }

  /* --------------------------------------------------------- features */

  /* Columns are the descriptor block followed by whichever fingerprint bits
     actually vary in this dataset. A bit that is set in one molecule out of
     four hundred cannot support a split, and carrying it costs time in every
     node of every tree. */
  function buildColumns(data, opts) {
    const n = data.length;
    const useDesc = opts.useDescriptors !== false;
    const useFp = opts.useFingerprint !== false;
    const desc = useDesc ? DESCRIPTORS.slice() : [];
    const bits = [];
    if (useFp && n) {
      const nBits = data[0].fp ? data[0].fp.length * 8 : 0;
      const counts = new Int32Array(nBits);
      for (const d of data) {
        if (!d.fp) continue;
        for (let b = 0; b < nBits; b++) counts[b] += bitAt(d.fp, b);
      }
      const floor = Math.max(3, Math.round(n * 0.01));
      for (let b = 0; b < nBits; b++) {
        if (counts[b] >= floor && counts[b] <= n - floor) bits.push(b);
      }
    }
    const cols = [];
    for (const key of desc) {
      const col = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const v = data[i].props[key];
        col[i] = Number.isFinite(v) ? v : 0;
      }
      cols.push(col);
    }
    for (const b of bits) {
      const col = new Float32Array(n);
      for (let i = 0; i < n; i++) col[i] = data[i].fp ? bitAt(data[i].fp, b) : 0;
      cols.push(col);
    }
    return { cols, spec: { desc, bits, radius: 2 } };
  }

  /* The same row, for a molecule the model has never seen. */
  function featureRow(props, fp, spec) {
    const row = new Float32Array(spec.desc.length + spec.bits.length);
    for (let j = 0; j < spec.desc.length; j++) {
      const v = props[spec.desc[j]];
      row[j] = Number.isFinite(v) ? v : 0;
    }
    for (let j = 0; j < spec.bits.length; j++) {
      row[spec.desc.length + j] = fp ? bitAt(fp, spec.bits[j]) : 0;
    }
    return row;
  }

  /* --------------------------------------------------------- fitting */

  function fit(algo, cols, y, rows, fps, opts) {
    if (algo === 'ridge') {
      return QSAR.trainRidge({ cols, y, rows, task: opts.task, lambda: opts.lambda, feats: opts.feats });
    }
    if (algo === 'knn') {
      return QSAR.trainKnn({ y, rows, fps, task: opts.task, k: opts.k || 5 });
    }
    return QSAR.trainForest({
      cols,
      y,
      rows,
      task: opts.task,
      seed: opts.seed,
      nTrees: opts.nTrees,
      feats: opts.feats,
      binned: opts.binned,
      progress: opts.progress,
    });
  }

  function predictAt(model, cols, i, fps) {
    if (model.kind === 'ridge') return QSAR.ridgePredictAt(model, cols, i);
    if (model.kind === 'knn') return QSAR.knnPredict(model, fps[i]);
    return QSAR.forestPredictAt(model, cols, i);
  }

  function predictRow(model, row, packedFp) {
    if (model.kind === 'ridge') return QSAR.ridgePredict(model, row);
    if (model.kind === 'knn') return QSAR.knnPredict(model, packedFp);
    return QSAR.forestPredict(model, row);
  }

  /* ------------------------------------------------------------- run */

  function run(job, env) {
    const say = env.progress || (() => {});
    const opts = Object.assign({
      task: 'regression',
      algo: 'forest',
      split: 'random',
      testFraction: 0.25,
      folds: 5,
      nTrees: 150,
      yRandom: 10,
      seed: 42,
      clusterCut: 0.6,
      adZ: 1,
      useDescriptors: true,
      useFingerprint: true,
    }, job);

    say('curating', 0.02);
    const { data, log } = curate(job.rows, env, opts);
    if (data.length < 20) {
      throw new Error(`Only ${data.length} usable molecules — too few to model. `
        + 'Around fifty is the practical minimum, and more is better.');
    }

    /* A classification job can come from labels already in the file, or from a
       threshold on a continuous endpoint. */
    let threshold = null;
    if (opts.task === 'classification' && opts.threshold !== undefined && opts.threshold !== null) {
      threshold = Number(opts.threshold);
      for (const d of data) d.y = d.y >= threshold ? 1 : 0;
    }
    if (opts.task === 'classification') {
      const ones = data.filter((d) => d.y === 1).length;
      if (!ones || ones === data.length) {
        throw new Error('Every molecule falls in the same class; there is nothing to separate.');
      }
      log.push(`${ones} active, ${data.length - ones} inactive`
        + `${threshold === null ? '' : ` at a cut of ${threshold}`}.`);
    }

    say('features', 0.08);
    const { cols, spec } = buildColumns(data, opts);
    const n = data.length;
    const y = Float64Array.from(data.map((d) => d.y));
    const fps = data.map((d) => d.fp);
    const packed = fps.map((fp) => packFp(fp));
    log.push(`${spec.desc.length} descriptors and ${spec.bits.length} fingerprint bits`
      + ' carried enough variation to be useful.');

    /* --- the split, made once and then left alone --- */
    const rand = QSAR.rng(opts.seed);
    let split;
    if (opts.split === 'kennard-stone') {
      split = QSAR.kennardStone(packed, Math.round(n * (1 - opts.testFraction)));
      log.push('Split by Kennard-Stone, so the training set spans the space.');
    } else if (opts.split === 'cluster') {
      const cs = QSAR.clusterSplit(packed, opts.testFraction, opts.clusterCut, rand);
      split = cs;
      log.push(`Split by whole clusters (${cs.clusters} at Tanimoto ${opts.clusterCut}) —`
        + ' the hardest and most realistic test.');
    } else {
      split = QSAR.randomSplit(n, opts.testFraction, rand);
      log.push('Split at random.');
    }
    const train = split.train;
    const test = split.test;
    if (test.length < 5) throw new Error('The test set would have fewer than five molecules.');
    const trainMean = QSAR.mean(train.map((i) => y[i]));

    /* Bin once for the whole table: the forest only ever sees bins, and
       recomputing them for every fold would cost more than the fits. */
    const binned = QSAR.binColumns(cols, 16, train);
    const feats = QSAR.activeColumns(cols, train, 2);

    /* --- cross-validation inside the training set --- */
    say('cross-validating', 0.14);
    const cvPred = new Float64Array(n).fill(NaN);
    const foldSets = QSAR.folds(train.length, Math.min(opts.folds, train.length), rand);
    let done = 0;
    for (const fold of foldSets) {
      const out = new Set(fold.map((k) => train[k]));
      const inner = train.filter((i) => !out.has(i));
      const m = fit(opts.algo, cols, y, inner, packed, {
        task: opts.task, seed: opts.seed + done, nTrees: Math.max(40, Math.round(opts.nTrees / 2)),
        feats, binned, lambda: opts.lambda, k: opts.k,
      });
      for (const i of out) cvPred[i] = predictAt(m, cols, i, packed);
      done += 1;
      say('cross-validating', 0.14 + 0.3 * (done / foldSets.length));
    }
    const cvObs = train.map((i) => y[i]);
    const cvFit = train.map((i) => cvPred[i]);

    /* --- the model itself --- */
    say('fitting', 0.46);
    const model = fit(opts.algo, cols, y, train, packed, {
      task: opts.task,
      seed: opts.seed,
      nTrees: opts.nTrees,
      feats,
      binned,
      lambda: opts.lambda,
      k: opts.k,
      progress: (f) => say('fitting', 0.46 + 0.22 * f),
    });

    /* --- the held-out set --- */
    say('predicting the test set', 0.7);
    const testPred = test.map((i) => predictAt(model, cols, i, packed));
    const testObs = test.map((i) => y[i]);
    const trainPred = train.map((i) => predictAt(model, cols, i, packed));

    /* --- scrambling --- */
    say('scrambling the response', 0.74);
    const scrambles = [];
    for (let r = 0; r < opts.yRandom; r++) {
      const perm = QSAR.shuffled(train.map((i) => y[i]), rand);
      const yr = Float64Array.from(y);
      train.forEach((i, k) => { yr[i] = perm[k]; });
      const m = fit(opts.algo, cols, yr, train, packed, {
        task: opts.task, seed: opts.seed + 1000 + r, nTrees: Math.max(30, Math.round(opts.nTrees / 3)),
        feats, binned, lambda: opts.lambda, k: opts.k,
      });
      const pr = test.map((i) => predictAt(m, cols, i, packed));
      scrambles.push(opts.task === 'classification'
        ? QSAR.auc(testObs, pr)
        : QSAR.stats(testObs, pr, QSAR.mean(perm)).q2);
      say('scrambling the response', 0.74 + 0.16 * ((r + 1) / opts.yRandom));
    }

    /* --- applicability domain --- */
    say('applicability domain', 0.92);
    const descCols = spec.desc.map((_, j) => j);
    const lev = descCols.length ? QSAR.leverageSetup(cols, train, descCols) : null;
    const sim = QSAR.similarityCutoff(train.map((i) => packed[i]), opts.adZ);
    const trainPacked = train.map((i) => packed[i]);
    const domain = {
      hStar: lev ? lev.hStar : null,
      similarityCutoff: sim.cutoff,
      meanNearest: sim.meanNN,
      sdNearest: sim.sdNN,
    };
    const testDomain = test.map((i) => ({
      h: lev ? QSAR.leverage(lev, QSAR.rowOf(cols, i)) : NaN,
      sim: QSAR.maxSimilarity(packed[i], trainPacked),
    }));
    const inDomain = testDomain.filter((d, k) => (!lev || d.h <= domain.hStar)
      && d.sim >= domain.similarityCutoff && Number.isFinite(testPred[k])).length;

    /* --- the report --- */
    const report = {
      name: job.name,
      endpoint: job.endpoint,
      task: opts.task,
      algorithm: opts.algo,
      threshold,
      n,
      nTrain: train.length,
      nTest: test.length,
      split: opts.split,
      log,
      trainMean,
      inDomain,
      domain,
      importance: topImportance(model, spec, cols.length),
      scramble: {
        runs: scrambles.filter(Number.isFinite),
        mean: QSAR.mean(scrambles.filter(Number.isFinite)),
        worst: Math.max(...scrambles.filter(Number.isFinite)),
      },
      points: {
        train: train.map((i, k) => ({ smiles: data[i].smiles, obs: y[i], pred: trainPred[k] })),
        test: test.map((i, k) => ({
          smiles: data[i].smiles,
          obs: y[i],
          pred: testPred[k],
          h: testDomain[k].h,
          sim: testDomain[k].sim,
        })),
        cv: train.map((i, k) => ({ obs: y[i], pred: cvFit[k] })),
      },
    };
    if (opts.task === 'classification') {
      report.cv = QSAR.classStats(cvObs, cvFit);
      report.external = QSAR.classStats(testObs, testPred);
      report.roc = QSAR.roc(testObs, testPred);
      if (model.oob) report.oob = QSAR.classStats(model.oob.obs, model.oob.pred);
    } else {
      report.cv = QSAR.stats(cvObs, cvFit, trainMean);
      report.external = QSAR.stats(testObs, testPred, trainMean);
      report.fitted = QSAR.stats(train.map((i) => y[i]), trainPred, trainMean);
      report.criteria = QSAR.acceptability(report.external);
      if (model.oob) report.oob = QSAR.stats(model.oob.obs, model.oob.pred, trainMean);
    }

    say('done', 1);
    return {
      model: {
        name: job.name,
        endpoint: job.endpoint,
        task: opts.task,
        algorithm: opts.algo,
        threshold,
        spec,
        fitted: model,
        domain,
        leverage: lev,
        trainFps: opts.algo === 'knn' ? null : trainPacked.map((p) => Array.from(p)),
        units: job.units || '',
        decimals: opts.task === 'classification' ? 3 : 2,
        trained: new Date().toISOString(),
      },
      report,
    };
  }

  function topImportance(model, spec, nCols) {
    if (!model.importance) return [];
    const names = [];
    for (let j = 0; j < nCols; j++) {
      names.push(j < spec.desc.length ? spec.desc[j] : `bit ${spec.bits[j - spec.desc.length]}`);
    }
    return model.importance
      .map((v, j) => ({ name: names[j], value: v }))
      .filter((d) => d.value > 0)
      .sort((a, b) => b.value - a.value)
      .slice(0, 12);
  }

  function packFp(fp) {
    if (!fp) return new Uint32Array(0);
    const out = new Uint32Array(Math.ceil(fp.length / 4));
    for (let i = 0; i < fp.length; i++) out[i >> 2] |= fp[i] << ((i & 3) * 8);
    return out;
  }

  /* ------------------------------------------------------ prediction */

  /* Score one molecule with every model that is switched on. A prediction
     outside the applicability domain is still returned — refusing to answer
     helps nobody — but it is flagged, and the page marks it. */
  function predictAll(models, props, fp) {
    const out = {};
    const outside = [];
    for (const m of models) {
      if (!m.on) continue;
      const row = featureRow(props, fp, m.spec);
      const packedFp = packFp(fp);
      let value = predictRow(m.fitted, row, packedFp);
      if (m.task === 'classification') value = Math.min(1, Math.max(0, value));
      out[`m:${m.name}`] = Number.isFinite(value) ? value : undefined;
      if (m.leverage && m.domain) {
        const h = QSAR.leverage(m.leverage, row);
        const sim = m.trainPackedFps ? QSAR.maxSimilarity(packedFp, m.trainPackedFps) : 1;
        if ((Number.isFinite(h) && h > m.domain.hStar) || sim < m.domain.similarityCutoff) {
          outside.push(m.name);
        }
      }
    }
    return { props: out, outside };
  }

  /* Models arriving from the page (or from a reopened bench) need their
     fingerprint store turned back into typed arrays once, not per molecule. */
  function hydrate(models) {
    for (const m of models) {
      if (m.trainFps && !m.trainPackedFps) {
        m.trainPackedFps = m.trainFps.map((a) => Uint32Array.from(a));
      }
      if (m.fitted && m.fitted.trees) {
        m.fitted.trees = m.fitted.trees.map((t) => ({
          feat: t.feat instanceof Int32Array ? t.feat : Int32Array.from(t.feat),
          thr: t.thr instanceof Float32Array ? t.thr : Float32Array.from(t.thr),
          left: t.left instanceof Int32Array ? t.left : Int32Array.from(t.left),
          right: t.right instanceof Int32Array ? t.right : Int32Array.from(t.right),
          value: t.value instanceof Float32Array ? t.value : Float32Array.from(t.value),
        }));
      }
      if (m.fitted && m.fitted.kind === 'knn' && m.fitted.fps) {
        m.fitted.fps = m.fitted.fps.map((a) => (a instanceof Uint32Array ? a : Uint32Array.from(a)));
      }
    }
    return models;
  }

  return { DESCRIPTORS, run, featureRow, predictAll, predictRow, packFp, hydrate, curate, buildColumns };
})();

if (typeof globalThis !== 'undefined') globalThis.Train = Train;
if (typeof module !== 'undefined' && module.exports) module.exports = Train;
