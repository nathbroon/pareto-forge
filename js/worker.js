/* The design worker. Everything expensive happens here: RDKit, conformer
   generation, the shape overlay, and the search itself. The page only sends a
   job and draws what comes back.

   Scoring is tiered, because the costly parts are not worth spending on every
   candidate:
     cheap      properties, QED, alerts, 2D similarity - every candidate
     conformer  3D shape and pharmacophore overlap - the best of each batch
     docking    run by the page, on the hits the user asks for

   Copyright (c) 2026 Nathan Brown, Croftware. MIT. */

/* eslint-disable no-restricted-globals */
const BASE = self.location.href;
const url = (p) => new URL(p, BASE).href;

importScripts(
  url('../vendor/RDKit_minimal.js'),
  url('shape.js'),
  url('chem.js'),
  url('qsar.js'),
  url('train.js'),
  url('objectives.js'),
  url('build.js'),
  url('generate.js'),
);

let oclReady = false;
function ensureOCL() {
  if (oclReady) return;
  importScripts(url('../vendor/openchemlib-full.js'));
  oclReady = true;
}

let RDKit = null;
let builder = null;
let features = null;
let qedCtx = { qedParams: null, acceptorQ: null, alertQ: null };
let reference = null;      // prepared 3D query for the shape overlay
let queryFp = null;        // Morgan fingerprint of the query, for sim2d
let startFps = [];         // fingerprints of the starting set, for novelty
let stopped = false;

const FP_DETAILS = JSON.stringify({ radius: 2, nBits: 2048 });

async function boot() {
  RDKit = await initRDKitModule({ locateFile: () => url('../vendor/RDKit_minimal.wasm') });
  features = Chem.compileFeatures(RDKit);
  builder = Build.makeBuilder(RDKit, {});
  try {
    const res = await fetch(url('../data/qed.json'));
    qedCtx = Chem.makeContext(RDKit, await res.json());
  } catch (err) {
    qedCtx = Chem.makeContext(RDKit, null);
  }
}
const booted = boot();

/* ------------------------------------------------------- fingerprints */

function fpOf(mol) {
  try {
    return mol.get_morgan_fp_as_uint8array(FP_DETAILS);
  } catch (err) {
    return null;
  }
}

const POPCOUNT = new Uint8Array(256);
for (let i = 0; i < 256; i += 1) {
  POPCOUNT[i] = (i & 1) + POPCOUNT[i >> 1];
}

function tanimoto(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let both = 0; let either = 0;
  for (let i = 0; i < a.length; i += 1) {
    both += POPCOUNT[a[i] & b[i]];
    either += POPCOUNT[a[i] | b[i]];
  }
  return either ? both / either : 0;
}

function maxSimilarity(fp, list) {
  let best = 0;
  for (let i = 0; i < list.length; i += 1) {
    const t = tanimoto(fp, list[i]);
    if (t > best) best = t;
    if (best >= 0.999) break;
  }
  return best;
}

/* ------------------------------------------------------------ 3D tier */

/* The torsion-set builder hands back a molecule whose bonds are all too long
   — aromatic C-C near 1.59 A against a real 1.39, saturated C-C near 1.82
   against 1.53. The inflation is not uniform, so a five-membered or saturated
   ring comes out visibly fatter than the benzene next to it, and its volume
   is wrong, which skews the shape score as well as the picture. MMFF94 pulls
   every bond back to chemistry and converges in well under 60 steps, so it is
   always run: a conformer nobody would recognise is not worth having fast. */
const MIN_STEPS = 60;

function conformerMolblocks(smiles, nConfs, seed) {
  ensureOCL();
  const mol = OCL.Molecule.fromSmiles(smiles);
  const generator = new OCL.ConformerGenerator(seed);
  try {
    generator.initializeConformers(mol, OCL.ConformerGenerator.STRATEGY_LIKELY_RANDOM, 60, false);
  } catch (err) {
    generator.initializeConformers(mol);
  }
  const blocks = [];
  for (let i = 0; i < nConfs; i += 1) {
    const conf = generator.getNextConformerAsMolecule();
    if (!conf) break;
    try {
      const ff = new OCL.ForceFieldMMFF94(conf, 'MMFF94s+');
      ff.minimise(MIN_STEPS);
    } catch (err) { /* no parameters for this atom type: keep what we have */ }
    blocks.push(conf.toMolfile());
  }
  return blocks;
}

function molFromBlock(molblock) {
  return RDKit.get_mol(molblock, JSON.stringify({ sanitize: true, removeHs: false }));
}

/** Prepare the 3D query the shape tier overlays onto. */
/* Each reference gets an id. Poses are stamped with the id of the reference
   they were aligned to, because a pose only means anything in that frame: if
   the query changes, an older pose is in a coordinate space of its own and
   drawing it beside the new query is nonsense. */
let refSeq = 0;

function setReference(molblock) {
  const parsed = Chem.parseMolblock(molblock);
  const mol = molFromBlock(molblock);
  const feats = Chem.featureIndices(mol, features);
  const { xyz, types } = Chem.featurePositions(feats, parsed.xyz);
  const ref = ShapeMath.prepareReference(Chem.heavyCoords(parsed), xyz, types);
  const counts = {};
  types.forEach((t) => {
    counts[Chem.FEATURE_NAMES[t]] = (counts[Chem.FEATURE_NAMES[t]] || 0) + 1;
  });
  queryFp = fpOf(mol);
  mol.delete();
  refSeq += 1;
  reference = { ref, id: refSeq };
  /* the feature points go back as well as their tally: the viewer draws them
     as the pharmacophore, which is the thing the colour score is scoring */
  return {
    nAtoms: parsed.heavy.length,
    features: counts,
    refId: reference.id,
    points: featureList(xyz, types),
  };
}

/** Feature points as a plain list the page can draw: type, name, position. */
function featureList(xyz, types) {
  const out = [];
  for (let i = 0; i < types.length; i += 1) {
    out.push({
      t: types[i],
      name: Chem.FEATURE_NAMES[types[i]],
      x: xyz[3 * i], y: xyz[3 * i + 1], z: xyz[3 * i + 2],
    });
  }
  return out;
}

/** 3D shape and colour for one candidate, with its posed molblock. */
function shapeScore(smiles, settings) {
  const blocks = conformerMolblocks(smiles, settings.nConfs || 3, settings.seed || 42);
  if (!blocks.length) return null;
  const parsed = Chem.parseMolblock(blocks[0]);
  const coordSets = blocks.map((b) => Chem.parseMolblock(b).xyz);
  const mol = molFromBlock(Chem.writeMolblock(parsed, coordSets[0], smiles));
  if (!mol || !mol.is_valid()) return null;
  try {
    const feats = Chem.featureIndices(mol, features);
    let best = null;
    coordSets.forEach((coords) => {
      const heavy = Chem.heavyCoords(parsed, coords);
      const { xyz, types } = Chem.featurePositions(feats, coords);
      const res = ShapeMath.alignConformer(
        reference.ref, heavy, xyz, types, settings.optParam, settings.maxEvals || 200,
      );
      const combined = res.shape + 0.5 * res.colour;
      if (!best || combined > best.combined) best = { combined, res, coords };
    });
    const posed = ShapeMath.poseCoordinates(
      best.coords, best.res.frame, best.res.rot, best.res.shift, reference.ref.frame,
    );
    const posedFeatures = Chem.featurePositions(feats, posed);
    return {
      shape: best.res.shape,
      colour: best.res.colour,
      refId: reference.id,
      molblock: Chem.writeMolblock(parsed, posed, smiles),
      nConfs: coordSets.length,
      points: featureList(posedFeatures.xyz, posedFeatures.types),
    };
  } catch (err) {
    return null;
  } finally {
    mol.delete();
  }
}

/* ------------------------------------------------------------- scoring */

let job = null;   // { profile, model, settings, strategy, input, params }

/* ------------------------------------------------------------ models */

/* Models trained on the page, kept here so every candidate can be scored with
   them as it is made. */
let models = [];

function setModels(list) {
  models = Train.hydrate((list || []).filter((m) => m && m.fitted));
}

/* Parse one structure for the modelling table: largest fragment, canonical
   form, descriptors and fingerprint. */
function featurise(smiles, strip) {
  let text = String(smiles || '').trim();
  if (!text) return null;
  let stripped = false;
  if (strip && text.includes('.')) {
    /* salts and mixtures: keep the largest component, which is what the
       endpoint was almost certainly measured on */
    const parts = text.split('.');
    const best = parts.reduce((a, b) => (heavyish(b) >= heavyish(a) ? b : a));
    stripped = best !== text;
    text = best;
  }
  let mol = null;
  try {
    mol = RDKit.get_mol(text);
    if (!mol || !mol.is_valid()) return null;
    return {
      smiles: mol.get_smiles(),
      props: Chem.cheapProperties(mol, qedCtx),
      fp: fpOf(mol),
      stripped,
    };
  } catch (err) {
    return null;
  } finally {
    if (mol) mol.delete();
  }
}

/* A rough heavy-atom count straight off the SMILES, good enough to pick the
   largest fragment without parsing every component. */
function heavyish(smiles) {
  return (smiles.match(/\[[^\]]*\]|Cl|Br|[BCNOSPFIbcnosp]/g) || []).length;
}

/* What this run needs computed. The profile says most of it; a model needs
   its descriptor block whether or not the profile mentions them; and a
   fingerprint is only worth making if something is going to compare it. */
let wanted = null;
let wantFp = true;

function setWanted(profile) {
  const keys = new Set((profile || []).map((p) => p.key));
  /* the table shows what the profile shows, and the score needs nothing else */
  if (models.length) for (const k of Train.DESCRIPTORS) keys.add(k);
  if (keys.has('le') || keys.has('dock')) keys.add('heavy');
  wanted = keys;
  wantFp = keys.has('sim2d') || keys.has('novelty') || models.length > 0;
}

function scoreSmiles(smiles) {
  let mol = null;
  try {
    mol = RDKit.get_mol(smiles);
    if (!mol || !mol.is_valid()) return null;
    const props = Chem.cheapProperties(mol, qedCtx, wanted);
    const fp = wantFp || queryFp || startFps.length ? fpOf(mol) : null;
    if (queryFp && fp) props.sim2d = tanimoto(fp, queryFp);
    if (startFps.length && fp) props.novelty = 1 - maxSimilarity(fp, startFps);
    let outside = null;
    if (models.length && fp) {
      const pred = Train.predictAll(models, props, fp);
      Object.assign(props, pred.props);
      if (pred.outside.length) outside = pred.outside;
    }
    return { smiles, props, fp, outside };
  } catch (err) {
    return null;
  } finally {
    if (mol) mol.delete();
  }
}

function applyModel(cand) {
  const res = Objectives.scoreOne(cand.props, job.profile, job.model);
  cand.score = res.score;
  cand.terms = res.terms;
  cand.ok = res.ok;
  cand.violations = res.violations;
  cand.pending = res.pending;
  cand.worstKey = res.worstKey;
  cand.sd = res.sd;
  return cand;
}

/** Score a batch: cheap tier for all, 3D for the most promising if the
 *  profile asks for shape or colour. */
/* Scoring is interruptible. The 3D tier is the long pole - a few hundred
   milliseconds a molecule - and while it runs the worker cannot receive a stop
   message, so checking a flag that nothing can set is no use. Every few
   molecules it gives the event loop a turn, which is what lets Stop actually
   stop. */
async function scoreBatch(list) {
  const out = [];
  const seen = new Set();
  list.forEach((smiles) => {
    if (seen.has(smiles)) return;
    seen.add(smiles);
    const c = scoreSmiles(smiles);
    if (c) out.push(applyModel(c));
  });
  const wants3d = job.profile.some((s) => s.use && (s.key === 'shape' || s.key === 'colour'));
  if (wants3d && reference) {
    const k = Math.max(1, Math.min(out.length, job.settings.shapeTop || 25));
    const order = out.slice().sort((a, b) => b.score - a.score).slice(0, k);
    for (let i = 0; i < order.length; i += 1) {
      if (stopped) break;
      /* a turn for the message queue, so a stop pressed mid-batch lands here
         rather than after the whole batch */
      if (i % 4 === 0) await new Promise((r) => { setTimeout(r, 0); });
      if (stopped) break;
      const c = order[i];
      const s = shapeScore(c.smiles, job.settings);
      if (s) {
        c.props.shape = s.shape;
        c.props.colour = s.colour;
        c.molblock = s.molblock;
        c.refId = s.refId;
        c.points = s.points;
        c.nConfs = s.nConfs;
        applyModel(c);
      } else {
        c.props.shape = 0;
        c.props.colour = 0;
        applyModel(c);
      }
    }
    /* candidates that never reached the 3D tier are marked, not scored as
       zero, so the table can say so rather than implying a bad overlay */
    out.forEach((c) => { if (c.props.shape === undefined) c.tier = 'cheap'; });
  } else if (wants3d && !reference) {
    throw new Error('Shape or Colour is being scored but no 3D query was prepared.');
  }
  return out;
}

function bestOf(list, n) {
  const ranked = Objectives.rankAll(list.slice(), job.profile, job.model);
  return ranked.slice(0, n);
}

/* ------------------------------------------------------------- the run */

function buildInput(msg) {
  const input = Object.assign({}, msg.input);
  input.caps = (input.caps && input.caps.length) ? input.caps : Build.BUILTIN_CAPS;
  input.linkers = (input.linkers && input.linkers.length) ? input.linkers : Build.BUILTIN_LINKERS;
  input.transforms = (input.transforms && input.transforms.length)
    ? input.transforms : Build.TRANSFORMS;
  return input;
}

async function run(msg) {
  stopped = false;
  job = {
    profile: msg.profile,
    model: msg.model.mode === 'expression'
      ? Object.assign({}, msg.model, {
        expression: Objectives.compileExpression(msg.model.expressionSource || '0'),
      })
      : msg.model,
    settings: msg.settings || {},
    strategy: msg.strategy,
  };
  setWanted(msg.profile);
  const strategy = Generate.STRATEGIES[msg.strategy];
  if (!strategy) throw new Error(`Unknown strategy "${msg.strategy}".`);
  const input = buildInput(msg);

  /* fingerprints of the starting set, so novelty means "away from here" */
  startFps = [];
  if (msg.settings.noveltyFrom && msg.settings.noveltyFrom.length) {
    msg.settings.noveltyFrom.slice(0, 500).forEach((s) => {
      let m = null;
      try {
        m = RDKit.get_mol(s);
        if (m && m.is_valid()) startFps.push(fpOf(m));
      } catch (err) { /* skip */ } finally { if (m) m.delete(); }
    });
  }

  const rnd = Generate.mulberry32(msg.settings.seed || 42);
  const ctx = {
    builder, input, params: msg.params || {}, rnd, best: bestOf, RDKit,
  };
  /* Probes, the library and earlier designs are scored first, on the same
     profile as everything else, and keep whatever their file said about them:
     an imported measurement is not something to recalculate. */
  const preloaded = [];
  if (msg.preload && msg.preload.length) {
    const given = new Map(msg.preload.map((r) => [r.smiles, r]));
    const scored = await scoreBatch(msg.preload.map((r) => r.smiles));
    for (const c of scored) {
      const src = given.get(c.smiles);
      if (!src) continue;
      c.origin = src.origin;
      Object.assign(c.props, src.props || {});
      applyModel(c);
      preloaded.push(c);
    }
    self.postMessage({
      type: 'progress',
      stage: `scored ${preloaded.length} from the probes and sets`,
      scored: preloaded.length,
      seconds: 0,
    });
  }

  const gen = strategy.run(ctx);
  let sendBack;
  let total = 0;
  /* every scored candidate is kept here as well as inside the strategy: a run
     that is stopped part-way never reaches the strategy's return value, and
     the work done so far should still come back */
  const collected = preloaded.slice();
  let step = gen.next();
  const started = Date.now();
  while (!step.done) {
    if (stopped) break;
    const req = step.value || {};
    let scored = [];
    if (req.propose && req.propose.length) {
      scored = await scoreBatch(req.propose);
      for (const c of scored) if (!c.origin) c.origin = 'design';
      total += scored.length;
      collected.push(...scored);
    }
    const top = scored.length ? bestOf(scored, 1)[0] : null;
    self.postMessage({
      type: 'progress',
      stage: req.stage || '',
      done: req.done || 0,
      totalSteps: req.total || 0,
      scored: total,
      seconds: (Date.now() - started) / 1000,
      bestScore: top ? top.score : null,
    });
    /* let the event loop run so a stop message can land */
    await new Promise((r) => setTimeout(r, 0));
    sendBack = scored;
    step = gen.next(sendBack);
  }
  /* a finished strategy returns its own population, which knows nothing of
     the probes and sets: put them back in */
  const produced = step.done && Array.isArray(step.value) ? step.value : collected;
  const returned = preloaded.length ? preloaded.concat(produced) : produced;
  const seenSmiles = new Set();
  const all = returned.filter((c) => {
    if (!c || seenSmiles.has(c.smiles)) return false;
    seenSmiles.add(c.smiles);
    return true;
  });
  const keep = Objectives.rankAll(all, job.profile, job.model)
    .slice(0, msg.settings.keep || 2000);
  self.postMessage({
    type: 'done',
    stopped,
    scored: total,
    seconds: (Date.now() - started) / 1000,
    results: keep.map((c) => ({
      smiles: c.smiles,
      props: c.props,
      score: c.score,
      terms: c.terms,
      ok: c.ok,
      violations: c.violations,
      front: c.front,
      pending: c.pending,
      crowd: c.crowd === Infinity ? null : c.crowd,
      rank: c.rank,
      sd: c.sd,
      tier: c.tier,
      origin: c.origin || 'design',
      refId: c.refId || null,
      outside: c.outside || null,
      molblock: c.molblock,
      points: c.points,
    })),
  });
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (msg.cmd === 'stop') { stopped = true; return; }
  await booted;
  try {
    switch (msg.cmd) {
      case 'init':
        self.postMessage({ type: 'ready', version: RDKit.version() });
        break;
      case 'reference':
        self.postMessage({ type: 'reference', info: setReference(msg.molblock) });
        break;
      case 'conformer': {
        const blocks = conformerMolblocks(msg.smiles, msg.nConfs || 1, msg.seed || 42);
        self.postMessage({ type: 'conformer', id: msg.id, molblock: blocks[0] || '' });
        break;
      }
      case 'overlay': {
        /* one molecule through the 3D tier on demand, for a viewer window */
        if (!reference) throw new Error('There is no 3D query to overlay against yet.');
        const res = shapeScore(msg.smiles, msg.settings || {});
        self.postMessage({
          type: 'overlay', id: msg.id, smiles: msg.smiles, result: res,
        });
        break;
      }
      case 'harvest': {
        const pools = builder.harvest(msg.smilesList, msg.limits);
        self.postMessage({ type: 'harvest', pools });
        break;
      }
      case 'canon': {
        const out = msg.smilesList.map((s) => builder.canon(s));
        self.postMessage({ type: 'canon', id: msg.id, smiles: out });
        break;
      }
      case 'score': {
        /* one-off rescoring of a set already in hand, after a profile edit */
        job = {
          profile: msg.profile,
          model: msg.model.mode === 'expression'
            ? Object.assign({}, msg.model, {
              expression: Objectives.compileExpression(msg.model.expressionSource || '0'),
            })
            : msg.model,
          settings: msg.settings || {},
        };
        setWanted(msg.profile);
        const cands = msg.candidates.map((c) => applyModel(c));
        const ranked = Objectives.rankAll(cands, job.profile, job.model);
        self.postMessage({ type: 'rescored', results: ranked });
        break;
      }
      case 'bench': {
        /* How fast this machine is, measured rather than assumed: the
           estimate on the run button is only worth having if it is about the
           machine in front of the person. */
        setWanted(msg.profile);
        const probes = ['CCOc1ccccc1C(=O)N', 'CC(=O)Nc1ccc(O)cc1', 'Cc1ccccc1C(=O)O',
          'CC(C)Cc1ccc(cc1)C(C)C(O)=O', 'COc1ccc2cc(ccc2c1)C(C)C(O)=O'];
        /* warm up first: the first few calls pay for caches that the rest of
           the run will not */
        for (let i = 0; i < 12; i += 1) scoreSmiles(probes[i % probes.length]);
        const t0 = Date.now();
        let n = 0;
        while (Date.now() - t0 < 350) {
          scoreSmiles(probes[n % probes.length]);
          n += 1;
        }
        const cheap = Math.max(50, Math.round(n / ((Date.now() - t0) / 1000)));
        let shape = null;
        if (reference) {
          const s0 = Date.now();
          shapeScore(probes[0], { nConfs: msg.nConfs || 3, seed: 42 });
          shape = Math.max(0.2, 1000 / Math.max(1, Date.now() - s0));
        }
        self.postMessage({ type: 'bench', cheap, shape });
        break;
      }
      case 'models':
        setModels(msg.models);
        self.postMessage({ type: 'models', n: models.length });
        break;
      case 'predict': {
        /* score molecules that are already in hand with the models that are
           switched on — used after a model is trained, so the hits on screen
           pick up the new column without another design run */
        const out = msg.candidates.map((c) => {
          const parsed = featurise(c.smiles, false);
          if (!parsed) return { smiles: c.smiles, props: {} };
          const pred = Train.predictAll(models, parsed.props, parsed.fp);
          return { smiles: c.smiles, props: pred.props, outside: pred.outside.length ? pred.outside : null };
        });
        self.postMessage({ type: 'predicted', results: out });
        break;
      }
      case 'train': {
        const result = Train.run(msg.job, {
          featurise,
          progress: (stage, frac) => self.postMessage({ type: 'train-progress', stage, frac }),
        });
        setModels(models.filter((m) => m.name !== result.model.name).concat([
          Object.assign({}, result.model, { on: true }),
        ]));
        self.postMessage({ type: 'trained', model: result.model, report: result.report });
        break;
      }
      case 'run':
        await run(msg);
        break;
      default:
        break;
    }
  } catch (err) {
    self.postMessage({ type: 'error', error: err && err.message ? err.message : String(err) });
  }
};
