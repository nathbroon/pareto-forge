# Validation

The page does its own chemistry, so a silent disagreement with RDKit would mean
wrong numbers presented confidently. Everything below is re-run by
`tools/ci_check.py` on every push, against RDKit itself rather than against
stored expectations.

## Properties, against rdkit-python

400 molecules drawn from the three bundled sets, through both engines:

| Quantity | Largest difference | Tolerance |
| --- | --- | --- |
| Molecular weight | 2e-13 | 0.02 |
| cLogP (Crippen) | 3e-15 | 0.001 |
| TPSA | 6e-14 | 0.01 |
| Rotatable bonds | 0 | 0 |
| Aromatic rings | 0 | 0 |
| Fraction sp3 | 0 | 0.001 |
| QED | 6e-16 | 0.005 |
| Structural alerts | 0 | 0 |
| logS (ESOL) | 4e-15 | 0.02 |

QED is the interesting one. MinimalLib exposes no QED, so the page recomputes
Bickerton's model in JavaScript from RDKit's own ADS parameters and queries,
exported by `tools/export_qed.py`. Two details are easy to get wrong and both
are covered by the comparison:

* QED's **AROM** term is not the aromatic-ring count. It is the number of SSSR
  rings left after deleting ring atoms that have a non-aromatic neighbour, which
  counts three rings in a fluorene where `NumAromaticRings` counts two. With no
  way to delete atoms in MinimalLib, the page reaches the same number by
  subtracting the rings that contain such an atom from the SSSR count.
* Ring membership comes from matching ring-size queries, because the JSON RDKit
  writes is kekulised and does not always carry its ring extension. Those
  queries use `~` for the bonds: with the default single-or-aromatic bond a ring
  holding a double bond is missed, and the AROM term then silently drifts.

## Synthetic complexity is not SA score

Ertl and Schuffenhauer's score needs the unfolded Morgan fragment identifiers
and their frequencies in PubChem; MinimalLib exposes neither, so the score
cannot be reproduced in the browser and the page does not claim to.

`SynC` is instead an explicit penalty sum, documented in `js/chem.js`: size
beyond 22 heavy atoms, spiro and bridgehead centres, non-aromatic rings beyond
the first, stereocentres, macrocycles, fused-ring pairs and elements outside the
common set. On 400 molecules it correlates with SA score at Spearman 0.61. That
is enough to push a search away from the obviously awkward and not enough to
compare two reasonable molecules, which is how the documentation describes it.

Alternatives were tried — heavier size weighting, penalties on three-, four-,
seven- and eight-membered rings, an Fsp3 term — and all of them scored worse
against SA score, so the simpler form stayed.

## The construction operators

`tools/engine_test.js` builds molecules with every operator and checks each
product is a real molecule: grow, swap, trim, crossover, scaffold hop, link and
transform. It also checks that

* products are canonical and unique — the search never scores the same structure
  twice, and a duplicate would quietly inflate a run;
* harvesting a library yields caps with exactly one attachment point and linkers
  with exactly two;
* a de novo run with a fixed seed gives the same best hit every time, so a result
  can be reproduced from the seed and the settings alone.

## The objective models

Also in `tools/engine_test.js`: the geometric and probabilistic scores stay in
range, hard filters reject, the expression parser agrees with the same
arithmetic evaluated directly (including unary minus), and non-dominated sorting
puts the right points on the front of a hand-made set.

## The page itself

`tools/test_browser.py` drives the real page in headless Chromium: the engine
boots, a de novo run finishes and fills the table with drawn structures,
switching the ranking model rescores what is already there, the series view finds
a scaffold, and the trade-off plot has ink on it. Console errors fail the test.

## What is not validated here

* **Docking scores** are AutoDock Vina's own, from a receptor prepared
  automatically by Open Babel with no manual inspection of protonation,
  tautomers or waters. A score is a sort key.
* **Conformers** come from OpenChemLib with an optional MMFF94s+ minimisation.
  Three conformers is the default, which is enough to order candidates and not
  enough to settle a pose.
* **The shape overlay** is carried over from Shape & Profile, where it is checked
  against RDKit's own `rdShapeAlign` — that comparison lives in that repository.
