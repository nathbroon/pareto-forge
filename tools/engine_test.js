/* Runs the design engine outside a browser, on Node, so the chemistry and the
   search can be tested without a page. The modules are written as classic
   scripts on purpose - the worker loads them with importScripts and this
   harness loads the same files with runInThisContext, so both see identical
   code.
     node tools/engine_test.js
   Exits non-zero on the first failure; tools/ci_check.py runs it on every push.
*/
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const load = (p) => vm.runInThisContext(fs.readFileSync(path.join(root, p), 'utf8'), { filename: p });

const failures = [];
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    console.log(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`);
    failures.push(name);
  }
}

const initRDKitModule = require(path.join(root, 'vendor/RDKit_minimal.js'));

(async () => {
  load('js/chem.js');
  load('js/objectives.js');
  load('js/build.js');
  load('js/generate.js');
  load('js/shape.js');
  load('js/qsar.js');
  load('js/train.js');

  const RDKit = await initRDKitModule();
  console.log(`RDKit ${RDKit.version()}`);

  const qed = JSON.parse(fs.readFileSync(path.join(root, 'data/qed.json'), 'utf8'));
  const ctx = Chem.makeContext(RDKit, qed);
  const builder = Build.makeBuilder(RDKit, {});

  console.log('\nproperties');
  const m = RDKit.get_mol('CCOc1ccc(C(=O)NC)cc1');
  const props = Chem.cheapProperties(m, ctx);
  check('molecular weight', Math.abs(props.mw - 179.2) < 0.5, String(props.mw));
  check('QED in range', props.qed > 0 && props.qed < 1, String(props.qed));
  check('logS computed', Number.isFinite(props.logs), String(props.logs));
  check('complexity near simple', props.sync > 1 && props.sync < 3, String(props.sync));
  check('no alerts on a benign amide', props.alerts === 0, String(props.alerts));

  console.log('\nconstruction');
  check('canonical SMILES', builder.canon('C1=CC=CC=C1C') === 'Cc1ccccc1', builder.canon('C1=CC=CC=C1C'));
  check('rejects a dummy-bearing product', !builder.acceptable('[*:1]c1ccccc1'));
  check('rejects a tiny fragment', !builder.acceptable('CC'));
  const rnd = Generate.mulberry32(7);
  const grown = builder.grow('c1ccc2[nH]ccc2c1', '[*:1]C(=O)N', rnd);
  check('grow makes something valid', !!grown && builder.acceptable(grown), String(grown));
  const swapped = builder.swap('CCOc1ccc(C(=O)NC)cc1', '[*:1]C(F)(F)F', rnd);
  check('swap makes something valid', !!swapped, String(swapped));
  const trimmed = builder.trim('CCOc1ccc(C(=O)NC)cc1', rnd);
  check('trim makes something valid', !!trimmed, String(trimmed));
  const crossed = builder.crossover('CCOc1ccc(C(=O)NC)cc1', 'Clc1ccc(CN2CCOCC2)cc1', rnd);
  check('crossover makes something valid', !!crossed, String(crossed));
  const hopped = builder.hop('CCOc1ccc(C(=O)NC)cc1', '[*:1]c1ccc([*:2])nc1', rnd);
  check('scaffold hop makes something valid', !!hopped, String(hopped));
  const linked = builder.link('c1ccccc1', 'c1ccncc1', '[*:1]C(=O)N[*:2]', rnd);
  check('link makes something valid', !!linked, String(linked));
  const tet = builder.transform('OC(=O)c1ccccc1', Build.TRANSFORMS[0][1]);
  check('acid to tetrazole fires', tet.length === 1 && tet[0].includes('nnn'), JSON.stringify(tet));
  const harvest = builder.harvest(['CCOc1ccc(C(=O)NC)cc1', 'Clc1ccc(CN2CCOCC2)cc1']);
  check('harvest finds caps', harvest.caps.length > 5, String(harvest.caps.length));
  check('harvest finds linkers', harvest.linkers.length > 0, String(harvest.linkers.length));

  console.log('\nobjectives');
  const profile = Objectives.buildProfile(
    ['mw', 'clogp', 'tpsa', 'hbd', 'hba', 'rotb', 'fsp3', 'qed', 'sync', 'alerts'],
    'oral', Chem.PROPERTY_LABELS,
  );
  const geo = Objectives.scoreOne(props, profile, { mode: 'geometric' });
  check('geometric score in range', geo.score > 0 && geo.score <= 1, String(geo.score));
  const prob = Objectives.scoreOne(props, profile, { mode: 'probabilistic' });
  check('probabilistic score in range', prob.score >= 0 && prob.score <= 1, String(prob.score));
  const rpn = Objectives.compileExpression('qed*3 - 0.4*sync + max(0, 2 - hbd)');
  check('expression keys found', Objectives.expressionKeys(rpn).join(',') === 'qed,sync,hbd',
    Objectives.expressionKeys(rpn).join(','));
  const ev = Objectives.evalExpression(rpn, props);
  const expected = props.qed * 3 - 0.4 * props.sync + Math.max(0, 2 - props.hbd);
  check('expression evaluates', Math.abs(ev - expected) < 1e-9, `${ev} vs ${expected}`);
  check('unary minus', Math.abs(Objectives.evalExpression(
    Objectives.compileExpression('-mw/heavy'), props,
  ) + props.mw / props.heavy) < 1e-9);
  const vecs = [[1, 0], [0, 1], [0.5, 0.5], [0, 0]];
  const { rank } = Objectives.paretoFronts(vecs);
  check('Pareto front identified', rank[0] === 0 && rank[1] === 0 && rank[3] > 0,
    JSON.stringify([...rank]));
  check('hard filter rejects', !Objectives.feasible(700, { hard: true, hi_hard: 500 }));

  console.log('\nsearch strategies');
  const job = { profile, model: { mode: 'geometric' } };
  const scoreBatch = (list) => {
    const out = [];
    const seen = new Set();
    list.forEach((s) => {
      if (seen.has(s)) return;
      seen.add(s);
      let mol = null;
      try {
        mol = RDKit.get_mol(s);
        if (!mol || !mol.is_valid()) return;
        const p = Chem.cheapProperties(mol, ctx);
        const res = Objectives.scoreOne(p, job.profile, job.model);
        out.push({ smiles: s, props: p, score: res.score, ok: res.ok, violations: res.violations });
      } catch (err) { /* skip */ } finally { if (mol) mol.delete(); }
    });
    return out;
  };
  const best = (list, n) => Objectives.rankAll(list.slice(), job.profile, job.model).slice(0, n);

  const drive = (name, strategy, input, params) => {
    const gen = strategy.run({
      builder, input, params, rnd: Generate.mulberry32(11), best, RDKit,
    });
    let step = gen.next();
    let batches = 0;
    while (!step.done && batches < 60) {
      const req = step.value || {};
      const scored = req.propose ? scoreBatch(req.propose) : [];
      batches += 1;
      step = gen.next(scored);
    }
    const res = step.value || [];
    console.log(`  ${name}: ${res.length} scored in ${batches} batches,`
      + ` best ${res.length ? best(res, 1)[0].score.toFixed(3) : 'n/a'}`);
    return res;
  };

  const seeds = ['CCOc1ccc(C(=O)NC)cc1', 'Clc1ccc(CN2CCOCC2)cc1', 'c1ccc2[nH]ccc2c1'];
  const lib = drive('library', Generate.STRATEGIES.library,
    { library: seeds.concat(['CC(=O)Nc1ccc(O)cc1', 'CN1CCN(c2ccccc2)CC1']) }, {});
  check('library scores every entry', lib.length === 5, String(lib.length));

  const enu = drive('enumerate', Generate.STRATEGIES.enumerate, {
    scaffold: '[*:1]c1ccc(C(=O)N[*:2])cc1',
    rgroups: [['[*:1]C', '[*:1]Cl', '[*:1]OC'], ['[*:1]C1CC1', '[*:1]c1ccccc1']],
    caps: Build.BUILTIN_CAPS,
  }, { maxCandidates: 50 });
  check('enumeration fills the cross product', enu.length === 6, String(enu.length));

  const gro = drive('grow', Generate.STRATEGIES.grow,
    { seeds: ['c1ccc2[nH]ccc2c1'], caps: Build.BUILTIN_CAPS }, { rounds: 2, beam: 5, perParent: 12 });
  check('growing produces hits', gro.length > 5, String(gro.length));
  check('growing grows', gro.every((c) => c.props.heavy >= 9));

  const trn = drive('transform', Generate.STRATEGIES.transform,
    { seeds, transforms: Build.TRANSFORMS }, { depth: 2, beam: 5 });
  check('transform scan produces hits', trn.length > 5, String(trn.length));

  const lnk = drive('link', Generate.STRATEGIES.link,
    { seeds: ['c1ccccc1O', 'c1ccncc1'], linkers: Build.BUILTIN_LINKERS }, {});
  check('linking produces hits', lnk.length > 2, String(lnk.length));

  const rxn = drive('reaction', Generate.STRATEGIES.reaction, {
    reaction: '[c:1][OH].[C:2](=O)[OH]>>[c:1]OC(=O)[C:2]',
    reagents: [['Oc1ccccc1', 'Oc1ccncc1'], ['OC(=O)C', 'OC(=O)CC']],
  }, { maxCandidates: 20 });
  check('reaction enumeration produces hits', rxn.length >= 2, String(rxn.length));

  const dn = drive('denovo', Generate.STRATEGIES.denovo,
    { seeds, caps: Build.BUILTIN_CAPS, linkers: Build.BUILTIN_LINKERS, transforms: Build.TRANSFORMS },
    { population: 30, generations: 5, elite: 0.2 });
  check('de novo explores', dn.length > 40, String(dn.length));
  const dnBest = best(dn, 1)[0];
  const seedBest = best(scoreBatch(seeds), 1)[0];
  check('de novo improves on the seeds', dnBest.score >= seedBest.score,
    `${dnBest.score.toFixed(3)} vs ${seedBest.score.toFixed(3)}`);
  check('every de novo hit is a real molecule', dn.every((c) => builder.canon(c.smiles) === c.smiles));
  check('de novo hits are unique', new Set(dn.map((c) => c.smiles)).size === dn.length);


  /* ------------------------------------------------- modelling ------- */

  console.log('\nmodelling');
  {
    /* A model is built on real molecules with a known answer: cLogP from
       RDKit, which the descriptor block contains, so a sound pipeline must
       recover it and a scrambled one must not. */
    const lines = fs.readFileSync(path.join(root, 'data/nci_diverse_300.smi'), 'utf8')
      .split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean);
    const env = {
      featurise: (smiles, strip) => {
        let text = strip && smiles.includes('.')
          ? smiles.split('.').sort((a, b) => b.length - a.length)[0]
          : smiles;
        let mol = null;
        try {
          mol = RDKit.get_mol(text);
          if (!mol || !mol.is_valid()) return null;
          return {
            smiles: mol.get_smiles(),
            props: Chem.cheapProperties(mol, ctx),
            fp: mol.get_morgan_fp_as_uint8array(JSON.stringify({ radius: 2, nBits: 2048 })),
            stripped: text !== smiles,
          };
        } catch (err) {
          return null;
        } finally {
          if (mol) mol.delete();
        }
      },
      progress: () => {},
    };
    const rows = [];
    for (const smi of lines) {
      const f = env.featurise(smi, true);
      if (f) rows.push({ smiles: f.smiles, y: f.props.clogp });
    }
    check('the training table parses', rows.length > 250, String(rows.length));

    const out = Train.run({
      name: 'clogp', endpoint: 'clogp', task: 'regression', algo: 'forest',
      split: 'random', testFraction: 0.25, folds: 3, nTrees: 80, yRandom: 3,
      seed: 42, rows,
    }, env);
    const rep = out.report;
    check('a forest recovers a property it can see', rep.external.q2 > 0.6,
      `Q2ext ${rep.external.q2.toFixed(3)}`);
    check('cross-validation agrees with the held-out set',
      Math.abs(rep.cv.q2 - rep.external.q2) < 0.35,
      `${rep.cv.q2.toFixed(2)} vs ${rep.external.q2.toFixed(2)}`);
    check('out-of-bag estimate is computed', Number.isFinite(rep.oob.q2), String(rep.oob.q2));
    check('scrambling the response destroys the model', rep.scramble.mean < 0.2,
      `scrambled Q2 ${rep.scramble.mean.toFixed(2)}`);
    check('the test set is split off and kept out',
      rep.nTrain + rep.nTest === rep.n && rep.nTest > 40, `${rep.nTrain}/${rep.nTest}`);
    check('an applicability domain is stated',
      rep.domain.hStar > 0 && rep.domain.similarityCutoff > 0,
      `h* ${rep.domain.hStar.toFixed(3)}, sim ${rep.domain.similarityCutoff.toFixed(2)}`);
    check('leverage is finite for the test set',
      rep.points.test.every((q) => Number.isFinite(q.h)));
    check('the model reports what it leans on',
      rep.importance.length > 0 && rep.importance[0].value > 0, JSON.stringify(rep.importance[0]));

    /* the same molecule, predicted through the saved model rather than the
       table it was trained on */
    const model = Object.assign({}, out.model, { on: true });
    Train.hydrate([model]);
    const probe = env.featurise(rows[0].smiles, false);
    const pred = Train.predictAll([model], probe.props, probe.fp);
    check('a trained model predicts a fresh molecule',
      Number.isFinite(pred.props['m:clogp']), JSON.stringify(pred.props));
    check('a prediction is close to the truth',
      Math.abs(pred.props['m:clogp'] - rows[0].y) < 2.5,
      `${pred.props['m:clogp'].toFixed(2)} vs ${rows[0].y.toFixed(2)}`);
    const far = Train.predictAll([model], env.featurise('[Pt](Cl)(Cl)(N)N').props,
      env.featurise('[Pt](Cl)(Cl)(N)N').fp);
    check('something unlike the training set is flagged as an extrapolation',
      far.outside.includes('clogp'), JSON.stringify(far.outside));

    /* a classifier on the same data, cut at the median */
    const sorted = rows.map((r) => r.y).sort((a, b) => a - b);
    const cut = sorted[Math.floor(sorted.length / 2)];
    const cls = Train.run({
      name: 'greasy', endpoint: 'clogp', task: 'classification', algo: 'forest',
      split: 'random', testFraction: 0.25, folds: 3, nTrees: 80, yRandom: 0,
      seed: 7, threshold: cut, rows,
    }, env);
    check('a classifier separates the classes', cls.report.external.auc > 0.75,
      `AUC ${cls.report.external.auc.toFixed(3)}`);
    check('classification reports MCC and balanced accuracy',
      Number.isFinite(cls.report.external.mcc) && Number.isFinite(cls.report.external.balanced),
      `${cls.report.external.mcc.toFixed(2)} / ${cls.report.external.balanced.toFixed(2)}`);

    /* ridge and neighbours, as baselines */
    for (const algo of ['ridge', 'knn']) {
      const alt = Train.run({
        name: algo, endpoint: 'clogp', task: 'regression', algo,
        split: 'random', testFraction: 0.25, folds: 3, yRandom: 0, seed: 42, rows,
      }, env);
      check(`${algo} trains and predicts`, Number.isFinite(alt.report.external.q2),
        `Q2ext ${alt.report.external.q2.toFixed(3)}`);
    }

    /* the statistics themselves, against values worked out by hand */
    const obs = [1, 2, 3, 4, 5];
    const perfect = QSAR.stats(obs, obs, 3);
    check('a perfect fit scores one', Math.abs(perfect.q2 - 1) < 1e-12 && Math.abs(perfect.k - 1) < 1e-12);
    check('the acceptability criteria all pass on it', QSAR.acceptability(perfect).passed === 6);
    const flat = QSAR.stats(obs, [3, 3, 3, 3, 3], 3);
    check('predicting the mean scores zero', Math.abs(flat.q2) < 1e-12, String(flat.q2));
    check('AUC of a perfect ranking is one',
      QSAR.auc([0, 0, 1, 1], [0.1, 0.2, 0.8, 0.9]) === 1);
    check('AUC of a reversed ranking is zero',
      QSAR.auc([0, 0, 1, 1], [0.9, 0.8, 0.2, 0.1]) === 0);
  }

  console.log('\nreproducibility');
  const again = drive('denovo (same seed)', Generate.STRATEGIES.denovo,
    { seeds, caps: Build.BUILTIN_CAPS, linkers: Build.BUILTIN_LINKERS, transforms: Build.TRANSFORMS },
    { population: 30, generations: 5, elite: 0.2 });
  check('same seed, same best hit', best(again, 1)[0].smiles === dnBest.smiles,
    `${best(again, 1)[0].smiles} vs ${dnBest.smiles}`);

  console.log(failures.length ? `\n${failures.length} failed: ${failures.join(', ')}` : '\nall checks passed');
  process.exit(failures.length ? 1 : 0);
})().catch((err) => {
  console.error('harness error:', err);
  process.exit(2);
});
