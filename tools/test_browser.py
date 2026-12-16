"""Drive the page in a real browser and check it actually works.

Serves the repository, opens the page in headless Chromium, and goes through
the three things that have to hold for the app to be usable at all: the engine
boots, a de novo run finishes and fills the table, and switching the ranking
model rescores what is already there. Console errors fail the test, because in
a page that does its own chemistry a silent exception means wrong numbers.

    python tools/test_browser.py [--headed]
"""
import http.server
import json
import socketserver
import subprocess
import sys
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 8911
IGNORE = ('favicon', 'coi-serviceworker', 'ServiceWorker', 'rcsb.org')


def serve():
    handler = http.server.SimpleHTTPRequestHandler
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(('127.0.0.1', PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def main():
    import os
    os.chdir(ROOT)
    httpd = serve()
    failures = []

    def check(name, cond, detail=''):
        print(f"  {'ok  ' if cond else 'FAIL'} {name}{'' if cond else f' - {detail}'}")
        if not cond:
            failures.append(name)

    with sync_playwright() as p:
        browser = p.chromium.launch(headless='--headed' not in sys.argv)
        # the page's own CSP forbids eval, which is also how Playwright evaluates
        # expressions, so the test context bypasses it; the shipped policy is
        # checked separately by tools/ci_check.py
        context = browser.new_context(viewport={'width': 1500, 'height': 940}, bypass_csp=True)
        page = context.new_page()
        errors = []
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/index.html')

        print('boot')
        page.wait_for_function("document.querySelector('#btnRun') && !document.querySelector('#btnRun').disabled",
                               timeout=120000)
        check('engine reports ready', 'RDKit' in page.inner_text('#pillEngine'),
              page.inner_text('#pillEngine'))

        print('\nde novo run')
        page.evaluate("""() => {
            document.querySelector('#query').value =
              'CC(=O)Nc1ccc(O)cc1\\nCCOc1ccc(C(=O)NC)cc1\\nClc1ccc(CN2CCOCC2)cc1';
            document.querySelector('#query').dispatchEvent(new Event('input'));
        }""")
        # pick the de novo strategy, then ask for a small, quick run
        page.click('.scard[data-id=denovo]')
        page.evaluate("""() => {
            const saved = JSON.parse(localStorage.getItem('pareto-forge') || '{}');
            saved.settings = Object.assign(saved.settings || {},
                { population: 30, generations: 4, shapeTop: 0, seed: 42 });
            localStorage.setItem('pareto-forge', JSON.stringify(saved));
        }""")
        page.reload()
        page.wait_for_function("document.querySelector('#btnRun') && !document.querySelector('#btnRun').disabled",
                               timeout=120000)
        page.click('#btnRun')
        page.wait_for_function("document.querySelector('#runline').textContent.startsWith('done')",
                               timeout=240000)
        rows = page.eval_on_selector_all('#tbody tr', 'els => els.length')
        check('the table filled', rows > 5, f'{rows} rows')
        count = page.inner_text('#pillCount')
        check('candidates counted', any(ch.isdigit() for ch in count), count)
        first = page.eval_on_selector('#tbody tr td:nth-child(2) svg', 'el => el.outerHTML.length',
                                      strict=False)
        check('structures are drawn', first and first > 200, str(first))

        print('\nranking models')
        page.click('#modes .chip:nth-child(5)')   # Pareto ranking
        page.wait_for_timeout(2500)
        fronts = page.eval_on_selector_all('#tbody .frontbadge', 'els => els.length')
        check('Pareto ranking rescores in place', fronts > 5, f'{fronts} front badges')
        page.click('#modes .chip:nth-child(4)')   # probability of success
        page.wait_for_timeout(2500)
        check('probability model keeps the table', page.eval_on_selector_all('#tbody tr', 'e => e.length') > 5)

        print('\n3D tier: ticking the box and running straight away')
        page.evaluate("""() => {
            document.querySelector('#query').value = 'CCOc1ccc(C(=O)NC)cc1';
            document.querySelector('#query').dispatchEvent(new Event('input'));
        }""")
        page.click('.scard[data-id=grow]')
        page.check('#use3d')
        page.click('#btnRun')      # no pause: the reference must be waited for
        page.wait_for_function("document.querySelector('#runline').textContent.startsWith('done')",
                               timeout=300000)
        three_d = page.evaluate("""() => {
            const hdr = [...document.querySelectorAll('#thead th')].map((t) => t.textContent);
            const col = hdr.indexOf('Shape');
            const rows = [...document.querySelectorAll('#tbody tr')].slice(0, 5)
              .map((r) => [...r.querySelectorAll('td')].map((t) => t.textContent.trim()));
            return { col, vals: rows.map((r) => (col >= 0 ? r[col] : null)) };
        }""")
        check('ticking the 3D box puts Shape in the profile', three_d['col'] > 0, three_d)
        good = [v for v in three_d['vals'] if v not in (None, '', '—')]
        check('the top hits carry real shape scores',
              len(good) >= 3 and all(float(v) > 0 for v in good), three_d['vals'])
        check('3D-scored hits rank above ones that never reached the tier',
              three_d['vals'][0] not in (None, '', '—'), three_d['vals'])

        print('\nstopping a run keeps what it found')
        page.click('.scard[data-id=denovo]')
        page.click('#btnRun')
        page.wait_for_function("document.querySelector('#runline').textContent.includes('generation')",
                               timeout=120000)
        page.wait_for_timeout(2500)
        page.click('#btnStop')
        page.wait_for_function("document.querySelector('#runline').textContent.startsWith('stopped')",
                               timeout=120000)
        page.wait_for_timeout(1000)
        stopped_rows = page.eval_on_selector_all('#tbody tr', 'e => e.length')
        check('a stopped run still fills the table', stopped_rows > 5, f'{stopped_rows} rows')

        print('\n3D windows')
        page.click('#tbody tr:nth-child(1) .rowbtn')
        page.wait_for_timeout(2500)
        win = page.evaluate("""() => {
            const w = [...document.querySelectorAll('.vwin')];
            return {
                n: w.length,
                kind: w[0] ? w[0].querySelector('.vkind').textContent.trim() : '',
                items: w[0] ? w[0].querySelectorAll('.vitem').length : 0,
                canvas: w[0] ? w[0].querySelectorAll('canvas').length : 0,
            };
        }""")
        check('the 3D button opens an overlay window', win['n'] == 1, win)
        check('the window says what kind it is', 'Shape overlay' in win['kind'], win['kind'])
        check('it lists the query and the structure', win['items'] == 2, win)
        check('it renders', win['canvas'] > 0, win)
        page.click('#tbody tr:nth-child(2) .rowbtn')
        page.wait_for_timeout(1500)
        check('a second structure joins the same window',
              page.eval_on_selector_all('.vwin .vitem', 'e => e.length') == 3)
        page.click('#btnWinOverlay')
        page.wait_for_timeout(500)
        page.click('#btnWinTile')
        page.wait_for_timeout(500)
        tiled = page.evaluate("() => [...document.querySelectorAll('.vwin')].map((w) => w.style.left)")
        check('a second window tiles beside the first',
              len(tiled) == 2 and tiled[0] != tiled[1], tiled)
        page.click('#btnWinClose')
        page.wait_for_timeout(300)
        check('closing clears them all',
              page.eval_on_selector_all('.vwin', 'e => e.length') == 0)

        print('\nplots and panes')
        page.click('.tab[data-pane=parallel]')
        page.wait_for_timeout(600)
        page.click('.tab[data-pane=rgroups]')
        page.wait_for_timeout(2000)
        cards = page.eval_on_selector_all('.rgcard', 'els => els.length')
        check('series view renders cards', cards > 3, f'{cards} cards')
        page.click('.tab[data-pane=plot]')
        page.wait_for_timeout(600)
        drawn = page.evaluate("""() => {
            const c = document.querySelector('#plot');
            const g = c.getContext('2d');
            const d = g.getImageData(0, 0, c.width, c.height).data;
            let n = 0;
            for (let i = 3; i < d.length; i += 400) if (d[i] > 0) n += 1;
            return n;
        }""")
        check('trade-off plot has ink on it', drawn > 50, str(drawn))

        page.click('.tab[data-pane=plot]')
        page.wait_for_timeout(500)
        state = page.evaluate("""() => ({
            rows: document.querySelectorAll('#tbody tr').length,
            tableHidden: document.querySelector('#table').hidden,
            emptyHidden: document.querySelector('#emptyNote').hidden,
        })""")
        check('the table is still there at the end',
              state['rows'] > 5 and not state['tableHidden'] and state['emptyHidden'],
              json.dumps(state))
        page.evaluate("() => document.querySelector('.railscroll').scrollTo(0, 0)")
        page.wait_for_timeout(300)
        page.screenshot(path='/tmp/pf_ui.png', full_page=False)
        real = [e for e in errors if not any(k in e for k in IGNORE)]
        check('no console errors', not real, ' | '.join(real[:3]))
        browser.close()

    httpd.shutdown()
    print('\nall checks passed' if not failures else f"\n{len(failures)} failed: {', '.join(failures)}")
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
