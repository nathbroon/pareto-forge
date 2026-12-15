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
