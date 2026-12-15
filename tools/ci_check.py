"""Everything the workflow runs, in one command.

    python tools/ci_check.py

1. the engine harness on Node - chemistry, operators, every search strategy
2. the browser's numbers against rdkit-python
3. the real page in headless Chromium
"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STEPS = [
    ('engine', [sys.executable and 'node', str(ROOT / 'tools/engine_test.js')]),
    ('agreement with RDKit', [sys.executable, str(ROOT / 'tools/validate_vs_rdkit.py'), '--n', '400']),
    ('the page in a browser', [sys.executable, str(ROOT / 'tools/test_browser.py')]),
]

failed = []
for name, cmd in STEPS:
    print(f"\n{'=' * 60}\n{name}\n{'=' * 60}", flush=True)
    if subprocess.run(cmd, cwd=ROOT, check=False).returncode:
        failed.append(name)

print('\n' + ('all checks passed' if not failed else f"failed: {', '.join(failed)}"))
sys.exit(1 if failed else 0)
