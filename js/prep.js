/* Dock Lens — structure preparation through Open Babel compiled to WebAssembly.
   Open Babel is GPL-2.0; the WASM build and the conversion approach come from
   Jacob Durrant's PDBQTConvert (part of the Webina project).
   Copyright (c) 2026 Nathan Brown, Croftware. */

import { writePDB, centroid, dist, groupResidues } from './chem.js?v=b9';

let obPromise = null;
let obModule = null;
const obLog = [];

/** Whatever Open Babel complained about most recently. */
export const openBabelLog = () => obLog.slice(-8);

/**
 * Load the Open Babel WASM module once and reuse it.
 *
 * Its module object is "thenable" but never drops its own `then`, so handing it
 * to a promise sends the resolution machinery round in circles for ever. It is
 * kept in a module-level variable instead and returned inside a wrapper that no
 * promise will try to unwrap.
 * @returns {Promise<{OB: object}>}
 */
export function openBabel() {
  if (!obPromise) {
    obPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'engine/openbabel.js';
      s.onload = () => {
        try {
          // eslint-disable-next-line no-undef
          const m = OpenBabelModule({
            locateFile: (p) => 'engine/' + p,
            // Open Babel narrates every force-field step; keep it off the console.
            print: () => {},
            printErr: (t) => { if (/error|warning/i.test(t)) obLog.push(t); },
          });
          m.then((mod) => {
            if (obModule) return;      // `then` fires again on every later call
            obModule = mod || m;
            resolve({ OB: obModule });
          });
        } catch (e) { reject(e); }
      };
      s.onerror = () => reject(new Error('Could not load the Open Babel engine'));
      document.head.appendChild(s);
    });
  }
  return obPromise;
}

function withConversion(OB, fn) {
  const conv = new OB.ObConversionWrapper();
  try {
    return fn(conv);
  } finally {
    conv.delete();
  }
}

/** Basic properties of a molecule given as SMILES. */
export async function describeSmiles(smiles) {
  const { OB } = await openBabel();
  return withConversion(OB, (conv) => {
    conv.setInFormat('', 'smi');
    const mol = new OB.OBMol();
    try {
      conv.readString(mol, smiles);
      if (mol.NumAtoms() === 0) throw new Error('No atoms could be read from that structure');
      conv.setOutFormat('', 'can');
      const can = conv.writeString(mol, true);
      return { formula: mol.GetFormula(), mw: mol.GetMolWt(true), nAtoms: mol.NumAtoms(), smiles: can.trim() };
    } finally {
      mol.delete();
    }
  });
}

/**
 * Build a 3D, protonated, docking-ready ligand.
 * The input may be SMILES or a 2D/3D molfile; in both cases 3D coordinates are
 * generated from scratch with MMFF94, so nothing is carried over from the input.
 * @returns {{pdbqt: string, sdf: string, formula: string, mw: number, smiles: string}}
 */
export async function prepareLigand(input, format = 'smi') {
  const { OB } = await openBabel();
  return withConversion(OB, (conv) => {
    conv.setInFormat('', format);
    const mol = new OB.OBMol();
    try {
      conv.readString(mol, input);
      if (mol.NumAtoms() === 0) throw new Error('That structure could not be read');
      mol.StripSalts(4); // keep the largest fragment

      // Protonate for pH 7.4, then build a 3D conformer. MMFF94 is the best
      // of these; on a device with a small WebAssembly stack it can run out of
      // room on a large or heavily fused ligand, so simpler fields follow.
      mol.AddHydrogensWithParam(false, true, 7.4);
      const gen = new OB.OB3DGenWrapper();
      let used = null;
      let lastError = null;
      for (const ff of ['MMFF94', 'UFF', 'Ghemical']) {
        try { gen.generate3DStructure(mol, ff); used = ff; break; }
        catch (e) { lastError = e; }
      }
      if (!used) {
        throw new Error('A 3D conformer could not be built for this structure'
          + (lastError && lastError.message ? ` (${lastError.message})` : ''));
      }

      conv.setOutFormat('', 'can');
      const smiles = conv.writeString(mol, true).trim();
      conv.setOutFormat('', 'sdf');
      const sdf = conv.writeString(mol, false);
      conv.setOutFormat('', 'pdbqt');
      const pdbqt = conv.writeString(mol, false);
      if (!/^\s*(ATOM|HETATM)/m.test(pdbqt)) throw new Error('No docking-ready atoms were produced');
      return { pdbqt, sdf, forcefield: used, formula: mol.GetFormula(), mw: mol.GetMolWt(true), smiles };
    } finally {
      mol.delete();
    }
  });
}

/**
 * Prepare a rigid receptor: hydrogens added at pH 7.4, Gasteiger charges,
 * no rotatable-bond branches (Vina's rigid receptor convention).
 */
export async function prepareReceptorPDBQT(residues, opts = {}) {
  const { chunkSize = 8, onProgress = () => {}, centre = null } = opts;
  const { OB } = await openBabel();
  const chunks = chunkResidues(residues, chunkSize, centre);
  const lines = [];
  const failed = [];

  for (let i = 0; i < chunks.length; i++) {
    const got = convertFragment(OB, chunks[i]);
    if (got.lines.length) lines.push(...got.lines);
    if (got.failed) failed.push(i);
    onProgress(i + 1, chunks.length);
    await new Promise((r) => setTimeout(r, 0));   // let the phone breathe
  }

  if (!lines.length) throw new Error('The receptor could not be prepared');

  // Serial numbers have to be unique across the whole file.
  const pdbqt = lines
    .map((l, i) => l.slice(0, 6) + String(i + 1).padStart(5, ' ') + l.slice(11))
    .join('\n') + '\n';
  return { pdbqt, nAtoms: lines.length, nChunks: chunks.length, failed };
}

/**
 * Convert one fragment, falling back to a residue at a time if even that
 * fragment is too deep for the WebAssembly stack on this device.
 */
function convertFragment(OB, atoms) {
  const take = (pdbqt) => pdbqt.split('\n').filter((l) => l.startsWith('ATOM') || l.startsWith('HETATM'));
  try {
    return { lines: take(convertChunk(OB, writePDB(atoms))), failed: false };
  } catch (e) {
    const lines = [];
    let failed = false;
    for (const res of groupResidues(atoms)) {
      try {
        lines.push(...take(convertChunk(OB, writePDB(res))));
      } catch (e2) {
        failed = true;
      }
    }
    return { lines, failed };
  }
}

function convertChunk(OB, pdbText) {
  return withConversion(OB, (conv) => {
    conv.setInFormat('', 'pdb');
    const mol = new OB.OBMol();
    try {
      conv.readString(mol, pdbText);
      if (mol.NumAtoms() === 0) throw new Error('empty fragment');
      mol.AddHydrogensWithParam(false, true, 7.4);
      conv.addOption('r', OB.ObConversion_Option_type.OUTOPTIONS, ''); // rigid
      conv.setOutFormat('', 'pdbqt');
      return conv.writeString(mol, false);
    } finally {
      mol.delete();
    }
  });
}

/**
 * Break the receptor into fragments small enough for Open Babel to handle.
 *
 * Its bond and ring perception recurses once per atom, and a whole protein
 * overflows the WebAssembly stack on iOS Safari, which has far less of it than
 * desktop Chrome. Fragments of a dozen residues keep that recursion shallow.
 *
 * Fragments are cut at the residues furthest from the site, so the extra chain
 * termini Open Babel caps and protonates land away from the pocket rather than
 * inside it. Vina ignores the charge column entirely, so the only cost of
 * cutting is those few capping hydrogens.
 */
function chunkResidues(residues, size, centre) {
  const runs = [];
  let run = [];
  let prev = null;
  for (const r of residues) {
    const first = r[0];
    const contiguous = prev && first.chain === prev.chain && first.resSeq - prev.resSeq <= 1;
    if (!contiguous && run.length) { runs.push(run); run = []; }
    run.push(r);
    prev = first;
  }
  if (run.length) runs.push(run);

  const out = [];
  for (const r of runs) {
    if (r.length <= size) { out.push(r.flat()); continue; }
    let start = 0;
    while (start < r.length) {
      let end = Math.min(start + size, r.length);
      if (end < r.length) end = bestCut(r, end, centre);
      out.push(r.slice(start, end).flat());
      start = end;
    }
  }
  return out;
}

/** Within a few residues of the intended cut, take the one furthest from the
 *  site, so capping artefacts stay out of the pocket. */
function bestCut(run, idealEnd, centre) {
  if (!centre) return idealEnd;
  let best = idealEnd;
  let bestD = -Infinity;
  for (let i = Math.max(1, idealEnd - 3); i <= Math.min(run.length - 1, idealEnd + 3); i++) {
    const d = dist(centroid(run[i]), centre);
    if (d > bestD) { bestD = d; best = i; }
  }
  return best;
}

/**
 * Reduce a co-crystallised ligand to its chemistry alone.
 * Everything positional is discarded — only the molecular graph survives, as
 * SMILES — so a redock starts from the same blank slate as a drawn structure.
 */
export async function topologyOnlySmiles(molText, format = 'sdf') {
  const { OB } = await openBabel();
  return withConversion(OB, (conv) => {
    conv.setInFormat('', format);
    const mol = new OB.OBMol();
    try {
      conv.readString(mol, molText);
      if (mol.NumAtoms() === 0) throw new Error('The co-crystallised ligand could not be read');
      mol.StripSalts(4);
      mol.DeleteHydrogens();
      conv.setOutFormat('', 'can');
      const smiles = conv.writeString(mol, true).trim();
      if (!smiles) throw new Error('No SMILES could be derived from the co-crystallised ligand');
      return smiles;
    } finally {
      mol.delete();
    }
  });
}

/** Convert anything Open Babel can read into a PDB block for the viewer. */
export async function toPDB(text, format) {
  const { OB } = await openBabel();
  return withConversion(OB, (conv) => {
    conv.setInFormat('', format);
    const mol = new OB.OBMol();
    try {
      conv.readString(mol, text);
      conv.setOutFormat('', 'pdb');
      return conv.writeString(mol, false);
    } finally {
      mol.delete();
    }
  });
}
