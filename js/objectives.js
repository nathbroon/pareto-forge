/* The multi-objective part: how a profile is defined, and how a set of
   candidates is ranked against it.

   Six ways to say what "better" means, all over the same objective list:

     desirability   each property gets a four-point curve; the scores combine
                    as a weighted geometric mean (the default), a weighted
                    sum, or the worst term alone (Chebyshev)
     probabilistic  each property carries an uncertainty; the score is the
                    chance that the molecule really does sit inside every
                    window, and candidates whose chance cannot be separated
                    given that uncertainty are reported as tied
     pareto         no weights at all: candidates are sorted into
                    non-dominated fronts (NSGA-II) and spread out within a
                    front by crowding distance
     reference      distance from an ideal vector in normalised property space
     expression     an arithmetic expression over the property keys
     constraints    any objective can also be a hard filter, and infeasible
                    candidates always rank behind feasible ones

   Copyright (c) 2026 Nathan Brown, Croftware. MIT. */

/* --------------------------------------------------------- the profile */

/* A profile is a list of objectives:
     { key, use, weight, hard,
       lo_hard, lo_ideal, hi_ideal, hi_hard,   // the curve
       sigma,                                   // for probabilistic scoring
       dir }                                    // 'hi' | 'lo' | 'mid'
   `use` false leaves the property computed and reported but unscored. */

const DEFAULT_CURVES = {
  mw: [150, 250, 420, 550, 1],
  clogp: [-1, 1, 3.5, 5, 1],
  logs: [-6.5, -4.5, 1, null, 0.7],
  tpsa: [10, 40, 95, 140, 0.8],
  hbd: [null, 0, 2, 5, 0.5],
  hba: [null, 0, 7, 10, 0.5],
  rotb: [null, 0, 6, 10, 0.5],
  rings: [null, 1, 4, 6, 0.3],
  rings_ar: [null, 1, 3, 4, 0.4],
  hetero: [null, 1, 8, 12, 0.2],
  fsp3: [0.05, 0.25, 1, null, 0.6],
  heavy: [10, 16, 32, 42, 0.5],
  stereo: [null, 0, 2, 5, 0.3],
  spiro: [null, 0, 1, 3, 0.2],
  bridge: [null, 0, 2, 4, 0.2],
  amide: [null, 0, 3, 6, 0.1],
  mr: [40, 60, 120, 150, 0.2],
  asa: [40, 60, 150, 190, 0.2],
  qed: [0.1, 0.55, 1, null, 1],
  sync: [null, 1, 3.5, 6, 0.8],
  alerts: [null, 0, 0, 2, 1],
  shape: [0.2, 0.55, 1, null, 1.5],
  colour: [0, 0.35, 1, null, 0.8],
  sim2d: [0, 0.3, 1, null, 0.5],
  novelty: [0, 0.3, 1, null, 0.5],
  dock: [-4, -12, -20, null, 1.5],
  le: [0, 0.3, 1, null, 1],
};

/* Default uncertainty per property, in that property's own units. These are
   deliberately conservative stand-ins for a real model's error - a prediction
   you trust to a tenth of a log unit should say so in the profile. */
const DEFAULT_SIGMA = {
  mw: 0, heavy: 0, hbd: 0, hba: 0, rotb: 0, rings: 0, rings_ar: 0, hetero: 0,
  stereo: 0, spiro: 0, bridge: 0, amide: 0, alerts: 0,
  clogp: 0.6, logs: 0.9, tpsa: 6, mr: 4, asa: 6, fsp3: 0.05,
  qed: 0.05, sync: 0.8, shape: 0.05, colour: 0.07, sim2d: 0.03,
  novelty: 0.03, dock: 1.5, le: 0.05,
};

const PRESETS = {
  oral: { label: 'Oral, small molecule', over: {} },
  'lead-like': {
    label: 'Lead-like',
    over: {
      mw: [150, 200, 350, 420, 1],
      clogp: [-1, 0, 3, 4, 1],
      rotb: [null, 0, 5, 8, 0.6],
      heavy: [10, 14, 26, 32, 1],
    },
  },
  fragment: {
    label: 'Fragment',
    over: {
      mw: [80, 120, 250, 320, 1],
      clogp: [-1, 0, 2.5, 3.5, 1],
      hbd: [null, 0, 2, 3, 0.5],
      rotb: [null, 0, 3, 5, 0.6],
      heavy: [6, 10, 20, 25, 1],
      qed: [null, 0.3, 1, null, 0.4],
    },
  },
  cns: {
    label: 'CNS-penetrant',
    over: {
      mw: [150, 200, 360, 420, 1],
      clogp: [0.5, 1.5, 3.5, 4.5, 1],
      tpsa: [5, 20, 70, 90, 1.2],
      hbd: [null, 0, 1, 2, 1],
      rotb: [null, 0, 5, 8, 0.6],
      logs: [-5.5, -4, 1, null, 0.6],
    },
  },
  'beyond-ro5': {
    label: 'Beyond rule of five',
    over: {
      mw: [300, 500, 900, 1100, 0.6],
      clogp: [0, 1.5, 6, 8, 0.6],
      tpsa: [40, 70, 200, 260, 0.6],
      hbd: [null, 0, 6, 10, 0.4],
      rotb: [null, 0, 15, 22, 0.3],
      heavy: [25, 35, 65, 80, 0.4],
    },
  },
  'fragment-growing': {
    label: 'Fragment growing (shape-led)',
    over: {
      shape: [0.3, 0.65, 1, null, 2],
      colour: [0, 0.4, 1, null, 1.2],
      mw: [150, 200, 400, 480, 0.8],
      clogp: [-1, 0.5, 3.5, 4.5, 0.8],
      le: [0.1, 0.33, 1, null, 1.5],
    },
  },
};

/** Build a profile for a list of property keys. */
function buildProfile(keys, presetName, labels) {
  const preset = PRESETS[presetName] ? PRESETS[presetName].over : {};
  return keys.map((key) => {
    const c = preset[key] || DEFAULT_CURVES[key] || [null, null, null, null, 0];
    const meta = (labels || {})[key] || [key, key, 2, 'mid'];
    return {
      key,
      short: meta[0],
      label: meta[1],
      decimals: meta[2],
      dir: meta[3],
      use: (Number(c[4]) || 0) > 0,
      hard: false,
      lo_hard: c[0], lo_ideal: c[1], hi_ideal: c[2], hi_hard: c[3],
      weight: Number(c[4]) || 0,
      sigma: DEFAULT_SIGMA[key] === undefined ? 0 : DEFAULT_SIGMA[key],
    };
  });
}

/* ----------------------------------------------------------- one property */

/** Piecewise-linear desirability: 1 inside the ideal window, falling to 0 at
 *  the hard limit, flat where a side has no limit. */
function desirability(value, spec) {
  if (value === null || value === undefined || Number.isNaN(value)) return 0;
  const { lo_hard: lh, lo_ideal: li, hi_ideal: hi, hi_hard: hh } = spec;
  if (li !== null && li !== undefined && value < li) {
    if (lh === null || lh === undefined) return 1;
    if (value <= lh) return 0;
    return li - lh <= 0 ? 1 : (value - lh) / (li - lh);
  }
  if (hi !== null && hi !== undefined && value > hi) {
    if (hh === null || hh === undefined) return 1;
    if (value >= hh) return 0;
    return hh - hi <= 0 ? 1 : (hh - value) / (hh - hi);
  }
  return 1;
}

/** Is this value inside the hard limits? Objectives marked `hard` turn their
 *  limits into a filter the candidate has to pass. */
function feasible(value, spec) {
  if (!spec.hard) return true;
  if (value === null || value === undefined || Number.isNaN(value)) return false;
  const { lo_hard: lh, hi_hard: hh } = spec;
  if (lh !== null && lh !== undefined && value < lh) return false;
  if (hh !== null && hh !== undefined && value > hh) return false;
  return true;
}

/* The normal CDF, by Abramowitz & Stegun 7.1.26 on erf. */
function erf(x) {
  const s = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t
    - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}

function normCdf(z) {
  return 0.5 * (1 + erf(z / Math.SQRT2));
}

/** The chance that the true value sits inside the ideal window, given a
 *  prediction and its standard error. With sigma 0 this is the desirability
 *  rounded to pass or fail, so the two models agree at the limit. */
function chanceInRange(value, spec) {
  if (value === null || value === undefined || Number.isNaN(value)) return 0;
  const sigma = Number(spec.sigma) || 0;
  const lo = spec.lo_ideal === null || spec.lo_ideal === undefined ? -Infinity : spec.lo_ideal;
  const hi = spec.hi_ideal === null || spec.hi_ideal === undefined ? Infinity : spec.hi_ideal;
  if (sigma <= 0) return value >= lo && value <= hi ? 1 : desirability(value, spec);
  const pLo = lo === -Infinity ? 0 : normCdf((lo - value) / sigma);
  const pHi = hi === Infinity ? 1 : normCdf((hi - value) / sigma);
  return Math.max(0, Math.min(1, pHi - pLo));
}

/* ------------------------------------------------------- the whole profile */

/** Weighted combination of per-property desirabilities.
 *  mode: 'geometric' | 'sum' | 'worst' */
function desirabilityScore(props, profile, mode) {
  let num = 0; let wsum = 0; let lsum = 0; let worst = 1; let worstKey = null;
  const d = {};
  profile.forEach((spec) => {
    if (!spec.use) return;
    /* a property that has not been computed yet - a candidate that never
       reached the 3D tier - is left out of the score rather than counted as a
       zero, which would say the overlay was bad when it was never tried */
    if (props[spec.key] === undefined) return;
    const di = desirability(props[spec.key], spec);
    d[spec.key] = di;
    const w = Number(spec.weight) || 0;
    if (w <= 0) return;
    wsum += w;
    num += w * di;
    lsum += w * Math.log(Math.max(di, 1e-13));
    const adj = 1 - (1 - di) * (w / Math.max(w, 1));
    if (adj < worst) { worst = adj; worstKey = spec.key; }
  });
  if (wsum <= 0) return { score: 1, terms: d, worstKey: null };
  let score;
  if (mode === 'sum') score = num / wsum;
  else if (mode === 'worst') score = worst;
  else score = Math.exp(lsum / wsum);
  return { score, terms: d, worstKey };
}

/** Chance that every scored objective is met at once, treating the per-property
 *  errors as independent. The weight raises or lowers how much a term counts,
 *  as an exponent, so a weight of 0.5 is "half as decisive". */
function probabilisticScore(props, profile) {
  let lsum = 0; let wsum = 0; let anyUncertain = false;
  const terms = {};
  profile.forEach((spec) => {
    if (!spec.use) return;
    if (props[spec.key] === undefined) return;
    const p = chanceInRange(props[spec.key], spec);
    terms[spec.key] = p;
    const w = Number(spec.weight) || 0;
    if (w <= 0) return;
    if ((Number(spec.sigma) || 0) > 0) anyUncertain = true;
    wsum += w;
    lsum += w * Math.log(Math.max(p, 1e-13));
  });
  if (wsum <= 0) return { score: 1, terms, sd: 0 };
  const score = Math.exp(lsum);
  /* A crude spread on the score itself: how much it moves if every term is
     shifted by its own one-sigma. Used only to mark ties in the table. */
  let lo = 0;
  profile.forEach((spec) => {
    if (!spec.use || (Number(spec.weight) || 0) <= 0) return;
    const p = terms[spec.key];
    lo += Math.pow(Math.min(p, 1 - p), 2);
  });
  return { score, terms, sd: Math.sqrt(lo) / Math.max(1, wsum), uncertain: anyUncertain };
}

/** Weighted distance from an ideal vector, mapped to 0..1. The ideal is the
 *  middle of each objective's window; the scale is the window's own width, so
 *  no external normalisation is needed. */
function referenceScore(props, profile, metric) {
  let acc = 0; let wsum = 0; let worst = 0;
  const terms = {};
  profile.forEach((spec) => {
    if (!spec.use) return;
    const v = props[spec.key];
    if (v === null || v === undefined || Number.isNaN(v)) return;
    const lo = spec.lo_ideal === null || spec.lo_ideal === undefined ? spec.hi_ideal : spec.lo_ideal;
    const hi = spec.hi_ideal === null || spec.hi_ideal === undefined ? spec.lo_ideal : spec.hi_ideal;
    if (lo === null || hi === null) return;
    const mid = (lo + hi) / 2;
    const span = Math.max(1e-9, Math.abs(hi - lo) / 2
      + Math.abs((spec.hi_hard === null || spec.hi_hard === undefined ? hi : spec.hi_hard) - hi)
      + Math.abs(lo - (spec.lo_hard === null || spec.lo_hard === undefined ? lo : spec.lo_hard)));
    const t = Math.abs(v - mid) / span;
    terms[spec.key] = Math.max(0, 1 - t);
    const w = Number(spec.weight) || 0;
    if (w <= 0) return;
    wsum += w;
    acc += metric === 'manhattan' ? w * t : w * t * t;
    if (t > worst) worst = t;
  });
  if (wsum <= 0) return { score: 1, terms };
  const dist = metric === 'manhattan' ? acc / wsum : Math.sqrt(acc / wsum);
  return { score: 1 / (1 + dist), terms };
}

/* ------------------------------------------------------------ expressions */

/* A small arithmetic evaluator over property keys, so a profile can be written
   as a formula - "qed*3 - 0.4*sync + 0.5*shape", say, or a ligand-efficiency
   style "-(dock)/heavy". Shunting-yard to RPN, then evaluate; no eval, no
   access to anything but the property values and the functions listed. */
const EXPR_FUNCS = {
  min: Math.min, max: Math.max, abs: Math.abs, exp: Math.exp,
  log: (x) => Math.log(Math.max(x, 1e-12)), sqrt: (x) => Math.sqrt(Math.max(x, 0)),
  clamp: (x, a, b) => Math.min(Math.max(x, a), b),
};
const EXPR_OPS = {
  '+': { p: 1, f: (a, b) => a + b },
  '-': { p: 1, f: (a, b) => a - b },
  '*': { p: 2, f: (a, b) => a * b },
  '/': { p: 2, f: (a, b) => (b === 0 ? 0 : a / b) },
  '^': { p: 3, f: (a, b) => Math.pow(a, b), right: true },
};

function tokenise(src) {
  const out = [];
  const re = /\s*([A-Za-z_][A-Za-z0-9_]*|\d+\.?\d*|\.\d+|[-+*/^(),])/y;
  let i = 0;
  while (i < src.length) {
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m) throw new Error(`Cannot read the expression at "${src.slice(i, i + 8)}"`);
    out.push(m[1]);
    i = re.lastIndex;
  }
  return out;
}

function compileExpression(src) {
  const tokens = tokenise(src);
  const output = []; const stack = [];
  let prev = null;
  tokens.forEach((t) => {
    if (/^[\d.]/.test(t)) output.push({ n: parseFloat(t) });
    else if (EXPR_FUNCS[t]) stack.push({ fn: t });
    else if (t === ',') {
      while (stack.length && stack[stack.length - 1].op !== '(') output.push(stack.pop());
    } else if (EXPR_OPS[t]) {
      const unary = t === '-' && (prev === null || prev === '(' || prev === ','
        || EXPR_OPS[prev]);
      if (unary) { output.push({ n: 0 }); }
      const o = EXPR_OPS[t];
      while (stack.length) {
        const top = stack[stack.length - 1];
        if (top.op === '(' || top.op === undefined) {
          if (top.fn) { output.push(stack.pop()); continue; }
          break;
        }
        const to = EXPR_OPS[top.op];
        if (to && (to.p > o.p || (to.p === o.p && !o.right))) output.push(stack.pop());
        else break;
      }
      stack.push({ op: t });
    } else if (t === '(') stack.push({ op: '(' });
    else if (t === ')') {
      while (stack.length && stack[stack.length - 1].op !== '(') output.push(stack.pop());
      if (!stack.length) throw new Error('Unbalanced brackets in the expression.');
      stack.pop();
      if (stack.length && stack[stack.length - 1].fn) output.push(stack.pop());
    } else output.push({ k: t });
    prev = t;
  });
  while (stack.length) {
    const s = stack.pop();
    if (s.op === '(') throw new Error('Unbalanced brackets in the expression.');
    output.push(s);
  }
  return output;
}

function evalExpression(rpn, props) {
  const st = [];
  rpn.forEach((t) => {
    if (t.n !== undefined) st.push(t.n);
    else if (t.k !== undefined) {
      const v = props[t.k];
      st.push(v === undefined || v === null || Number.isNaN(v) ? 0 : v);
    } else if (t.op) {
      const b = st.pop(); const a = st.pop();
      st.push(EXPR_OPS[t.op].f(a, b));
    } else if (t.fn) {
      const f = EXPR_FUNCS[t.fn];
      const args = st.splice(Math.max(0, st.length - f.length), f.length);
      st.push(f(...args));
    }
  });
  const v = st.pop();
  return Number.isFinite(v) ? v : 0;
}

/** Expression keys that are not known properties - reported so the page can
 *  warn rather than silently scoring zeros. */
function expressionKeys(rpn) {
  return [...new Set(rpn.filter((t) => t.k !== undefined).map((t) => t.k))];
}

/* ------------------------------------------------------- Pareto machinery */

/** Does a dominate b, on the used objectives, each in its own direction?
 *  'mid' objectives are compared on desirability rather than raw value, since
 *  nearer the window is better in both directions. */
function objectiveVector(props, profile) {
  const v = [];
  profile.forEach((spec) => {
    if (!spec.use) return;
    const raw = props[spec.key];
    if (spec.dir === 'hi') v.push(raw === undefined ? -Infinity : raw);
    else if (spec.dir === 'lo') v.push(raw === undefined ? -Infinity : -raw);
    else v.push(desirability(raw, spec));
  });
  return v;
}

function dominates(a, b) {
  let better = false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] < b[i]) return false;
    if (a[i] > b[i]) better = true;
  }
  return better;
}

/** Deb's fast non-dominated sort. Returns a front index per item, 0 best. */
function paretoFronts(vectors) {
  const n = vectors.length;
  const dominated = new Array(n).fill(null).map(() => []);
  const count = new Int32Array(n);
  const fronts = [[]];
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if (dominates(vectors[i], vectors[j])) dominated[i].push(j);
      else if (dominates(vectors[j], vectors[i])) dominated[j].push(i);
    }
  }
  for (let i = 0; i < n; i += 1) {
    dominated[i].forEach((j) => { count[j] += 1; });
  }
  for (let i = 0; i < n; i += 1) if (count[i] === 0) fronts[0].push(i);
  let f = 0;
  const rank = new Int32Array(n).fill(0);
  while (fronts[f] && fronts[f].length) {
    const next = [];
    fronts[f].forEach((i) => {
      rank[i] = f;
      dominated[i].forEach((j) => {
        count[j] -= 1;
        if (count[j] === 0) next.push(j);
      });
    });
    fronts.push(next);
    f += 1;
  }
  return { rank, fronts: fronts.filter((x) => x.length) };
}

/** Crowding distance within one front, so a front can be thinned without
 *  collapsing onto one corner of it. */
function crowding(vectors, idx) {
  const d = new Float64Array(idx.length);
  const m = vectors[idx[0]] ? vectors[idx[0]].length : 0;
  for (let k = 0; k < m; k += 1) {
    const order = idx.map((v, i) => i).sort((a, b) => vectors[idx[a]][k] - vectors[idx[b]][k]);
    const lo = vectors[idx[order[0]]][k];
    const hi = vectors[idx[order[order.length - 1]]][k];
    d[order[0]] = Infinity;
    d[order[order.length - 1]] = Infinity;
    const span = hi - lo;
    if (!Number.isFinite(span) || span <= 0) continue;
    for (let i = 1; i < order.length - 1; i += 1) {
      d[order[i]] += (vectors[idx[order[i + 1]]][k] - vectors[idx[order[i - 1]]][k]) / span;
    }
  }
  return d;
}

/* ------------------------------------------------------------- the façade */

/** Score one candidate. `model` is
 *    { mode: 'geometric'|'sum'|'worst'|'probabilistic'|'reference'|'expression'
 *            |'pareto',
 *      metric, expression (compiled RPN) }
 *  Pareto needs the whole population, so it is applied by rankAll below; here
 *  it falls back to the geometric score for display. */
function scoreOne(props, profile, model) {
  const hard = [];
  const pending = [];
  profile.forEach((spec) => {
    if (spec.use && props[spec.key] === undefined) pending.push(spec.key);
    if (props[spec.key] === undefined) return;
    if (!feasible(props[spec.key], spec)) hard.push(spec.key);
  });
  let out;
  switch (model.mode) {
    case 'probabilistic': out = probabilisticScore(props, profile); break;
    case 'reference': out = referenceScore(props, profile, model.metric); break;
    case 'expression':
      out = { score: evalExpression(model.expression || [], props), terms: {} };
      break;
    case 'sum':
    case 'worst':
      out = desirabilityScore(props, profile, model.mode); break;
    default: out = desirabilityScore(props, profile, 'geometric');
  }
  out.violations = hard;
  out.pending = pending;
  out.ok = hard.length === 0;
  return out;
}

/** Rank a whole population. Feasible first, then by the model; in Pareto mode
 *  by front and crowding distance. Writes `rank`, `front` and `crowd` onto
 *  each candidate and returns the same array sorted. */
function rankAll(cands, profile, model) {
  /* Three bands, in order: fully scored and feasible, feasible but still
     missing a costly objective, and anything that breaks a hard filter. A
     candidate that has not been through the 3D tier cannot be compared with
     one that has, so it waits its turn rather than being mixed in. */
  const complete = (c) => !c.pending || !c.pending.length;
  const feasibleSet = cands.filter((c) => c.ok && complete(c));
  const partial = cands.filter((c) => c.ok && !complete(c));
  const broken = cands.filter((c) => !c.ok);
  partial.sort((a, b) => b.score - a.score);
  if (model.mode === 'pareto') {
    const vectors = feasibleSet.map((c) => objectiveVector(c.props, profile));
    const { rank, fronts } = paretoFronts(vectors);
    feasibleSet.forEach((c, i) => { c.front = rank[i]; c.crowd = 0; });
    fronts.forEach((idx) => {
      const d = crowding(vectors, idx);
      idx.forEach((gi, k) => { feasibleSet[gi].crowd = d[k]; });
    });
    feasibleSet.sort((a, b) => (a.front - b.front)
      || ((b.crowd === Infinity ? 1e9 : b.crowd) - (a.crowd === Infinity ? 1e9 : a.crowd))
      || (b.score - a.score));
  } else {
    feasibleSet.forEach((c) => { c.front = 0; });
    feasibleSet.sort((a, b) => b.score - a.score);
  }
  broken.sort((a, b) => (a.violations.length - b.violations.length) || (b.score - a.score));
  const all = feasibleSet.concat(partial, broken);
  all.forEach((c, i) => { c.rank = i + 1; });
  return all;
}

/** The front of a scored population, whatever the ranking model - useful for
 *  the trade-off plot even when the score is a single number. */
function frontOf(cands, profile) {
  const ok = cands.filter((c) => c.ok);
  if (!ok.length) return [];
  const vectors = ok.map((c) => objectiveVector(c.props, profile));
  const { rank } = paretoFronts(vectors);
  return ok.filter((c, i) => rank[i] === 0);
}

globalThis.Objectives = {
  DEFAULT_CURVES,
  DEFAULT_SIGMA,
  PRESETS,
  buildProfile,
  desirability,
  feasible,
  chanceInRange,
  normCdf,
  desirabilityScore,
  probabilisticScore,
  referenceScore,
  compileExpression,
  evalExpression,
  expressionKeys,
  objectiveVector,
  dominates,
  paretoFronts,
  crowding,
  scoreOne,
  rankAll,
  frontOf,
};
