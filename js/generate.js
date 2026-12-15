/* The search strategies. Each one is a generator: it yields after every batch
   of candidates so the worker can score them, report progress and be stopped
   part-way. None of them scores anything itself - scoring is the worker's job,
   because that is where conformers and docking live.

   Protocol: a strategy yields { propose: [smiles...] } and receives back the
   scored candidates for that batch; it yields { stage, done, total, note } to
   report progress without proposing anything.

     library    score a set as it stands
     enumerate  a scaffold with attachment points, times R-group lists
     reaction   reagent lists run through a reaction SMARTS
     grow       fragment growing, as a beam search over attachment positions
     link       fragment linking through a linker library
     transform  exhaustive single-point transforms around the current best
     denovo     a graph-based genetic algorithm over whole molecules

   Copyright (c) 2026 Nathan Brown, Croftware. MIT. */

/** Deterministic RNG, so a run can be repeated exactly. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function rnd() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(list, rnd) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function pick(list, rnd) {
  return list[Math.floor(rnd() * list.length)] ;
}

/* --------------------------------------------------------------- library */

function* screenLibrary(ctx) {
  const { input, params } = ctx;
  const batch = params.batch || 200;
  const all = input.library.slice(0, params.maxCandidates || input.library.length);
  const kept = [];
  for (let i = 0; i < all.length; i += batch) {
    const scored = yield { propose: all.slice(i, i + batch), stage: 'screening', done: i, total: all.length };
    kept.push(...(scored || []));
  }
  return kept;
}

/* ------------------------------------------------------------- enumerate */

/** Scaffold × R-groups. The scaffold carries [*:1].. per attachment point and
 *  each point gets its own list; the product set is the cross product, capped
 *  at params.maxCandidates and sampled at random beyond that. */
function* enumerateScaffold(ctx) {
  const { builder, input, params, rnd } = ctx;
  const scaffold = input.scaffold;
  const points = [...new Set((scaffold.match(/\[\*:(\d)\]/g) || []))]
    .map((s) => Number(s.match(/\d/)[0])).sort();
  if (!points.length) throw new Error('The scaffold needs at least one [*:1] attachment point.');
  const lists = points.map((p, i) => {
    const supplied = (input.rgroups && input.rgroups[i] && input.rgroups[i].length)
      ? input.rgroups[i] : input.caps;
    return supplied.map((s) => builder.relabel(s, 1, p));
  });
  const sizes = lists.map((l) => l.length);
  const total = sizes.reduce((a, b) => a * b, 1);
  const cap = params.maxCandidates || 5000;
  const kept = [];
  const batch = params.batch || 200;
  let proposed = [];
  const emit = function* emit(done, force) {
    if (proposed.length >= batch || (force && proposed.length)) {
      const scored = yield { propose: proposed, stage: 'enumerating', done, total: Math.min(total, cap) };
      kept.push(...(scored || []));
      proposed = [];
    }
  };
  const indexFor = (n) => {
    const out = [];
    let r = n;
    for (let i = sizes.length - 1; i >= 0; i -= 1) {
      out[i] = r % sizes[i];
      r = Math.floor(r / sizes[i]);
    }
    return out;
  };
  const order = total <= cap ? null : new Set();
  const count = Math.min(total, cap);
  for (let n = 0; n < count; n += 1) {
    let combo;
    if (order) {
      let draw;
      do { draw = Math.floor(rnd() * total); } while (order.has(draw));
      order.add(draw);
      combo = indexFor(draw);
    } else combo = indexFor(n);
    const parts = combo.map((k, i) => lists[i][k]);
    const product = builder.zip(scaffold, parts.join('.'));
    if (product && builder.acceptable(product)) proposed.push(product);
    yield* emit(n, false);
  }
  yield* emit(count, true);
  return kept;
}

/* -------------------------------------------------------------- reaction */

/** Reagent lists through a reaction SMARTS. One reagent list per reactant; a
 *  product is kept only if RDKit can read it back. Two-component reactions
 *  are run as A then B by running the reaction on the pre-joined pair, which
 *  MinimalLib supports for single-reactant SMARTS only - so multi-reactant
 *  schemes are expressed here as a reaction on a dot-separated pair. */
function* enumerateReaction(ctx) {
  const { builder, input, params, rnd } = ctx;
  const smarts = input.reaction;
  const lists = input.reagents.filter((l) => l && l.length);
  if (!smarts || !lists.length) throw new Error('A reaction needs its SMARTS and at least one reagent list.');
  const cap = params.maxCandidates || 5000;
  const batch = params.batch || 200;
  const kept = [];
  let proposed = [];
  const combos = [];
  const walk = (i, acc) => {
    if (combos.length >= cap * 2) return;
    if (i === lists.length) { combos.push(acc.slice()); return; }
    shuffled(lists[i], rnd).forEach((r) => { acc.push(r); walk(i + 1, acc); acc.pop(); });
  };
  walk(0, []);
  const use = combos.slice(0, cap);
  for (let n = 0; n < use.length; n += 1) {
    builder.react(use[n], smarts).forEach((p) => {
      if (builder.acceptable(p)) proposed.push(p);
    });
    if (proposed.length >= batch) {
      const scored = yield { propose: proposed, stage: 'enumerating', done: n, total: use.length };
      kept.push(...(scored || []));
      proposed = [];
    }
  }
  if (proposed.length) {
    const scored = yield { propose: proposed, stage: 'enumerating', done: use.length, total: use.length };
    kept.push(...(scored || []));
  }
  return kept;
}

/* ------------------------------------------------------------------ grow */

/** Fragment growing: from each seed, hang every cap on every open position,
 *  keep the best `beam`, and repeat for `rounds`. The beam is what makes this
 *  a search rather than an enumeration - at each round only the best-scoring
 *  partial structures are grown further. */
function* growFragments(ctx) {
  const { builder, input, params, rnd, best } = ctx;
  const rounds = params.rounds || 3;
  const beam = params.beam || 24;
  const perParent = params.perParent || 40;
  const caps = input.caps;
  let frontier = input.seeds.slice();
  const kept = [];
  const seen = new Set(frontier);
  for (let r = 0; r < rounds; r += 1) {
    const proposed = [];
    frontier.forEach((parent) => {
      const spots = builder.openPositions(parent, !!params.aromaticOnly, rnd);
      shuffled(caps, rnd).slice(0, Math.ceil(perParent / Math.max(1, spots.length)) + 2)
        .forEach((cap) => {
          spots.slice(0, 8).forEach((spot) => {
            const p = builder.zip(spot, cap);
            if (p && !seen.has(p) && builder.acceptable(p)) { seen.add(p); proposed.push(p); }
          });
        });
    });
    if (!proposed.length) break;
    const scored = yield {
      propose: proposed, stage: `growing, round ${r + 1} of ${rounds}`, done: r, total: rounds,
    };
    kept.push(...(scored || []));
    frontier = best(kept, beam).map((c) => c.smiles);
  }
  return kept;
}

/* ------------------------------------------------------------------ link */

/** Fragment linking: join pairs of seeds through each linker. */
function* linkFragments(ctx) {
  const { builder, input, params, rnd } = ctx;
  const seeds = input.seeds;
  const linkers = input.linkers;
  if (seeds.length < 2) throw new Error('Fragment linking needs at least two seed fragments.');
  const kept = [];
  const batch = params.batch || 100;
  let proposed = [];
  const pairs = [];
  for (let i = 0; i < seeds.length; i += 1) {
    for (let j = i + 1; j < seeds.length; j += 1) pairs.push([seeds[i], seeds[j]]);
  }
  const total = pairs.length * linkers.length;
  let n = 0;
  for (let p = 0; p < pairs.length; p += 1) {
    for (let l = 0; l < linkers.length; l += 1) {
      n += 1;
      const product = builder.link(pairs[p][0], pairs[p][1], linkers[l], rnd);
      if (product) proposed.push(product);
      if (proposed.length >= batch) {
        const scored = yield { propose: proposed, stage: 'linking', done: n, total };
        kept.push(...(scored || []));
        proposed = [];
      }
    }
  }
  if (proposed.length) {
    const scored = yield { propose: proposed, stage: 'linking', done: total, total };
    kept.push(...(scored || []));
  }
  return kept;
}

/* ------------------------------------------------------------- transform */

/** Single-point transforms, applied exhaustively and then to the survivors -
 *  the matched-pair way of walking a series, one change at a time. */
function* transformScan(ctx) {
  const { builder, input, params, best } = ctx;
  const depth = params.depth || 2;
  const beam = params.beam || 20;
  const transforms = input.transforms;
  let frontier = input.seeds.slice();
  const seen = new Set(frontier);
  const kept = [];
  for (let d = 0; d < depth; d += 1) {
    const proposed = [];
    frontier.forEach((parent) => {
      transforms.forEach(([name, smarts]) => {
        builder.transform(parent, smarts).forEach((p) => {
          if (!seen.has(p)) { seen.add(p); proposed.push(p); }
        });
      });
    });
    if (!proposed.length) break;
    const scored = yield {
      propose: proposed, stage: `transforms, step ${d + 1} of ${depth}`, done: d, total: depth,
    };
    kept.push(...(scored || []));
    frontier = best(kept, beam).map((c) => c.smiles);
  }
  return kept;
}

/* ----------------------------------------------------------------- de novo */

/* A graph-based genetic algorithm over whole molecules, in the shape of CoG
   (Brown, 2003): the chromosome is the molecular graph itself, crossover
   exchanges fragments between two parents at a cut bond, and mutation makes a
   single local change - grow, swap, trim, hop or a transform. Selection is a
   tournament on whatever ranking model the profile is using, so with Pareto
   ranking this is NSGA-II-style selection and with desirability it is a
   straight fitness tournament.

   Novel structures are the point, so the population is kept diverse by
   refusing duplicates outright and by a crowding term the ranking supplies. */
const DEFAULT_OPERATOR_WEIGHTS = {
  crossover: 0.35, grow: 0.2, swap: 0.2, trim: 0.1, hop: 0.08, transform: 0.07,
};

function* deNovo(ctx) {
  const { builder, input, params, rnd, best } = ctx;
  const popSize = params.population || 80;
  const generations = params.generations || 20;
  const elite = Math.max(1, Math.round(popSize * (params.elite || 0.2)));
  const ops = Object.assign({}, DEFAULT_OPERATOR_WEIGHTS, params.operators || {});
  const opNames = Object.keys(ops);
  const opTotal = opNames.reduce((a, k) => a + ops[k], 0);
  const caps = input.caps;
  const linkers = input.linkers;
  const transforms = input.transforms;
  const seen = new Set();
  const kept = [];

  const chooseOp = () => {
    let r = rnd() * opTotal;
    for (let i = 0; i < opNames.length; i += 1) {
      r -= ops[opNames[i]];
      if (r <= 0) return opNames[i];
    }
    return opNames[0];
  };

  /* generation zero: the seeds, plus mutants of them to fill the population */
  let proposed = [];
  input.seeds.forEach((s) => { if (!seen.has(s)) { seen.add(s); proposed.push(s); } });
  let guard = 0;
  while (proposed.length < popSize && guard < popSize * 40) {
    guard += 1;
    const parent = pick(input.seeds, rnd);
    const child = builder.grow(parent, pick(caps, rnd), rnd, params.aromaticOnly)
      || builder.swap(parent, pick(caps, rnd), rnd);
    if (child && !seen.has(child)) { seen.add(child); proposed.push(child); }
  }
  let scored = yield { propose: proposed, stage: 'generation 1', done: 0, total: generations };
  kept.push(...(scored || []));
  let population = best(kept, popSize);

  for (let g = 1; g < generations; g += 1) {
    const parents = population.map((c) => c.smiles);
    if (!parents.length) break;
    const tournament = () => {
      const k = Math.max(2, params.tournament || 3);
      let winner = null;
      for (let i = 0; i < k; i += 1) {
        const c = population[Math.floor(rnd() * population.length)];
        if (!winner || (c && c.rank < winner.rank)) winner = c;
      }
      return winner ? winner.smiles : pick(parents, rnd);
    };
    proposed = [];
    let tries = 0;
    while (proposed.length < popSize - elite && tries < popSize * 30) {
      tries += 1;
      const a = tournament();
      let child = null;
      switch (chooseOp()) {
        case 'crossover': child = builder.crossover(a, tournament(), rnd); break;
        case 'grow': child = builder.grow(a, pick(caps, rnd), rnd, params.aromaticOnly); break;
        case 'swap': child = builder.swap(a, pick(caps, rnd), rnd); break;
        case 'trim': child = builder.trim(a, rnd); break;
        case 'hop': child = builder.hop(a, pick(linkers, rnd), rnd); break;
        case 'transform': {
          const t = pick(transforms, rnd);
          const prods = builder.transform(a, t[1]);
          child = prods.length ? pick(prods, rnd) : null;
          break;
        }
        default: child = null;
      }
      if (child && !seen.has(child)) { seen.add(child); proposed.push(child); }
    }
    if (!proposed.length) break;
    scored = yield {
      propose: proposed, stage: `generation ${g + 1}`, done: g, total: generations,
    };
    kept.push(...(scored || []));
    /* elitism: the new population is the best of everything seen so far */
    population = best(kept, popSize);
  }
  return kept;
}

const STRATEGIES = {
  library: { label: 'Screen a library', run: screenLibrary, needs: ['library'] },
  enumerate: { label: 'Scaffold and R-groups', run: enumerateScaffold, needs: ['scaffold'] },
  reaction: { label: 'Reaction enumeration', run: enumerateReaction, needs: ['reaction', 'reagents'] },
  grow: { label: 'Fragment growing', run: growFragments, needs: ['seeds', 'caps'] },
  link: { label: 'Fragment linking', run: linkFragments, needs: ['seeds', 'linkers'] },
  transform: { label: 'Transform scan (matched pairs)', run: transformScan, needs: ['seeds', 'transforms'] },
  denovo: { label: 'De novo (graph GA)', run: deNovo, needs: ['seeds', 'caps'] },
};

globalThis.Generate = {
  STRATEGIES, mulberry32, shuffled, pick, DEFAULT_OPERATOR_WEIGHTS,
};
