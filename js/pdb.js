/* PDB and PDBQT handling for the docking panel: parsing, site detection,
   receptor preparation and interaction perception. Carried over unchanged from
   Dock Lens, where it is tested; named pdb.js here because this repository's
   chem.js is the property module, and the two are unrelated.
   Copyright (c) 2026 Nathan Brown, Croftware. MIT. */

// Crystallisation additives / buffers / cryoprotectants that should never be
// treated as the co-crystallised ligand of interest.
export const ADDITIVES = new Set([
  'HOH','DOD','WAT','SO4','PO4','GOL','EDO','PEG','PG4','PGE','1PE','2PE','P6G',
  'MPD','MES','TRS','EPE','BME','DTT','DMS','ACT','ACY','FMT','CIT','FLC','TAR',
  'MLA','SUC','TLA','IMD','BCT','AZI','CYN','NO3','IOD','BR','CL','F','K','NA',
  'MG','CA','ZN','MN','FE','FE2','CU','CU1','NI','CO','CD','HG','CS','RB','SR',
  'BA','PB','PT','AU','AG','LI','AL','SIN','ETA','EOH','IPA','ACN','BU3','OCT',
  'LDA','C8E','DAO','UNX','UNL','NH4','NH2','OXY','PER','SCN','PI','HEZ','12P',
  'XE','KR','AR','NE','HE','SGM','BOG','LMT','TWT','PGO','MRD','DIO','D10',
]);

// Ions and cofactor-like groups that stay with the receptor rather than being
// stripped out (a zinc in the active site matters to the docking).
export const KEEP_IN_RECEPTOR = new Set([
  'ZN','MG','MN','FE','FE2','FE3','CA','CU','CU1','NI','CO','K','NA','CL',
  'HEM','HEC','HEA','SF4','FES','NAG','MLY','MSE','PLP','PMP','FAD','FMN',
]);

const AA = new Set([
  'ALA','ARG','ASN','ASP','CYS','GLN','GLU','GLY','HIS','ILE','LEU','LYS','MET',
  'PHE','PRO','SER','THR','TRP','TYR','VAL','MSE','SEC','PYL','HID','HIE','HIP',
  'CYX','ASH','GLH','LYN','HSD','HSE','HSP',
]);
const NUC = new Set(['A','C','G','U','T','DA','DC','DG','DT','DU','I','DI']);

export const isAminoAcid = (r) => AA.has(r);

/** Parse a PDB file into atom records (first model only, altLoc A or blank). */
export function parsePDB(text) {
  const atoms = [];
  let model = 0;
  for (const line of text.split('\n')) {
    const rec = line.slice(0, 6);
    if (rec === 'MODEL ') {
      model += 1;
      if (model > 1) break;
      continue;
    }
    if (rec === 'ENDMDL') break;
    if (rec !== 'ATOM  ' && rec !== 'HETATM') continue;
    const altLoc = line[16];
    if (altLoc !== ' ' && altLoc !== 'A') continue;
    let elem = line.slice(76, 78).trim().toUpperCase();
    const name = line.slice(12, 16).trim();
    if (!elem) elem = name.replace(/[^A-Za-z]/g, '').slice(0, 1).toUpperCase();
    atoms.push({
      het: rec === 'HETATM',
      serial: parseInt(line.slice(6, 11), 10) || atoms.length + 1,
      name,
      resName: line.slice(17, 20).trim().toUpperCase(),
      chain: line[21] === ' ' ? 'A' : line[21],
      resSeq: parseInt(line.slice(22, 26), 10) || 0,
      iCode: line[26] === ' ' ? '' : line[26],
      x: parseFloat(line.slice(30, 38)),
      y: parseFloat(line.slice(38, 46)),
      z: parseFloat(line.slice(46, 54)),
      occ: parseFloat(line.slice(54, 60)) || 1,
      b: parseFloat(line.slice(60, 66)) || 0,
      elem,
    });
  }
  return atoms.filter((a) => Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z));
}

/** Write atom records back out as PDB lines. */
export function writePDB(atoms) {
  const out = [];
  atoms.forEach((a, i) => {
    const serial = String(i + 1).padStart(5, ' ');
    let nm = a.name;
    nm = nm.length >= 4 ? nm.slice(0, 4) : (a.elem.length === 1 ? ' ' + nm : nm).padEnd(4, ' ');
    out.push(
      (a.het ? 'HETATM' : 'ATOM  ') + serial + ' ' + nm +
      ' ' + a.resName.padStart(3, ' ') + ' ' + a.chain +
      String(a.resSeq).padStart(4, ' ') + (a.iCode || ' ') + '   ' +
      a.x.toFixed(3).padStart(8, ' ') + a.y.toFixed(3).padStart(8, ' ') +
      a.z.toFixed(3).padStart(8, ' ') +
      '  1.00' + a.b.toFixed(2).padStart(6, ' ') + '          ' +
      a.elem.padStart(2, ' ')
    );
  });
  out.push('END');
  return out.join('\n') + '\n';
}

/** Group HETATM records into discrete residues. */
export function hetGroups(atoms) {
  const map = new Map();
  for (const a of atoms) {
    if (!a.het) continue;
    if (AA.has(a.resName) || NUC.has(a.resName)) continue;
    const key = `${a.resName}|${a.chain}|${a.resSeq}${a.iCode}`;
    if (!map.has(key)) {
      map.set(key, { key, resName: a.resName, chain: a.chain, resSeq: a.resSeq, atoms: [] });
    }
    map.get(key).atoms.push(a);
  }
  return [...map.values()];
}

/** Candidate co-crystallised ligands, best first. */
export function candidateSites(atoms) {
  const groups = hetGroups(atoms).filter((g) => {
    if (ADDITIVES.has(g.resName)) return false;
    const heavy = g.atoms.filter((a) => a.elem !== 'H').length;
    return heavy >= 6;
  });
  for (const g of groups) {
    g.heavyAtoms = g.atoms.filter((a) => a.elem !== 'H');
    g.nHeavy = g.heavyAtoms.length;
    g.box = boxForAtoms(g.heavyAtoms);
    g.contacts = countContacts(g.heavyAtoms, atoms);
  }
  groups.sort((a, b) => (b.nHeavy + b.contacts / 8) - (a.nHeavy + a.contacts / 8));
  return groups;
}

function countContacts(lig, all) {
  let n = 0;
  for (const a of all) {
    if (a.het || a.elem === 'H') continue;
    for (const l of lig) {
      if (dist2(a, l) < 20.25) { n += 1; break; } // 4.5 A
    }
  }
  return n;
}

export const dist2 = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
export const dist = (a, b) => Math.sqrt(dist2(a, b));

export function centroid(atoms) {
  const c = { x: 0, y: 0, z: 0 };
  for (const a of atoms) { c.x += a.x; c.y += a.y; c.z += a.z; }
  const n = atoms.length || 1;
  return { x: c.x / n, y: c.y / n, z: c.z / n };
}

/** Docking box enclosing the given atoms, padded, clamped to sane sizes. */
export function boxForAtoms(atoms, pad = 5.0, cap = 30) {
  const mn = { x: Infinity, y: Infinity, z: Infinity };
  const mx = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const a of atoms) {
    mn.x = Math.min(mn.x, a.x); mx.x = Math.max(mx.x, a.x);
    mn.y = Math.min(mn.y, a.y); mx.y = Math.max(mx.y, a.y);
    mn.z = Math.min(mn.z, a.z); mx.z = Math.max(mx.z, a.z);
  }
  const clamp = (v) => Math.min(cap, Math.max(Math.min(16, cap), Math.round(v * 10) / 10));
  return {
    center_x: round3((mn.x + mx.x) / 2),
    center_y: round3((mn.y + mx.y) / 2),
    center_z: round3((mn.z + mx.z) / 2),
    size_x: clamp(mx.x - mn.x + 2 * pad),
    size_y: clamp(mx.y - mn.y + 2 * pad),
    size_z: clamp(mx.z - mn.z + 2 * pad),
  };
}
const round3 = (v) => Math.round(v * 1000) / 1000;

/**
 * Split a structure into the pieces docking needs.
 *  - receptor: polymer + retained ions/cofactors, waters and additives removed
 *  - site:     the chosen co-crystallised ligand (reference only)
 */
export function prepareReceptor(atoms, siteKey, opts = {}) {
  const keepWaters = !!opts.keepWaters;
  const sites = candidateSites(atoms);
  const site = sites.find((s) => s.key === siteKey) || sites[0] || null;
  const siteSerials = new Set(site ? site.atoms.map((a) => a.serial) : []);

  const receptor = atoms.filter((a) => {
    if (siteSerials.has(a.serial)) return false;
    if (a.elem === 'H' || a.elem === 'D') return false; // re-added at pH 7.4
    if (!a.het) return true;
    if (a.resName === 'HOH' || a.resName === 'DOD' || a.resName === 'WAT') return keepWaters;
    if (KEEP_IN_RECEPTOR.has(a.resName)) return true;
    if (AA.has(a.resName) || NUC.has(a.resName)) return true;
    return false; // other heteroatoms (additives, second copies of the ligand)
  });

  const chains = [...new Set(receptor.filter((a) => !a.het).map((a) => a.chain))];
  const residues = new Set(receptor.filter((a) => !a.het).map((a) => a.chain + a.resSeq));

  // Only the neighbourhood of the box reaches the docking engine: whole
  // residues within reach of the box corners. A 20,000-atom crystal form takes
  // minutes to protonate on a phone, and Vina never looks outside the box.
  const dockingAtoms = site ? trimToBox(receptor, site.box, 10) : receptor;

  return {
    receptorAtoms: receptor, dockingAtoms, site, sites, chains,
    nResidues: residues.size, nDockingAtoms: dockingAtoms.length,
  };
}

/** Split a list of atoms into residues, keeping file order. */
export function groupResidues(atoms) {
  const map = new Map();
  for (const a of atoms) {
    const k = `${a.chain}|${a.resSeq}|${a.iCode}|${a.resName}`;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(a);
  }
  return [...map.values()];
}

/** Whole residues with any atom within `pad` Å of the docking box. */
export function trimToBox(atoms, box, pad = 10) {
  const half = { x: box.size_x / 2 + pad, y: box.size_y / 2 + pad, z: box.size_z / 2 + pad };
  const inside = (a) =>
    Math.abs(a.x - box.center_x) <= half.x &&
    Math.abs(a.y - box.center_y) <= half.y &&
    Math.abs(a.z - box.center_z) <= half.z;

  const keep = new Set();
  for (const a of atoms) if (inside(a)) keep.add(`${a.chain}|${a.resSeq}|${a.iCode}|${a.resName}`);
  return atoms.filter((a) => keep.has(`${a.chain}|${a.resSeq}|${a.iCode}|${a.resName}`));
}

/* ------------------------------------------------------------------ PDBQT */

/** Parse a PDBQT file (one or many MODELs) with AutoDock types and charges. */
export function parsePDBQT(text) {
  const models = [];
  let cur = null;
  const start = () => ({ atoms: [], score: null, rmsdLB: null, rmsdUB: null });
  cur = start();
  for (const line of text.split('\n')) {
    if (line.startsWith('MODEL')) { cur = start(); continue; }
    if (line.startsWith('ENDMDL')) { if (cur.atoms.length) models.push(cur); cur = start(); continue; }
    if (line.startsWith('REMARK VINA RESULT')) {
      const p = line.trim().split(/\s+/);
      cur.score = parseFloat(p[3]);
      cur.rmsdLB = parseFloat(p[4]);
      cur.rmsdUB = parseFloat(p[5]);
      continue;
    }
    const rec = line.slice(0, 6);
    if (rec !== 'ATOM  ' && rec !== 'HETATM') continue;
    const adType = line.slice(77, 79).trim().toUpperCase();
    cur.atoms.push({
      name: line.slice(12, 16).trim(),
      resName: line.slice(17, 20).trim().toUpperCase(),
      chain: line[21] === ' ' ? 'A' : line[21],
      resSeq: parseInt(line.slice(22, 26), 10) || 0,
      x: parseFloat(line.slice(30, 38)),
      y: parseFloat(line.slice(38, 46)),
      z: parseFloat(line.slice(46, 54)),
      charge: parseFloat(line.slice(70, 76)) || 0,
      adType,
      elem: adTypeToElement(adType),
    });
  }
  if (cur.atoms.length) models.push(cur);
  return models;
}

/* AutoDock types are not element symbols: A is aromatic carbon, NA an
   acceptor nitrogen, HD a polar hydrogen, and the halogens come through in
   upper case. Getting this wrong draws a molecule made mostly of carbon,
   which is how a docked pose ends up looking like a benzene ring. */
const AD_ELEMENT = {
  A: 'C', C: 'C', CA: 'C',
  N: 'N', NA: 'N', NS: 'N',
  O: 'O', OA: 'O', OS: 'O',
  S: 'S', SA: 'S',
  H: 'H', HD: 'H', HS: 'H',
  F: 'F', CL: 'Cl', BR: 'Br', I: 'I',
  P: 'P', SI: 'Si', B: 'B', FE: 'Fe', ZN: 'Zn', MG: 'Mg', MN: 'Mn', CU: 'Cu', CA2: 'Ca',
};

export function adTypeToElement(t) {
  const key = (t || '').toUpperCase();
  if (AD_ELEMENT[key]) return AD_ELEMENT[key];
  /* an unknown two-letter type is most likely an element written in caps */
  if (key.length === 2) return key[0] + key[1].toLowerCase();
  return key[0] || 'C';
}

const HBOND_ACCEPTOR = new Set(['OA', 'NA', 'SA', 'OS', 'NS']);
const HYDROPHOBIC = new Set(['C', 'A', 'F', 'CL', 'BR', 'I']);

/** Convert PDBQT atoms to a minimal PDB block 3Dmol can read. */
export function pdbqtAtomsToPDB(atoms, resName = 'LIG', chain = 'X', resSeq = 900) {
  return writePDB(atoms.map((a) => ({
    het: true, name: a.name, resName, chain, resSeq, iCode: '', b: 0,
    x: a.x, y: a.y, z: a.z, elem: a.elem,
  })));
}

/**
 * Perceive the key interactions between a docked pose and the receptor.
 * Uses AutoDock atom typing (polar hydrogens as HD, acceptors as OA/NA/SA)
 * and Gasteiger charges, both of which the PDBQT files already carry.
 */
export function perceiveInteractions(pose, receptor) {
  const out = [];
  const near = buildGrid(receptor, 6.0);

  for (const l of pose) {
    for (const r of near.query(l, 6.0)) {
      const d = dist(l, r);

      // Hydrogen bonds, measured H...acceptor
      if (l.adType === 'HD' && HBOND_ACCEPTOR.has(r.adType) && d <= 2.6) {
        out.push({ type: 'hbond', d, lig: l, rec: r, label: 'H-bond' });
      } else if (r.adType === 'HD' && HBOND_ACCEPTOR.has(l.adType) && d <= 2.6) {
        out.push({ type: 'hbond', d, lig: l, rec: r, label: 'H-bond' });
      }

      // Salt bridges / ionic contacts, from formal-ish Gasteiger charges
      else if (d <= 4.2 && l.elem !== 'H' && r.elem !== 'H' &&
               ((l.charge > 0.2 && r.charge < -0.2) || (l.charge < -0.2 && r.charge > 0.2)) &&
               ((l.elem === 'N' || l.elem === 'O') && (r.elem === 'N' || r.elem === 'O'))) {
        out.push({ type: 'ionic', d, lig: l, rec: r, label: 'Ionic' });
      }

      // Hydrophobic contacts
      else if (d <= 4.0 && HYDROPHOBIC.has(l.adType) && HYDROPHOBIC.has(r.adType)) {
        out.push({ type: 'hydrophobic', d, lig: l, rec: r, label: 'Hydrophobic' });
      }

      // Halogen bonds
      else if (d <= 3.6 && ['CL', 'BR', 'I'].includes(l.adType) && HBOND_ACCEPTOR.has(r.adType)) {
        out.push({ type: 'halogen', d, lig: l, rec: r, label: 'Halogen bond' });
      }
    }
  }

  // Aromatic stacking: cluster aromatic carbons (AutoDock type A) into rings.
  const ligRings = ringCentroids(pose.filter((a) => a.adType === 'A'));
  const recRings = aromaticResidueRings(receptor);
  for (const lr of ligRings) {
    for (const rr of recRings) {
      const d = dist(lr, rr);
      if (d <= 5.5) {
        out.push({
          type: 'pi', d, lig: lr, rec: { ...rr, resName: rr.resName, resSeq: rr.resSeq, chain: rr.chain, name: 'ring' },
          label: 'π-stacking',
        });
      }
    }
  }

  // Keep the shortest contact per residue per interaction type to stay readable.
  const best = new Map();
  for (const it of out) {
    const k = `${it.type}|${it.rec.chain}${it.rec.resSeq}|${it.lig.name}`;
    if (!best.has(k) || best.get(k).d > it.d) best.set(k, it);
  }
  const list = [...best.values()].sort((a, b) => a.d - b.d);

  // Hydrophobic contacts are numerous; show the closest few per residue only.
  const perRes = new Map();
  return list.filter((it) => {
    if (it.type !== 'hydrophobic') return true;
    const k = it.rec.chain + it.rec.resSeq;
    const n = (perRes.get(k) || 0) + 1;
    perRes.set(k, n);
    return n <= 2;
  });
}

const AROMATIC_RINGS = {
  PHE: [['CG', 'CD1', 'CD2', 'CE1', 'CE2', 'CZ']],
  TYR: [['CG', 'CD1', 'CD2', 'CE1', 'CE2', 'CZ']],
  HIS: [['CG', 'ND1', 'CD2', 'CE1', 'NE2']],
  TRP: [['CD2', 'CE2', 'CE3', 'CZ2', 'CZ3', 'CH2'], ['CG', 'CD1', 'NE1', 'CE2', 'CD2']],
};

function aromaticResidueRings(receptor) {
  const byRes = new Map();
  for (const a of receptor) {
    const k = `${a.chain}|${a.resSeq}|${a.resName}`;
    if (!AROMATIC_RINGS[a.resName]) continue;
    if (!byRes.has(k)) byRes.set(k, []);
    byRes.get(k).push(a);
  }
  const rings = [];
  for (const [k, atoms] of byRes) {
    const [chain, resSeq, resName] = k.split('|');
    for (const names of AROMATIC_RINGS[resName]) {
      const sel = atoms.filter((a) => names.includes(a.name));
      if (sel.length >= names.length - 1) {
        rings.push({ ...centroid(sel), resName, resSeq: parseInt(resSeq, 10), chain });
      }
    }
  }
  return rings;
}

/** Cluster aromatic atoms into rings by single-linkage on bonded distance. */
function ringCentroids(aromatics) {
  const used = new Array(aromatics.length).fill(false);
  const out = [];
  for (let i = 0; i < aromatics.length; i++) {
    if (used[i]) continue;
    const cluster = [i];
    used[i] = true;
    for (let k = 0; k < cluster.length; k++) {
      for (let j = 0; j < aromatics.length; j++) {
        if (used[j]) continue;
        if (dist2(aromatics[cluster[k]], aromatics[j]) < 2.6) { // ~1.6 A bond
          used[j] = true; cluster.push(j);
        }
      }
    }
    if (cluster.length >= 5) out.push(centroid(cluster.map((n) => aromatics[n])));
  }
  return out;
}

/* Simple uniform grid so contact perception stays fast on a phone. */
function buildGrid(atoms, cell) {
  const map = new Map();
  const key = (i, j, k) => `${i},${j},${k}`;
  const idx = (v) => Math.floor(v / cell);
  for (const a of atoms) {
    const k = key(idx(a.x), idx(a.y), idx(a.z));
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(a);
  }
  return {
    query(p, r) {
      const res = [];
      const ri = Math.ceil(r / cell);
      const ci = idx(p.x), cj = idx(p.y), ck = idx(p.z);
      for (let i = ci - ri; i <= ci + ri; i++)
        for (let j = cj - ri; j <= cj + ri; j++)
          for (let k = ck - ri; k <= ck + ri; k++) {
            const b = map.get(key(i, j, k));
            // push one at a time: spreading a large bucket can exceed the
            // argument limit on Safari, which reports it as a stack overflow
            if (b) for (let n = 0; n < b.length; n++) res.push(b[n]);
          }
      return res;
    },
  };
}

/**
 * Restore crystal residue numbering on perceived interactions.
 *
 * Open Babel renumbers residues when it writes PDBQT, so a contact perceived
 * against the prepared receptor carries an index rather than the number the
 * depositor used. Each contacted atom is matched back to the nearest atom of
 * the original structure, which is where its coordinates came from.
 */
export function annotateResidues(interactions, originalAtoms) {
  const grid = buildGrid(originalAtoms.filter((a) => a.elem !== 'H'), 4.0);
  for (const it of interactions) {
    let best = null; let bestD = Infinity;
    for (const a of grid.query(it.rec, 4.0)) {
      const d = dist2(it.rec, a);
      if (d < bestD) { bestD = d; best = a; }
    }
    if (best) {
      it.rec.resName = best.resName;
      it.rec.resSeq = best.resSeq + (best.iCode || '');
      it.rec.chain = best.chain;
    }
  }
  return interactions;
}

/**
 * Best-match heavy-atom RMSD between a pose and a reference ligand.
 * Greedy nearest-neighbour matching within element, which is symmetry-aware
 * enough for redocking checks without a graph matcher.
 */
export function bestMatchRMSD(poseAtoms, refAtoms) {
  const pose = poseAtoms.filter((a) => a.elem !== 'H');
  const ref = refAtoms.filter((a) => a.elem !== 'H');
  if (!pose.length || !ref.length) return null;
  const takenRef = new Set();
  let sum = 0, n = 0;
  const pairs = [];
  for (let i = 0; i < pose.length; i++)
    for (let j = 0; j < ref.length; j++)
      if (pose[i].elem === ref[j].elem) pairs.push([dist2(pose[i], ref[j]), i, j]);
  pairs.sort((a, b) => a[0] - b[0]);
  const takenPose = new Set();
  for (const [d2, i, j] of pairs) {
    if (takenPose.has(i) || takenRef.has(j)) continue;
    takenPose.add(i); takenRef.add(j);
    sum += d2; n += 1;
  }
  if (!n) return null;
  return { rmsd: Math.sqrt(sum / n), matched: n, poseHeavy: pose.length, refHeavy: ref.length };
}
