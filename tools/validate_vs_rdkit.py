"""Check the browser's chemistry against RDKit itself.

The page recomputes a few things RDKit's WebAssembly build does not expose -
QED above all - so every push compares the browser's numbers with
rdkit-python's on a real set of molecules rather than against stored
expectations. Where the two cannot agree by construction (the synthetic
complexity term is not SA score) the comparison is a rank correlation and is
reported, not asserted.

    python tools/validate_vs_rdkit.py [--n 300]
"""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

from rdkit import Chem, RDLogger
from rdkit.Chem import Crippen, Descriptors, QED, rdMolDescriptors

RDLogger.DisableLog('rdApp.*')
ROOT = Path(__file__).resolve().parent.parent
sys.path.append(str(Path(Chem.__file__).parent.parent / 'Contrib' / 'SA_Score'))

N = 300
if '--n' in sys.argv:
    N = int(sys.argv[sys.argv.index('--n') + 1])


def sample():
    smiles = []
    for name in ('nci_diverse_300.smi', 'chembl_series_1017.smi', 'cdk2_fragments.smi'):
        for line in (ROOT / 'data' / name).read_text().splitlines():
            s = line.strip().split()
            if s:
                smiles.append(s[0])
    return smiles[::max(1, len(smiles) // N)][:N]


def spearman(a, b):
    def ranks(v):
        order = sorted(range(len(v)), key=lambda i: v[i])
        r = [0.0] * len(v)
        for pos, i in enumerate(order):
            r[i] = pos
        return r
    ra, rb = ranks(a), ranks(b)
    n = len(a)
    mean_a = sum(ra) / n
    mean_b = sum(rb) / n
    num = sum((x - mean_a) * (y - mean_b) for x, y in zip(ra, rb))
    den = (sum((x - mean_a) ** 2 for x in ra) * sum((y - mean_b) ** 2 for y in rb)) ** 0.5
    return num / den if den else 0.0


def main():
    smiles = sample()
    with tempfile.NamedTemporaryFile('w', suffix='.smi', delete=False) as fh:
        fh.write('\n'.join(smiles))
        tmp = fh.name
    raw = subprocess.run(['node', str(ROOT / 'tools/dump_props.js'), tmp],
                         capture_output=True, text=True, check=True).stdout
    browser = json.loads(raw)
    print(f'{len(browser)} molecules through both engines\n')

    rows = []
    for b in browser:
        m = Chem.MolFromSmiles(b['smiles'])
        if m is None:
            continue
        rows.append((b, m))

    failures = []

    def compare(name, key, fn, tol):
        worst = 0.0
        worst_smi = ''
        for b, m in rows:
            if b.get(key) is None:
                continue
            d = abs(b[key] - fn(m))
            if d > worst:
                worst, worst_smi = d, b['smiles']
        ok = worst <= tol
        print(f"  {'ok  ' if ok else 'FAIL'} {name}: largest difference {worst:.4g}"
              f" (tolerance {tol}){'' if ok else f' on {worst_smi}'}")
        if not ok:
            failures.append(name)

    print('descriptors straight from RDKit, as a sanity check on the mapping')
    compare('molecular weight', 'mw', Descriptors.MolWt, 0.02)
    compare('cLogP', 'clogp', Crippen.MolLogP, 0.001)
    compare('TPSA', 'tpsa', rdMolDescriptors.CalcTPSA, 0.01)
    compare('rotatable bonds', 'rotb', rdMolDescriptors.CalcNumRotatableBonds, 0)
    compare('aromatic rings', 'rings_ar', rdMolDescriptors.CalcNumAromaticRings, 0)
    compare('fraction sp3', 'fsp3', rdMolDescriptors.CalcFractionCSP3, 0.001)

    print('\nQED, recomputed in JavaScript from RDKit\'s own parameters')
    compare('QED', 'qed', QED.qed, 0.005)

    print('\nstructural alerts (QED\'s own list)')
    compare('alert count', 'alerts',
            lambda m: sum(1 for q in QED.StructuralAlerts if m.HasSubstructMatch(q)), 0)

    print('\nESOL, which has no RDKit equivalent - checked against the published equation')

    def esol(m):
        aromatic = sum(1 for a in m.GetAtoms() if a.GetIsAromatic())
        heavy = m.GetNumHeavyAtoms()
        return (0.16 - 0.63 * Crippen.MolLogP(m) - 0.0062 * Descriptors.MolWt(m)
                + 0.066 * rdMolDescriptors.CalcNumRotatableBonds(m)
                - 0.74 * (aromatic / heavy if heavy else 0))
    compare('logS (ESOL)', 'logs', esol, 0.02)

    print('\nsynthetic complexity is not SA score, so this is a rank comparison, not a test')
    try:
        import sascorer
        a = [b['sync'] for b, m in rows]
        c = [sascorer.calculateScore(m) for b, m in rows]
        print(f'  Spearman against Ertl & Schuffenhauer SA score: {spearman(a, c):.3f}'
              f' (n={len(a)})')
    except Exception as err:            # noqa: BLE001
        print(f'  SA score unavailable here ({err})')

    print('\n' + ('all checks passed' if not failures
                  else f"{len(failures)} failed: {', '.join(failures)}"))
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
