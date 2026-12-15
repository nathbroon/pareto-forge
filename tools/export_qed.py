"""Export RDKit's QED parameters and structural-alert queries for the browser.

The browser build of RDKit (MinimalLib) does not expose QED, so the page
recomputes it from the published Bickerton model. These are RDKit's own
numbers and SMARTS, written out once so the page needs no Python; the
licence is RDKit's (BSD 3-clause), credited in THIRD-PARTY.md.
tools/validate_vs_rdkit.py checks the browser against rdkit.Chem.QED.
"""
import json
from rdkit.Chem import QED

out = {
    "ads": {k: list(v) for k, v in QED.adsParameters.items()},
    "weights_mean": list(QED.WEIGHT_MEAN),
    "weights_max": list(QED.WEIGHT_MAX),
    "acceptors": [p for p in QED.Acceptors] if isinstance(QED.Acceptors[0], str) else None,
    "alerts": None,
}
# Acceptors and StructuralAlerts are compiled queries; recover their SMARTS
from rdkit import Chem
out["acceptors"] = [Chem.MolToSmarts(q) for q in QED.Acceptors]
out["alerts"] = [Chem.MolToSmarts(q) for q in QED.StructuralAlerts]
json.dump(out, open("data/qed.json", "w"), indent=0)
print("acceptors", len(out["acceptors"]), "alerts", len(out["alerts"]))
print(out["weights_mean"], out["weights_max"])
print(json.dumps(out["ads"])[:200])
