/* Chemistry shared by the page and the design worker: the property set, QED,
   a synthetic-complexity estimate, structural alerts, pharmacophore typing and
   molblock handling. Classic script, so importScripts can load it in a worker.
   Copyright (c) 2026 Nathan Brown, Croftware. MIT. */

/* ------------------------------------------------------------ properties */

/* key -> candidate names in RDKit MinimalLib's descriptor JSON. Anything not
   in that JSON (QED, logS, complexity) is computed below. */
const DESCRIPTOR_KEYS = {
  mw: ['amw'],
  clogp: ['CrippenClogP'],
  mr: ['CrippenMR'],
  tpsa: ['tpsa'],
  hbd: ['NumHBD', 'lipinskiHBD'],
  hba: ['NumHBA', 'lipinskiHBA'],
  rotb: ['NumRotatableBonds'],
  rings: ['NumRings'],
  rings_ar: ['NumAromaticRings'],
  hetero: ['NumHeteroatoms'],
  fsp3: ['FractionCSP3'],
  heavy: ['NumHeavyAtoms'],
  stereo: ['NumAtomStereoCenters'],
  spiro: ['NumSpiroAtoms'],
  bridge: ['NumBridgeheadAtoms'],
  amide: ['NumAmideBonds'],
  asa: ['labuteASA'],
};

/* short label, long label, decimals, and which way is better:
   'hi' larger is better, 'lo' smaller, 'mid' a window suits best. The
   direction only matters to the Pareto modes; the desirability curves carry
   their own shape. */
const PROPERTY_LABELS = {
  mw: ['MW', 'Molecular weight', 1, 'mid'],
  clogp: ['cLogP', 'cLogP (Crippen)', 2, 'mid'],
  logs: ['logS', 'Aqueous solubility, logS (ESOL)', 2, 'hi'],
  tpsa: ['TPSA', 'Topological polar surface area', 1, 'mid'],
  hbd: ['HBD', 'H-bond donors', 0, 'lo'],
  hba: ['HBA', 'H-bond acceptors', 0, 'lo'],
  rotb: ['RotB', 'Rotatable bonds', 0, 'lo'],
  rings: ['Rings', 'Rings', 0, 'mid'],
  rings_ar: ['ArRing', 'Aromatic rings', 0, 'mid'],
  hetero: ['Het', 'Heteroatoms', 0, 'mid'],
  fsp3: ['Fsp3', 'Fraction of sp3 carbons', 2, 'hi'],
  heavy: ['Heavy', 'Heavy atoms', 0, 'mid'],
  stereo: ['Stereo', 'Stereocentres', 0, 'lo'],
  spiro: ['Spiro', 'Spiro atoms', 0, 'lo'],
  bridge: ['Bridge', 'Bridgehead atoms', 0, 'lo'],
  amide: ['Amide', 'Amide bonds', 0, 'mid'],
  mr: ['MR', 'Molar refractivity', 1, 'mid'],
  asa: ['ASA', 'Labute accessible surface area', 1, 'mid'],
  qed: ['QED', 'QED drug-likeness', 3, 'hi'],
  sync: ['SynC', 'Synthetic complexity (1 easy - 10 hard)', 2, 'lo'],
  alerts: ['Alerts', 'Structural alerts matched', 0, 'lo'],
  le: ['LE', 'Ligand efficiency proxy (score / heavy atom)', 3, 'hi'],
  shape: ['Shape', '3D shape similarity to the query', 3, 'hi'],
  colour: ['Colour', 'Pharmacophore overlap with the query', 3, 'hi'],
  sim2d: ['Sim2D', 'Morgan similarity to the query', 3, 'hi'],
  novelty: ['Novel', 'Distance from the starting set (1 - max similarity)', 3, 'hi'],
  dock: ['Dock', 'Docking score (kcal/mol, lower is better)', 2, 'lo'],
};

/* Every property the page can score. Cheap ones are computed for every
   candidate; the costly tiers are only computed where asked for. */
const PROPERTY_TIERS = {
  cheap: ['mw', 'clogp', 'logs', 'tpsa', 'hbd', 'hba', 'rotb', 'rings', 'rings_ar',
    'hetero', 'fsp3', 'heavy', 'stereo', 'spiro', 'bridge', 'amide', 'mr', 'asa',
    'qed', 'sync', 'alerts', 'sim2d', 'novelty'],
  conformer: ['shape', 'colour'],
  docking: ['dock'],
};

function tierOf(key) {
  if (PROPERTY_TIERS.conformer.includes(key)) return 'conformer';
  if (PROPERTY_TIERS.docking.includes(key)) return 'docking';
  return 'cheap';
}

function mapDescriptors(raw) {
  const out = {};
  Object.entries(DESCRIPTOR_KEYS).forEach(([key, names]) => {
    const hit = names.find((n) => raw[n] !== undefined && raw[n] !== null);
    if (hit !== undefined) out[key] = Number(raw[hit]);
  });
  return out;
}

/* ------------------------------------------------------------------- QED */

/* Bickerton's QED, as implemented in RDKit (rdkit.Chem.QED, BSD 3-clause).
   MinimalLib exposes no QED, so the page recomputes it from RDKit's own
   parameters and queries, exported to data/qed.json by tools/export_qed.py.
   tools/validate_vs_rdkit.py checks the two agree. */
const QED_ORDER = ['MW', 'ALOGP', 'HBA', 'HBD', 'PSA', 'ROTB', 'AROM', 'ALERTS'];

function adsValue(x, p) {
  const [a, b, c, d, e, f, dmax] = p;
  const t1 = a + (b / (1 + Math.exp(-1 * (x - c + d / 2) / e)))
    * (1 - 1 / (1 + Math.exp(-1 * (x - c - d / 2) / f)));
  return t1 / dmax;
}

/** QED from the eight descriptors, weighted as RDKit's qed(w) does. */
function qedFrom(desc, params, weights) {
  const w = weights || params.weights_mean;
  let num = 0; let den = 0;
  QED_ORDER.forEach((name, i) => {
    const d = adsValue(desc[i], params.ads[name]);
    const wi = w[i];
    num += wi * Math.log(Math.max(d, 1e-12));
    den += wi;
  });
  return Math.exp(num / den);
}

/* ------------------------------------------------- solubility, complexity */

/** Delaney's ESOL, the 2004 four-term fit. Needs an aromatic proportion and
 *  heavy-atom count, both of which MinimalLib gives directly. */
function esol(props, aromaticAtoms) {
  const { clogp, mw, rotb, heavy } = props;
  if ([clogp, mw, rotb, heavy].some((v) => v === undefined)) return undefined;
  const ap = heavy > 0 ? aromaticAtoms / heavy : 0;
  return 0.16 - 0.63 * clogp - 0.0062 * mw + 0.066 * rotb - 0.74 * ap;
}

/* A synthetic-complexity estimate, 1 (easy) to 10 (hard).

   This is NOT Ertl & Schuffenhauer's SA score: that needs the unfolded Morgan
   fragment identifiers, which the browser build of RDKit does not expose, so
   it cannot be reproduced here honestly. What follows is an explicit penalty
   sum over the features that make a molecule awkward to make - size, ring
   fusion, spiro and bridgehead centres, stereocentres, macrocycles and
   unusual elements - fitted so that simple aromatics land near 1.5 and
   polycyclic natural-product-like structures near 8. Treat it as a rough
   ordering, not a synthesis route. VALIDATION.md shows how it ranks against
   SA score on a reference set. */
const COMMON_ELEMENTS = new Set(['C', 'N', 'O', 'S', 'F', 'Cl', 'Br', 'H']);

function complexity(props, extra) {
  const heavy = props.heavy || 1;
  const sizePen = Math.max(0, (heavy - 22) / 18);
  const ringPen = 0.55 * (props.spiro || 0) + 0.45 * (props.bridge || 0)
    + 0.35 * Math.max(0, (props.rings || 0) - (props.rings_ar || 0) - 1);
  const stereoPen = 0.5 * (props.stereo || 0);
  const macro = extra.maxRing > 8 ? 0.8 + 0.2 * (extra.maxRing - 8) : 0;
  const elemPen = 0.8 * (extra.oddElements || 0);
  const fusedPen = 0.3 * (extra.fusedPairs || 0);
  const raw = 1.2 + sizePen + ringPen + stereoPen + macro + elemPen + fusedPen;
  return Math.min(10, Math.max(1, raw));
}

/* ------------------------------------------------- pharmacophore features */

/* Six feature types as in shape-it, matched against RDKit's own colour points:
   donor, acceptor, cation, anion and ring centroid. Carried over from
   Shape & Profile, where tools/colour_audit.py checks the assignment against
   RDKit's ShapeInput. */
const FEATURE_DEFS = [
  { type: 0, name: 'donor', smarts: '[$([N;!H0;v3,v4&+1]),$([O,S;H1;+0]),n&H1&+0]', mode: 'atoms' },
  { type: 1,
    name: 'acceptor',
    smarts: '[$([O,S;H1;v2;!$(*-*=[O,N,P,S])]),$([O,S;H0;v2]),$([O,S;-]),'
          + '$([N;v3;!$(N-*=[O,N,P,S])]),n&H0&+0]',
    mode: 'atoms' },
  { type: 2,
    name: 'cation',
    smarts: '[$([*+1,*+2,*+3;!$([O-,N-])]),'
          + '$([NX3;!H0;!$(N[!#6;!#1]);!$(N=*);!$(N-[C,S,P]=[O,N,S])]),$(NC(=N)N)]',
    mode: 'atoms' },
  { type: 3,
    name: 'anion',
    smarts: '[$([*-1,*-2;!$([O-][N+]=O);!$([O-][N+])]),$(C(=O)[OH1,O-]),'
          + '$(S(=O)(=O)[OH1,O-]),$(P(=O)([OH1,O-])[OH1,O-]),$(c1nnn[nH1,n-]1)]',
    mode: 'atoms' },
  { type: 4, name: 'ring3', smarts: '[R]1[R][R]1', mode: 'centroid' },
  { type: 4, name: 'ring4', smarts: '[R]1[R][R][R]1', mode: 'centroid' },
  { type: 4, name: 'ring5', smarts: '[R]1[R][R][R][R]1', mode: 'centroid' },
  { type: 4, name: 'ring6', smarts: '[R]1[R][R][R][R][R]1', mode: 'centroid' },
  { type: 4, name: 'ring7', smarts: '[R]1[R][R][R][R][R][R]1', mode: 'centroid' },
  { type: 4, name: 'ring8', smarts: '[R]1[R][R][R][R][R][R][R]1', mode: 'centroid' },
];

const FEATURE_NAMES = ['donor', 'acceptor', 'cation', 'anion', 'ring'];

function compileFeatures(RDKit) {
  return FEATURE_DEFS.map((def) => ({ ...def, qmol: RDKit.get_qmol(def.smarts) }))
    .filter((def) => def.qmol);
}

function matchesOf(mol, qmol) {
  try {
    const raw = mol.get_substruct_matches(qmol);
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.atoms)) return [parsed];
    return [];
  } catch (err) {
    return [];
  }
}

/** Feature atoms - topology only, so this is done once per molecule and
 *  reused for every conformer. */
function featureIndices(mol, compiled) {
  const feats = [];
  const seen = new Set();
  compiled.forEach((def) => {
    matchesOf(mol, def.qmol).forEach((m) => {
      const atoms = m.atoms || [];
      if (!atoms.length) return;
      if (def.mode === 'centroid') {
        const key = `${def.type}:${[...atoms].sort((a, b) => a - b).join(',')}`;
        if (seen.has(key)) return;
        seen.add(key);
        feats.push({ type: def.type, atoms: atoms.slice() });
      } else {
        atoms.forEach((a) => {
          const key = `${def.type}:${a}`;
          if (seen.has(key)) return;
          seen.add(key);
          feats.push({ type: def.type, atoms: [a] });
        });
      }
    });
  });
  return feats;
}

function featurePositions(feats, coords) {
  const xyz = [];
  const types = [];
  feats.forEach((f) => {
    let cx = 0; let cy = 0; let cz = 0;
    f.atoms.forEach((a) => {
      cx += coords[3 * a]; cy += coords[3 * a + 1]; cz += coords[3 * a + 2];
    });
    const n = f.atoms.length;
    xyz.push(cx / n, cy / n, cz / n);
    types.push(f.type);
  });
  return { xyz, types };
}

function featurePoints(mol, compiled, coords) {
  return featurePositions(featureIndices(mol, compiled), coords);
}

/* ------------------------------------------------------------- molblocks */

/** Parse a V2000 molblock into coordinates, elements and a heavy-atom index. */
function parseMolblock(molblock) {
  const lines = molblock.split('\n');
  let countsAt = lines.findIndex((l) => /V[23]000\s*$/.test(l));
  if (countsAt < 0) countsAt = 3;
  const counts = lines[countsAt] || '';
  const nAtoms = parseInt(counts.slice(0, 3), 10);
  if (!Number.isFinite(nAtoms)) throw new Error('Could not read the molblock atom count.');
  const xyz = new Float64Array(nAtoms * 3);
  const elements = [];
  const heavy = [];
  const first = countsAt + 1;
  for (let i = 0; i < nAtoms; i += 1) {
    const line = lines[first + i];
    xyz[3 * i] = parseFloat(line.slice(0, 10));
    xyz[3 * i + 1] = parseFloat(line.slice(10, 20));
    xyz[3 * i + 2] = parseFloat(line.slice(20, 30));
    const el = line.slice(31, 34).trim();
    elements.push(el);
    if (el !== 'H' && el !== 'D') heavy.push(i);
  }
  return { xyz, elements, heavy, nAtoms, lines, first };
}

function writeMolblock(parsed, coords, name) {
  const lines = parsed.lines.slice();
  if (name !== undefined) lines[0] = name;
  const first = parsed.first === undefined ? 4 : parsed.first;
  for (let i = 0; i < parsed.nAtoms; i += 1) {
    const rest = lines[first + i].slice(31);
    const fmt = (v) => v.toFixed(4).padStart(10, ' ');
    lines[first + i] = `${fmt(coords[3 * i])}${fmt(coords[3 * i + 1])}`
      + `${fmt(coords[3 * i + 2])} ${rest}`;
  }
  return lines.join('\n');
}

function heavyCoords(parsed, coords) {
  const src = coords || parsed.xyz;
  const out = new Float64Array(parsed.heavy.length * 3);
  parsed.heavy.forEach((a, k) => {
    out[3 * k] = src[3 * a];
    out[3 * k + 1] = src[3 * a + 1];
    out[3 * k + 2] = src[3 * a + 2];
  });
  return out;
}

/* ------------------------------------------------------ the property pass */

/* Ring membership. RDKit's descriptor block gives the SSSR count but not which
   atoms are in which ring, and the JSON it writes does not always carry the
   ring extension, so the rings themselves are found by matching ring-size
   queries - the same trick the pharmacophore typing uses for ring centroids.
   Sizes three to eight are enumerated; anything larger shows up as a shortfall
   against the SSSR count and is treated as a macrocycle. */
function ringStats(mol, ctx) {
  const rings = [];
  const seen = new Set();
  if (ctx && ctx.ringQ) {
    ctx.ringQ.forEach(({ size, qmol }) => {
      matchesOf(mol, qmol).forEach((m) => {
        const atoms = (m.atoms || []).slice();
        if (atoms.length !== size) return;
        const key = atoms.slice().sort((a, b) => a - b).join(',');
        if (seen.has(key)) return;
        seen.add(key);
        rings.push(atoms);
      });
    });
  }
  let maxRing = rings.reduce((a, r) => Math.max(a, r.length), 0);
  let sssr = rings.length;
  try {
    const d = JSON.parse(mol.get_descriptors());
    sssr = d.NumRings;
    if (sssr > rings.length) maxRing = Math.max(maxRing, 9);
  } catch (err) { /* keep what the enumeration found */ }
  const aromaticAtoms = ctx && ctx.aromaticQ ? matchesOf(mol, ctx.aromaticQ).length : 0;
  let fusedPairs = 0;
  for (let i = 0; i < rings.length; i += 1) {
    for (let j = i + 1; j < rings.length; j += 1) {
      const shared = rings[i].filter((a) => rings[j].includes(a)).length;
      if (shared >= 2) fusedPairs += 1;
    }
  }
  return { maxRing, fusedPairs, aromaticAtoms, rings, sssr };
}

function oddElementCount(mol) {
  let odd = 0;
  try {
    const j = JSON.parse(mol.get_json());
    const names = (j.defaults && j.defaults.atom && j.defaults.atom.z) ? null : null;
    const atoms = ((j.molecules || [])[0] || {}).atoms || [];
    const Z2EL = { 5: 'B', 6: 'C', 7: 'N', 8: 'O', 9: 'F', 14: 'Si', 15: 'P', 16: 'S', 17: 'Cl', 35: 'Br', 53: 'I' };
    atoms.forEach((a) => {
      const z = a.z === undefined ? 6 : a.z;
      const el = Z2EL[z] || `#${z}`;
      if (!COMMON_ELEMENTS.has(el)) odd += 1;
    });
    if (names) odd += 0;
  } catch (err) { /* ignore */ }
  return odd;
}

/** Everything in the cheap tier for one molecule.
 *  `ctx` carries the compiled queries and QED parameters built once per
 *  worker: { qedParams, acceptorQ[], alertQ[] }. */
/* QED's AROM term is not the aromatic-ring count: it is the number of SSSR
   rings left once ring atoms with a non-aromatic neighbour are deleted, which
   for a fluorene counts three rings where NumAromaticRings counts two. With no
   way to delete atoms in MinimalLib, the same number is reached by keeping the
   SSSR rings that contain no such atom. tools/validate_vs_rdkit.py checks the
   result against RDKit's own QED. */
function qedAromaticRings(mol, ctx, rs) {
  if (!ctx || !ctx.aliphaticRingQ || !rs) return null;
  const drop = new Set();
  matchesOf(mol, ctx.aliphaticRingQ).forEach((m) => (m.atoms || []).forEach((a) => drop.add(a)));
  if (!drop.size) return rs.sssr;
  const hit = rs.rings.filter((r) => r.some((a) => drop.has(a))).length;
  return Math.max(0, rs.sssr - hit);
}

/* `want` is the set of property keys the run actually needs. The descriptor
   block comes from one RDKit call and is effectively free; everything after it
   is substructure matching, which is not. Scoring five properties used to cost
   the same as scoring twenty because the alert list and the QED acceptor
   queries ran either way. Pass nothing and it still computes the lot, which is
   what the validation harness and the tests expect. */
function cheapProperties(mol, ctx, want) {
  const needs = (key) => !want || want.has(key);
  const props = mapDescriptors(JSON.parse(mol.get_descriptors()));
  /* ring statistics feed ESOL, the complexity score and QED's aromatic count */
  const ringsNeeded = needs('logs') || needs('sync') || needs('qed');
  const rs = ringsNeeded ? ringStats(mol, ctx) : null;
  if (needs('logs')) props.logs = esol(props, rs.aromaticAtoms);
  if (needs('sync')) {
    props.sync = complexity(props, {
      maxRing: rs.maxRing, fusedPairs: rs.fusedPairs, oddElements: oddElementCount(mol),
    });
  }
  if (ctx && ctx.alertQ && (needs('alerts') || needs('qed'))) {
    let alerts = 0;
    ctx.alertQ.forEach((q) => { if (matchesOf(mol, q).length) alerts += 1; });
    props.alerts = alerts;
    if (needs('qed') && ctx.qedParams && ctx.acceptorQ) {
      let hba = 0;
      ctx.acceptorQ.forEach((q) => { hba += matchesOf(mol, q).length; });
      const arom = qedAromaticRings(mol, ctx, rs);
      props.qed = qedFrom([
        props.mw, props.clogp, hba, props.hbd, props.tpsa, props.rotb,
        arom === null ? props.rings_ar : arom, alerts,
      ], ctx.qedParams);
    }
  }
  return props;
}

/** Everything the property pass needs, compiled once: QED's parameters and
 *  queries, the structural alerts, and the two helper queries above. `qed` is
 *  the parsed data/qed.json. */
function makeContext(RDKit, qed) {
  const q = (smarts) => {
    try { return RDKit.get_qmol(smarts); } catch (err) { return null; }
  };
  return {
    qedParams: qed
      ? { ads: qed.ads, weights_mean: qed.weights_mean, weights_max: qed.weights_max } : null,
    acceptorQ: qed ? qed.acceptors.map(q).filter(Boolean) : null,
    alertQ: qed ? qed.alerts.map(q).filter(Boolean) : null,
    aromaticQ: q('[a]'),
    aliphaticRingQ: q('[$([A;R][!a])]'),
    /* any bond, not the default single-or-aromatic: a ring with a double bond
       in it is still a ring */
    ringQ: [3, 4, 5, 6, 7, 8].map((size) => ({
      size, qmol: q(`[R]1${'~[R]'.repeat(size - 1)}1`),
    })).filter((r) => r.qmol),
  };
}

globalThis.Chem = {
  makeContext,
  qedAromaticRings,
  DESCRIPTOR_KEYS,
  PROPERTY_LABELS,
  PROPERTY_TIERS,
  tierOf,
  mapDescriptors,
  qedFrom,
  adsValue,
  esol,
  complexity,
  ringStats,
  cheapProperties,
  matchesOf,
  FEATURE_DEFS,
  FEATURE_NAMES,
  compileFeatures,
  featureIndices,
  featurePositions,
  featurePoints,
  parseMolblock,
  writeMolblock,
  heavyCoords,
};
