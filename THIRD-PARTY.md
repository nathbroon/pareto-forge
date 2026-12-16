# Third-party components

Everything the page needs is vendored, so it runs offline and nothing is fetched
from a third party at runtime.

| Component | Version | Licence | Used for |
| --- | --- | --- | --- |
| [RDKit MinimalLib](https://github.com/rdkit/rdkit) | 2026.09.3 (WASM) | BSD 3-clause | parsing, descriptors, depiction, MMPA, molzip, reactions, MCS |
| [OpenChemLib](https://github.com/cheminfo/openchemlib-js) | full build | BSD 3-clause | 3D conformers and MMFF94s+ minimisation |
| [3Dmol.js](https://3dmol.csb.pitt.edu/) | min build | BSD 3-clause | the 3D viewer |
| [JSME](https://jsme-editor.github.io/) | GWT build | LGPL-2.1 | the structure sketcher |
| [AutoDock Vina](https://vina.scripps.edu/) 1.2.3, compiled by [Webina](https://durrantlab.pitt.edu/webina/) | 1.0.5 build | Apache-2.0 | docking |
| [Open Babel](https://openbabel.org/) (WASM) | — | GPL-2.0 | receptor and ligand preparation for docking |

`data/qed.json` holds RDKit's own QED parameters and SMARTS, exported by
`tools/export_qed.py`; they are RDKit's, under its BSD 3-clause licence.

Bundled structure sets, all from RDKit's own data:

| Set | Source |
| --- | --- |
| `cdk2_fragments` | `rdkit/Contrib/Fastcluster/cdk2.smi` — 47 CDK2 fragments, ZINC identifiers |
| `chembl_series_1017` | `rdkit/Contrib/FreeWilson/data/CHEMBL2321810.smi` — a congeneric series from ChEMBL assay CHEMBL2321810 |
| `nci_diverse_300` | sample of `rdkit/Data/NCI/first_5K.smi` — NCI open compounds |

The Gaussian shape and pharmacophore overlay in `js/shape.js`, and the docking
and preparation modules in `js/dock.js`, `js/prep.js` and `js/pdb.js`, are carried over from
two sibling projects of mine, [Shape & Profile](https://github.com/nathbroon/shape-profile)
and [Dock Lens](https://github.com/nathbroon/dock-lens), both MIT.

Open Babel is GPL-2.0, so the WebAssembly build in `engine/` is distributed under
that licence; the rest of this repository is MIT and the two are kept as separate
files rather than combined into one binary.
