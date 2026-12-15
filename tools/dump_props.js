/* Writes the page's own property calculation for a list of SMILES, as JSON on
   stdout, so tools/validate_vs_rdkit.py can compare it with RDKit in Python.
     node tools/dump_props.js file.smi > props.json
*/
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
vm.runInThisContext(fs.readFileSync(path.join(root, 'js/chem.js'), 'utf8'));
const initRDKitModule = require(path.join(root, 'vendor/RDKit_minimal.js'));

const smilesList = fs.readFileSync(process.argv[2], 'utf8')
  .split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean);

initRDKitModule().then((RDKit) => {
  const q = JSON.parse(fs.readFileSync(path.join(root, 'data/qed.json'), 'utf8'));
  const ctx = Chem.makeContext(RDKit, q);
  const out = [];
  smilesList.forEach((smi) => {
    let mol = null;
    try {
      mol = RDKit.get_mol(smi);
      if (!mol || !mol.is_valid()) return;
      out.push(Object.assign({ smiles: mol.get_smiles() }, Chem.cheapProperties(mol, ctx)));
    } catch (err) { /* skip */ } finally { if (mol) mol.delete(); }
  });
  process.stdout.write(JSON.stringify(out));
});
