/* Making molecules: cutting them up, putting them back together, and the
   operators the search uses. Everything here goes through RDKit's own
   chemistry - MMPA fragmentation for the cuts, molzip for the joins and
   reaction SMARTS for the transforms - so a product is only kept if RDKit can
   read it back as a valid molecule.

   Classic script; the design worker loads it with importScripts.
   Copyright (c) 2026 Nathan Brown, Croftware. MIT. */

/* An attachment point is a mapped dummy, [*:1] and [*:2]. A "cap" fragment
   carries one, a "linker" two. The placeholder element below is how a new
   attachment point is opened on a position that currently carries hydrogen:
   a reaction writes [Zr] there and it is relabelled as [*:1] in the SMILES,
   which is safe because nothing else in the run is zirconium. */
const ATTACH_PLACEHOLDER = 'Zr';
const OPEN_RXN = '[*;!H0;!$([#1]):1]>>[*:1][Zr]';
const OPEN_AROMATIC_RXN = '[cH:1]>>[c:1][Zr]';

/* Elements a candidate may contain. Anything else is dropped, whatever
   produced it. */
const ALLOWED = new Set(['C', 'N', 'O', 'S', 'F', 'Cl', 'Br', 'I', 'P', 'H', 'B', 'Si']);

/* Transforms: medicinal-chemistry style single-point changes, each a reaction
   SMARTS. These drive the "transform scan" search and the matched-pair
   mutation operator. Direction matters, so most useful pairs appear twice. */
const TRANSFORMS = [
  ['acid to tetrazole', '[c,C:1][CX3](=O)[OX2H1]>>[*:1]c1nnn[nH]1'],
  ['acid to acyl sulfonamide', '[c,C:1][CX3](=O)[OX2H1]>>[*:1]C(=O)NS(C)(=O)=O'],
  ['acid to hydroxamic acid', '[c,C:1][CX3](=O)[OX2H1]>>[*:1]C(=O)NO'],
  ['acid to primary amide', '[c,C:1][CX3](=O)[OX2H1]>>[*:1]C(=O)N'],
  ['ester to amide', '[C:1](=O)O[CH3]>>[C:1](=O)NC'],
  ['amide to reverse amide', '[c,C:1]C(=O)N([H])[c,C:2]>>[*:1]NC(=O)[*:2]'],
  ['amide to sulfonamide', '[c,C:1]C(=O)N([H])[c,C:2]>>[*:1]S(=O)(=O)N[*:2]'],
  ['amide to 1,2,4-oxadiazole', '[c:1]C(=O)N([H])[c:2]>>[c:1]c1noc(n1)[c:2]'],
  ['phenyl to 2-pyridyl', '[c:1]1[cH:2][cH][cH][cH][cH]1>>[c:1]1[n:2][cH][cH][cH][cH]1'],
  ['phenyl to 3-pyridyl', '[cH:1]1[cH][cH:2][cH][cH][cH]1>>[cH:1]1[cH][n:2][cH][cH][cH]1'],
  ['benzene to thiophene', '[cH:1]1[cH][cH][cH][cH][cH]1>>[cH:1]1[cH][cH][cH]s1'],
  ['methyl to trifluoromethyl', '[c:1][CH3]>>[c:1]C(F)(F)F'],
  ['methyl to chloro', '[c:1][CH3]>>[c:1]Cl'],
  ['chloro to trifluoromethyl', '[c:1]Cl>>[c:1]C(F)(F)F'],
  ['chloro to methyl', '[c:1]Cl>>[c:1]C'],
  ['hydrogen to fluorine', '[cH:1]>>[c:1]F'],
  ['hydrogen to methyl', '[cH:1]>>[c:1]C'],
  ['hydrogen to methoxy', '[cH:1]>>[c:1]OC'],
  ['hydrogen to nitrile', '[cH:1]>>[c:1]C#N'],
  ['hydroxyl to methoxy', '[c:1][OH]>>[c:1]OC'],
  ['methoxy to hydroxyl', '[c:1]O[CH3]>>[c:1]O'],
  ['phenol to methanesulfonamide', '[c:1][OH]>>[c:1]NS(C)(=O)=O'],
  ['aniline to amide', '[c:1][NH2]>>[c:1]NC(=O)C'],
  ['ether to amine', '[C:1]O[C:2]>>[C:1]N[C:2]'],
  ['ether to sulfide', '[c:1]O[C:2]>>[c:1]S[C:2]'],
  ['ketone to amide', '[c:1]C(=O)[CH3]>>[c:1]C(=O)NC'],
  ['piperidine to piperazine', '[C:1]1[CH2][CH2][NH][CH2][CH2]1>>[C:1]1[CH2][NH][CH2][CH2]N1'],
  ['cyclohexane to piperidine', '[CH2:1]1[CH2][CH2][CH2][CH2][CH2]1>>[CH2:1]1[CH2][CH2][NH][CH2][CH2]1'],
  ['ring contraction, 6 to 5', '[CH2:1]1[CH2][CH2][CH2][CH2][CH2]1>>[CH2:1]1[CH2][CH2][CH2]C1'],
  ['nitro to nitrile', '[c:1][N+](=O)[O-]>>[c:1]C#N'],
  ['sulfonamide to sulfone', '[c:1]S(=O)(=O)[NH2]>>[c:1]S(C)(=O)=O'],
  ['homologate, add a methylene', '[c:1][CH2:2][!#1:3]>>[c:1][CH2:2]C[*:3]'],
  ['shorten, drop a methylene', '[c:1][CH2][CH2:2][!#1:3]>>[c:1][CH2:2][*:3]'],
];

/* A small built-in cap set, used when no fragment library is supplied. Chosen
   to span the usual substituent space rather than to be comprehensive; the
   point of the app is that you bring your own. */
const BUILTIN_CAPS = [
  '[*:1]C', '[*:1]CC', '[*:1]C(C)C', '[*:1]C1CC1', '[*:1]C1CCC1', '[*:1]C1CCCC1',
  '[*:1]F', '[*:1]Cl', '[*:1]Br', '[*:1]C#N', '[*:1]C(F)(F)F', '[*:1]OC(F)(F)F',
  '[*:1]O', '[*:1]OC', '[*:1]OCC', '[*:1]N', '[*:1]NC', '[*:1]N(C)C',
  '[*:1]C(=O)N', '[*:1]C(=O)NC', '[*:1]NC(=O)C', '[*:1]C(=O)O', '[*:1]C(=O)OC',
  '[*:1]S(N)(=O)=O', '[*:1]S(C)(=O)=O', '[*:1]NS(C)(=O)=O', '[*:1]SC',
  '[*:1]c1ccccc1', '[*:1]c1ccncc1', '[*:1]c1ccc(F)cc1', '[*:1]c1ccco1',
  '[*:1]c1cccs1', '[*:1]c1cn[nH]c1', '[*:1]c1nnn[nH]1', '[*:1]c1ccc(cc1)C#N',
  '[*:1]N1CCOCC1', '[*:1]N1CCNCC1', '[*:1]N1CCCC1', '[*:1]N1CCCCC1',
  '[*:1]CN', '[*:1]CO', '[*:1]CC#N', '[*:1]CC(=O)N', '[*:1]C=C', '[*:1]C#C',
];

const BUILTIN_LINKERS = [
  '[*:1][*:2]', '[*:1]C[*:2]', '[*:1]CC[*:2]', '[*:1]O[*:2]', '[*:1]N[*:2]',
  '[*:1]C(=O)N[*:2]', '[*:1]NC(=O)[*:2]', '[*:1]S(=O)(=O)N[*:2]',
  '[*:1]c1ccc([*:2])cc1', '[*:1]c1cccc([*:2])c1', '[*:1]c1ccc([*:2])nc1',
  '[*:1]C1CCC([*:2])CC1', '[*:1]N1CCC([*:2])CC1', '[*:1]C#C[*:2]',
  '[*:1]OC[*:2]', '[*:1]CN[*:2]', '[*:1]c1cc([*:2])no1', '[*:1]c1nnc([*:2])o1',
];

/* ------------------------------------------------------------ the engine */

function makeBuilder(RDKit, opts) {
  const o = Object.assign({
    maxHeavy: 60, minHeavy: 6, maxRings: 7, maxCharge: 2, maxProductsPerCall: 64,
  }, opts || {});
  const cache = new Map();
  const rxnCache = new Map();

  function getRxn(smarts) {
    if (!rxnCache.has(smarts)) {
      let r = null;
      try { r = RDKit.get_rxn(smarts); } catch (err) { r = null; }
      rxnCache.set(smarts, r);
    }
    return rxnCache.get(smarts);
  }

  function withMol(smiles, fn) {
    let m = null;
    try {
      m = RDKit.get_mol(smiles);
      if (!m || !m.is_valid()) return null;
      return fn(m);
    } catch (err) {
      return null;
    } finally {
      if (m) try { m.delete(); } catch (err) { /* already gone */ }
    }
  }

  /** Canonical SMILES, or null if RDKit will not have it. Hydrogens are
   *  removed and the result re-read, so anything a join left behind - an
   *  explicit [H], an odd aromatic flag - is settled here. */
  function canon(smiles) {
    if (!smiles) return null;
    if (cache.has(smiles)) return cache.get(smiles);
    const out = withMol(smiles, (m) => {
      try { m.remove_hs_in_place(); } catch (err) { /* fine */ }
      const s = m.get_smiles();
      return s && s.length ? s : null;
    });
    const re = out ? withMol(out, (m) => m.get_smiles()) : null;
    cache.set(smiles, re);
    return re;
  }

  /** Does this SMILES describe something we are willing to score? */
  function acceptable(smiles) {
    if (!smiles || smiles.includes('.')) return false;
    if (smiles.includes('*')) return false;
    return withMol(smiles, (m) => {
      const d = JSON.parse(m.get_descriptors());
      if (d.NumHeavyAtoms > o.maxHeavy || d.NumHeavyAtoms < o.minHeavy) return false;
      if (d.NumRings > o.maxRings) return false;
      let ok = true;
      try {
        const j = JSON.parse(m.get_json());
        const Z2EL = {
          5: 'B', 6: 'C', 7: 'N', 8: 'O', 9: 'F', 14: 'Si', 15: 'P',
          16: 'S', 17: 'Cl', 35: 'Br', 53: 'I',
        };
        let charge = 0;
        ((j.molecules || [])[0] || {}).atoms.forEach((a) => {
          const el = Z2EL[a.z === undefined ? 6 : a.z];
          if (!el || !ALLOWED.has(el)) ok = false;
          charge += a.chg || 0;
          if (a.nRad) ok = false;
        });
        if (Math.abs(charge) > o.maxCharge) ok = false;
      } catch (err) { ok = false; }
      return ok;
    }) === true;
  }

  /* --------------------------------------------------------- cutting up */

  /** MMPA fragmentation. With one cut the two halves come back together in
   *  `sidechains`; with two, a core and a pair of sidechains. Returns
   *  { halves: [[a, b], ...], cores: [{core, subs:[a, b]}, ...] }. */
  function fragment(smiles, maxCuts, maxCutBonds) {
    const res = { halves: [], cores: [] };
    withMol(smiles, (m) => {
      const take = (cuts) => {
        let f = null;
        try { f = m.get_mmpa_frags(cuts, cuts, maxCutBonds || 24); } catch (err) { return; }
        if (!f || !f.sidechains) return;
        const n = f.sidechains.size();
        for (let i = 0; i < n; i += 1) {
          const core = f.cores && f.cores.at(i);
          const side = f.sidechains.at(i);
          const sideSmi = side ? side.get_smiles() : '';
          const parts = sideSmi ? sideSmi.split('.') : [];
          if (cuts === 1 && parts.length === 2) res.halves.push(parts);
          else if (cuts === 2 && core) {
            const cs = core.get_smiles();
            if (cs && parts.length) res.cores.push({ core: cs, subs: parts });
          }
        }
      };
      take(1);
      if (maxCuts >= 2) take(2);
      return true;
    });
    return res;
  }

  /** Every cap fragment a set of molecules can give up, as [*:1]-labelled
   *  SMILES with a count. This is how a user's own library becomes the
   *  fragment pool the search draws on. */
  function harvest(smilesList, limits) {
    const lim = Object.assign({ maxHeavyCap: 14, maxHeavyLinker: 14 }, limits || {});
    const caps = new Map();
    const linkers = new Map();
    const note = (map, smi, max) => {
      const c = canon(smi);
      if (!c) return;
      const heavy = withMol(c, (m) => JSON.parse(m.get_descriptors()).NumHeavyAtoms);
      if (!heavy || heavy > max) return;
      map.set(c, (map.get(c) || 0) + 1);
    };
    smilesList.forEach((smi) => {
      const f = fragment(smi, 2, 24);
      f.halves.forEach((pair) => pair.forEach((p) => note(caps, p, lim.maxHeavyCap)));
      f.cores.forEach((c) => {
        note(linkers, c.core, lim.maxHeavyLinker);
        c.subs.forEach((p) => note(caps, p, lim.maxHeavyCap));
      });
    });
    const sortOut = (map) => [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([smiles, count]) => ({ smiles, count }));
    return {
      caps: sortOut(caps).filter((c) => (c.smiles.match(/\[\*:\d\]/g) || []).length === 1),
      linkers: sortOut(linkers).filter((c) => (c.smiles.match(/\[\*:\d\]/g) || []).length === 2),
    };
  }

  /* ----------------------------------------------------------- joining */

  function relabel(smiles, from, to) {
    return smiles.replace(new RegExp(`\\[\\*:${from}\\]`, 'g'), `[*:${to}]`);
  }

  /** Join two labelled fragments. Labels must match: [*:1] to [*:1]. */
  function zip(aSmiles, bSmiles) {
    let a = null; let b = null; let z = null;
    try {
      a = RDKit.get_mol(aSmiles);
      b = RDKit.get_mol(bSmiles);
      if (!a || !b || !a.is_valid() || !b.is_valid()) return null;
      z = RDKit.molzip(a, b);
      if (!z) return null;
      try { z.remove_hs_in_place(); } catch (err) { /* fine */ }
      return canon(z.get_smiles());
    } catch (err) {
      return null;
    } finally {
      [a, b, z].forEach((m) => { if (m) try { m.delete(); } catch (err) { /* gone */ } });
    }
  }

  /** Open one attachment point on a hydrogen-bearing atom. Returns a list of
   *  [*:1]-labelled SMILES, one per distinct position (shuffled and capped). */
  function openPositions(smiles, aromaticOnly, rnd) {
    const rxn = getRxn(aromaticOnly ? OPEN_AROMATIC_RXN : OPEN_RXN);
    if (!rxn) return [];
    const out = new Set();
    let ml = null;
    let m = null;
    try {
      m = RDKit.get_mol(smiles);
      if (!m || !m.is_valid()) return [];
      ml = new RDKit.MolList();
      ml.append(m);
      const v = rxn.run_reactants(ml, o.maxProductsPerCall);
      for (let i = 0; i < v.size(); i += 1) {
        const set = v.get(i);
        for (let j = 0; j < set.size(); j += 1) {
          const p = set.at(j).get_smiles();
          if (p && p.includes(`[${ATTACH_PLACEHOLDER}]`)) {
            const lab = p.split(`[${ATTACH_PLACEHOLDER}]`).join('[*:1]');
            const c = canon(lab.replace(/\[\*:1\]/g, '[*:1]'));
            if (lab) out.add(lab);
          }
        }
      }
    } catch (err) { /* no positions */ } finally {
      if (ml) try { ml.delete(); } catch (err) { /* gone */ }
    }
    const list = [...out];
    if (rnd) {
      for (let i = list.length - 1; i > 0; i -= 1) {
        const j = Math.floor(rnd() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
    }
    return list;
  }

  /** Run a reaction SMARTS, returning valid products. `smiles` is one
   *  molecule, or an array with one entry per reactant in the scheme. */
  function react(smiles, smarts) {
    const rxn = getRxn(smarts);
    if (!rxn) return [];
    const reactants = Array.isArray(smiles) ? smiles : [smiles];
    const out = new Set();
    let ml = null;
    const mols = [];
    try {
      ml = new RDKit.MolList();
      for (let i = 0; i < reactants.length; i += 1) {
        const m = RDKit.get_mol(reactants[i]);
        if (!m || !m.is_valid()) return [];
        mols.push(m);
        ml.append(m);
      }
      const v = rxn.run_reactants(ml, o.maxProductsPerCall);
      for (let i = 0; i < v.size(); i += 1) {
        const set = v.get(i);
        for (let j = 0; j < set.size(); j += 1) {
          const c = canon(set.at(j).get_smiles());
          if (c && acceptable(c)) out.add(c);
        }
      }
    } catch (err) { /* none */ } finally {
      if (ml) try { ml.delete(); } catch (err) { /* gone */ }
    }
    return [...out];
  }

  /** How many reactant slots a reaction SMARTS has, so the page knows how
   *  many reagent lists to ask for. */
  function reactantCount(smarts) {
    const left = (smarts || '').split('>>')[0] || '';
    let depth = 0; let n = 1;
    for (let i = 0; i < left.length; i += 1) {
      const ch = left[i];
      if (ch === '(' || ch === '[') depth += 1;
      else if (ch === ')' || ch === ']') depth -= 1;
      else if (ch === '.' && depth === 0) n += 1;
    }
    return left.trim() ? n : 0;
  }

  /* --------------------------------------------------------- operators */

  /** Hang a cap fragment on a free position. */
  function grow(smiles, cap, rnd, aromaticOnly) {
    const spots = openPositions(smiles, !!aromaticOnly, rnd);
    for (let i = 0; i < spots.length; i += 1) {
      const p = zip(spots[i], cap);
      if (p && acceptable(p)) return p;
    }
    return null;
  }

  /** Replace one substituent with another cap. */
  function swap(smiles, cap, rnd) {
    const f = fragment(smiles, 1, 24);
    const halves = f.halves.slice();
    if (rnd) halves.sort(() => rnd() - 0.5);
    for (let i = 0; i < halves.length; i += 1) {
      const [a, b] = halves[i];
      const sizes = [a, b].map((s) => (s.match(/[A-Za-z]/g) || []).length);
      const keep = sizes[0] >= sizes[1] ? a : b;
      const p = zip(keep, cap);
      if (p && acceptable(p)) return p;
    }
    return null;
  }

  /** Drop a terminal group: cut, keep the larger half, cap with hydrogen. */
  function trim(smiles, rnd) {
    const f = fragment(smiles, 1, 24);
    const halves = f.halves.slice();
    if (rnd) halves.sort(() => rnd() - 0.5);
    for (let i = 0; i < halves.length; i += 1) {
      const [a, b] = halves[i];
      const sizes = [a, b].map((s) => (s.match(/[A-Za-z]/g) || []).length);
      const keep = sizes[0] >= sizes[1] ? a : b;
      const p = zip(keep, '[*:1][H]');
      if (p && acceptable(p)) return p;
    }
    return null;
  }

  /** Swap the central core for another linker - a scaffold hop that keeps
   *  both substituents. */
  function hop(smiles, linker, rnd) {
    const f = fragment(smiles, 2, 24);
    const cores = f.cores.slice();
    if (rnd) cores.sort(() => rnd() - 0.5);
    for (let i = 0; i < cores.length; i += 1) {
      const subs = cores[i].subs;
      if (subs.length !== 2) continue;
      const pair = `${subs[0]}.${subs[1]}`;
      const p = zip(linker, pair);
      if (p && acceptable(p)) return p;
    }
    return null;
  }

  /** One-point crossover: cut both parents and trade halves. */
  function crossover(aSmiles, bSmiles, rnd) {
    const fa = fragment(aSmiles, 1, 24);
    const fb = fragment(bSmiles, 1, 24);
    if (!fa.halves.length || !fb.halves.length) return null;
    const pick = (list) => list[Math.floor((rnd ? rnd() : Math.random()) * list.length)];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const [a1, a2] = pick(fa.halves);
      const [b1, b2] = pick(fb.halves);
      const left = (a1.match(/[A-Za-z]/g) || []).length >= (a2.match(/[A-Za-z]/g) || []).length
        ? a1 : a2;
      const right = (b1.match(/[A-Za-z]/g) || []).length < (b2.match(/[A-Za-z]/g) || []).length
        ? b1 : b2;
      const p = zip(left, right);
      if (p && acceptable(p)) return p;
    }
    return null;
  }

  /** Link two whole fragments through a linker, for fragment linking. */
  function link(aSmiles, bSmiles, linker, rnd) {
    const aOpen = openPositions(aSmiles, false, rnd);
    const bOpen = openPositions(bSmiles, false, rnd);
    for (let i = 0; i < Math.min(aOpen.length, 8); i += 1) {
      for (let j = 0; j < Math.min(bOpen.length, 8); j += 1) {
        const pair = `${aOpen[i]}.${relabel(bOpen[j], 1, 2)}`;
        const p = zip(linker, pair);
        if (p && acceptable(p)) return p;
      }
    }
    return null;
  }

  /** Apply one named transform, returning every product it gives. */
  function transform(smiles, smarts) {
    return react(smiles, smarts);
  }

  return {
    canon,
    acceptable,
    reactantCount,
    fragment,
    harvest,
    zip,
    relabel,
    openPositions,
    react,
    grow,
    swap,
    trim,
    hop,
    crossover,
    link,
    transform,
    options: o,
  };
}

globalThis.Build = {
  makeBuilder,
  TRANSFORMS,
  BUILTIN_CAPS,
  BUILTIN_LINKERS,
  ALLOWED,
};
