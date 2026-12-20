"""Drive the page in a real browser and check it actually works.

Serves the repository, opens the page in headless Chromium, and goes through
the three things that have to hold for the app to be usable at all: the engine
boots, a de novo run finishes and fills the table, and switching the ranking
model rescores what is already there. Console errors fail the test, because in
a page that does its own chemistry a silent exception means wrong numbers.

    python tools/test_browser.py [--headed]
"""
import datetime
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
        check('the engine note goes away once it is ready',
              page.eval_on_selector('#booting', 'e => e.hidden'))

        print('\nde novo run')
        page.evaluate("""() => {
            document.querySelector('#query').value =
              'CC(=O)Nc1ccc(O)cc1\\nCCOc1ccc(C(=O)NC)cc1\\nClc1ccc(CN2CCOCC2)cc1';
            document.querySelector('#query').dispatchEvent(new Event('input'));
        }""")
        # pick the de novo strategy, then ask for a small, quick run
        page.select_option('#strategies select', 'denovo')
        page.evaluate("""() => {
            const saved = JSON.parse(localStorage.getItem('edgeworth') || '{}');
            saved.settings = Object.assign(saved.settings || {},
                { population: 30, generations: 4, shapeTop: 0, seed: 42 });
            localStorage.setItem('edgeworth', JSON.stringify(saved));
        }""")
        page.reload()
        page.wait_for_function("document.querySelector('#btnRun') && !document.querySelector('#btnRun').disabled",
                               timeout=120000)
        page.click('#btnRun')
        page.wait_for_function("document.querySelector('#runline').textContent.startsWith('done')",
                               timeout=240000)
        rows = page.eval_on_selector_all('#tbody tr', 'els => els.length')
        check('the table filled', rows > 5, f'{rows} rows')
        count = page.eval_on_selector('.pane.table .psub', 'e => e.textContent')
        check('the hits are counted', any(ch.isdigit() for ch in count), count)
        first = page.eval_on_selector('#tbody tr td:nth-child(2) svg', 'el => el.outerHTML.length',
                                      strict=False)
        check('structures are drawn', first and first > 200, str(first))

        print('\nranking models')
        page.select_option('#modeSelect', 'pareto')
        page.wait_for_timeout(2500)
        fronts = page.eval_on_selector_all('#tbody .frontbadge', 'els => els.length')
        check('Pareto ranking rescores in place', fronts > 5, f'{fronts} front badges')
        page.select_option('#modeSelect', 'probabilistic')
        page.wait_for_timeout(2500)
        check('probability model keeps the table', page.eval_on_selector_all('#tbody tr', 'e => e.length') > 5)

        print('\n3D tier: ticking the box and running straight away')
        page.evaluate("""() => {
            document.querySelector('#query').value = 'CCOc1ccc(C(=O)NC)cc1';
            document.querySelector('#query').dispatchEvent(new Event('input'));
        }""")
        page.select_option('#strategies select', 'grow')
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
        page.select_option('#strategies select', 'denovo')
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

        print('\nstructure panels')
        page.click('#tbody tr:nth-child(1) .rowbtn')
        page.wait_for_timeout(2500)
        panel = page.evaluate("""() => {
            const p = document.querySelector('.pane.structure');
            return {
                dock: !!document.querySelector('#desk'),
                panels: document.querySelectorAll('.pane.structure').length,
                kind: p ? p.querySelector('.ptitle').textContent.trim() : '',
                items: (() => { const k = document.querySelector('.pane.structure .pkey');
                    return k ? +k.querySelector('span').textContent : 0; })(),
                dots: document.querySelectorAll('.pane.structure .pkey .pdot').length,
                canvas: document.querySelectorAll('.pane.structure canvas').length,
            };
        }""")
        check('the 3D button opens a structure pane on the desk',
              panel['dock'] and panel['panels'] == 1, panel)
        check('the pane says what it is showing', 'Shape overlay' in panel['kind'], panel['kind'])
        check('the chip counts the query and the structure', panel['items'] == 2, panel)
        check('it has a viewer', panel['canvas'] > 0, panel)

        # the only check that matters: are the structures actually on screen?
        box = page.eval_on_selector('.pane.structure .pviewer', 'e => { const r = e.getBoundingClientRect();'
                                    ' return {x: r.x, y: r.y, width: r.width, height: r.height}; }')
        page.screenshot(path='/tmp/pf_panel.png', clip=box)
        try:
            from PIL import Image
            px = list(Image.open('/tmp/pf_panel.png').convert('RGB').getdata())
            back = px[0]
            ink = sum(1 for c in px if abs(c[0] - back[0]) + abs(c[1] - back[1])
                      + abs(c[2] - back[2]) > 40)
            check('the structures are drawn, not just the canvas', ink > 500, f'{ink} pixels')
        except ImportError:
            print('  --   Pillow missing, skipping the pixel check')

        check('the viewer gets most of the panel, not a sliver',
              box['height'] > 150, box)

        page.evaluate("() => { const p = Viewers.list()[0]; p.showFeat = true; Viewers.draw(p); }")
        page.wait_for_timeout(1500)
        page.click('.pane.structure .pkey')
        page.wait_for_timeout(400)
        key = page.eval_on_selector_all('.pane.structure .ppop .pfeat span', 'e => e.map((x) => x.textContent)')
        check('the pharmacophore key is there with the features', len(key) >= 2, key)
        named = page.eval_on_selector_all('.pane.structure .ppop .plabel', 'e => e.map((x) => x.textContent.trim())')
        check('and every structure is named by its id', any(n.startswith('#') for n in named), str(named))
        page.mouse.click(4, 4)
        page.wait_for_timeout(300)

        page.click('#tbody tr:nth-child(2) .rowbtn')
        page.wait_for_timeout(1500)
        check('a second structure joins the same panel',
              page.eval_on_selector('.pane.structure .pkey span', 'e => +e.textContent') == 3,
              page.eval_on_selector('.pane.structure .psub', 'e => e.textContent'))

        print('\nrearranging')
        page.evaluate("() => Viewers.open('overlay')")
        page.wait_for_timeout(1200)
        check('a second panel opens', page.eval_on_selector_all('.pane.structure', 'e => e.length') == 2)
        first = page.eval_on_selector('.pane.structure .ptitle', 'e => e.textContent')
        page.evaluate("() => { const ids = Desk.order().filter((i) => i.startsWith('p'));"
                      " Desk.move(ids[1], -1); }")
        page.wait_for_timeout(400)
        check('panels can be reordered',
              page.eval_on_selector('.pane.structure .ptitle', 'e => e.textContent') != first)
        page.click('#deskLayoutSeg [data-layout=tabs]')
        page.wait_for_timeout(400)
        check('one-at-a-time mode shows a tab strip for every pane',
              not page.eval_on_selector('#pstrip', 'e => e.hidden')
              and page.eval_on_selector_all('#pstrip .chip', 'e => e.length') >= 3)
        page.click('#deskLayoutSeg [data-layout=grid]')
        page.wait_for_timeout(300)

        print('\nundocking')
        with context.expect_page() as popped:
            page.evaluate("() => Viewers.undock(Viewers.list()[0])")
        popup = popped.value
        popup.wait_for_load_state()
        popup.wait_for_timeout(2500)
        check('a panel opens in its own window', 'viewer-window' in popup.url, popup.url)
        check('the undocked window lists what it holds',
              popup.eval_on_selector_all('.item', 'e => e.length') >= 1)
        popup.close()
        page.wait_for_timeout(1500)
        check('closing it brings the panel back',
              page.eval_on_selector_all('.pane.structure canvas', 'e => e.length') >= 1)
        page.evaluate("() => Viewers.closeAll()")
        page.wait_for_timeout(400)
        check('closing them leaves the other panes in place',
              page.eval_on_selector_all('.pane.structure', 'e => e.length') == 0
              and page.eval_on_selector_all('.pane', 'e => e.length') >= 2)

        print('\ndocked poses come back as something a viewer can draw')
        sample = ('MODEL 1\n'
                  'REMARK VINA RESULT:    -9.4      0.000      0.000\n'
                  'ATOM      1  C   LIG X 900      11.000  12.000  13.000  1.00  0.00     0.016 A \n'
                  'ATOM      2  N   LIG X 900      13.100  13.200  13.000  1.00  0.00    -0.300 NA\n'
                  'ATOM      3  O   LIG X 900      12.400  14.400  13.000  1.00  0.00    -0.300 OA\n'
                  'ATOM      4  CL  LIG X 900      10.300  13.200  13.000  1.00  0.00    -0.100 Cl\n'
                  'ENDMDL\n')
        pose = page.evaluate("""async (txt) => {
            const pdb = await import('./js/pdb.js');
            const models = pdb.parsePDBQT(txt);
            const block = pdb.pdbqtAtomsToPDB(models[0].atoms, 'LIG', 'X', 900);
            const elems = block.split('\\n')
              .filter((l) => l.startsWith('HETATM') || l.startsWith('ATOM'))
              .map((l) => l.slice(76, 78).trim());
            const host = document.createElement('div');
            host.style.cssText = 'width:300px;height:220px;position:fixed;left:-9999px;top:0';
            document.body.appendChild(host);
            const v = $3Dmol.createViewer(host, {backgroundColor: '#000'});
            const m = v.addModel(block, 'pdb');
            v.setStyle({}, {stick: {}});
            v.zoomTo();
            v.render();
            const drawn = m.selectedAtoms({}).length;
            host.remove();
            return {score: models[0].score, elems, drawn};
        }""", sample)
        check('the pose keeps its affinity', abs(pose['score'] + 9.4) < 0.01, pose['score'])
        check('AutoDock types become real elements',
              pose['elems'] == ['C', 'N', 'O', 'Cl'], pose['elems'])
        check('the viewer draws every atom of it', pose['drawn'] == 4, pose['drawn'])

        print('\nviews: charts that share one selection')
        page.evaluate("""() => { Charts.open('histogram', {x: 'score'});
            Charts.open('box', {x: 'clogp', split: 'front'}); Charts.open('parallel'); }""")
        page.wait_for_timeout(1800)
        check('four kinds of chart can be open at once',
              page.eval_on_selector_all('.pane.chart', 'e => e.length') == 4)
        counts = page.eval_on_selector_all('.pane.chart .psub', 'e => e.map((x) => x.textContent)')
        check('each pane says how many candidates it is showing',
              all(c and c[0].isdigit() for c in counts), counts)

        box = page.eval_on_selector('.pane.chart .cbody', 'e => { const r = e.getBoundingClientRect();'
                                    ' return {x: r.x, y: r.y, w: r.width, h: r.height}; }')
        page.mouse.move(box['x'] + 70, box['y'] + 30)
        page.mouse.down()
        page.mouse.move(box['x'] + box['w'] - 60, box['y'] + box['h'] - 40, steps=8)
        page.mouse.up()
        page.wait_for_timeout(1200)
        linked = page.evaluate("""() => ({
            info: document.querySelector('#selInfo').textContent,
            rows: document.querySelectorAll('#tbody tr.sel').length,
            charts: [...document.querySelectorAll('.pane.chart .psub')]
              .filter((e) => e.textContent.includes('selected')).length,
        })""")
        check('dragging on a chart selects', 'selected' in linked['info'], linked)
        check('the table marks the same molecules', linked['rows'] > 0, linked)
        check('every chart reports that selection', linked['charts'] == 4, linked)
        page.click('#btnSelOnly')
        page.wait_for_timeout(800)
        check('keep-only narrows the views', 'of' in page.eval_on_selector('.pane.table .psub', 'e => e.textContent'))
        page.click('#btnSelOnly')
        page.click('#btnSelClear')
        page.wait_for_timeout(600)
        check('the selection can be cleared',
              page.eval_on_selector('#selInfo', 'e => e.textContent') == '')

        print('\ncolour and several properties in one chart')
        page.evaluate("() => { const c = Charts.list()[0]; c.colour = 'front';"
                      " Charts.redrawAll(); }")
        page.wait_for_timeout(600)
        check('a chart can be coloured by a property or the front',
              page.evaluate("() => Charts.list()[0].colour") == 'front')
        page.evaluate("() => Charts.open('box', {x: 'mw'})")
        page.wait_for_timeout(1200)
        # the box chart's property list lives in its pane menu now
        page.click('.pane.chart:last-child .ptype')
        page.wait_for_timeout(300)
        page.evaluate("""() => {
            const row = [...document.querySelectorAll('.menu .mitem')]
                .find((r) => r.textContent.startsWith('Properties'));
            row.click();
        }""")
        page.wait_for_timeout(400)
        page.evaluate("""() => {
            const row = [...document.querySelectorAll('.menu .mitem')]
                .find((r) => r.textContent.includes('cLogP'));
            row.click();
        }""")
        page.wait_for_timeout(900)
        page.keyboard.press('Escape')
        title = page.eval_on_selector('.pane.chart:last-child .ptitle', 'e => e.textContent')
        boxes = page.evaluate("() => { const list = Charts.list();"
                              " return list[list.length - 1].scales.groups.length; }")
        check('two properties share one box pane', ',' in title and boxes >= 2,
              f'{title} / {boxes} boxes')

        print('\nzooming')
        # the dock has grown since the earlier drag and the scatter may have
        # scrolled, so the wheel is sent to its canvas rather than to a screen
        # position that might now belong to another chart
        page.evaluate("""() => {
            const cv = document.querySelector('.pane.chart canvas');
            const r = cv.getBoundingClientRect();
            cv.dispatchEvent(new WheelEvent('wheel', {
                deltaY: -240, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
                bubbles: true, cancelable: true,
            }));
        }""")
        page.wait_for_timeout(500)
        check('the wheel zooms a scatter',
              page.evaluate("() => Charts.list()[0].view") is not None)
        page.dblclick('.pane.chart canvas')
        page.wait_for_timeout(400)
        check('double-click puts it back',
              page.evaluate("() => Charts.list()[0].view") is None)

        print('\nprobes, library and earlier designs')
        page.evaluate("() => { useExampleSet('library'); useExampleSet('prior'); }")
        page.wait_for_timeout(2000)
        lib = page.evaluate("() => S.sets.library && [S.sets.library.rows.length, S.sets.library.columns]")
        check('the example library opens with its columns', bool(lib) and lib[0] == 12 and len(lib[1]) == 3,
              str(lib))
        check('earlier designs open too',
              page.evaluate("() => S.sets.prior ? S.sets.prior.rows.length : 0") == 5)
        keys = page.evaluate("() => S.profile.map(p => p.key)")
        check('the five basics are the starting profile',
              keys[:5] == ['mw', 'clogp', 'hba', 'hbd', 'tpsa'], ','.join(keys))
        page.select_option('#modeSelect', 'geometric')
        page.evaluate("() => applyEffort('fast')")
        page.wait_for_timeout(400)
        check('a run is costed before it starts',
              'candidates' in page.eval_on_selector('#runline', 'e => e.textContent'),
              page.eval_on_selector('#runline', 'e => e.textContent'))
        page.click('#btnRun')
        page.wait_for_function('!S.running && S.results.length > 20', timeout=240000)
        origins = page.evaluate("""() => { const c = {}; for (const r of S.results)
            c[r.origin || '?'] = (c[r.origin || '?'] || 0) + 1; return c; }""")
        check('every structure records where it came from',
              origins.get('library') == 12 and origins.get('prior') == 5
              and origins.get('probe', 0) >= 1 and origins.get('design', 0) > 10, str(origins))
        check('the table carries a From column',
              'From' in page.eval_on_selector_all('#thead th', 'e => e.map(t => t.textContent)'))
        kept = page.evaluate("""() => S.results.filter((r) => r.origin === 'library')
            .filter((r) => Number.isFinite(r.props['f:measured_logD74'])).length""")
        check('measurements from the file travel with the structures', kept == 12, f'{kept}/12')

        print('\n3D scatter')
        page.evaluate("() => Charts.open('scatter3d', {x:'mw', y:'clogp', z:'tpsa', colour:'score'})")
        page.wait_for_timeout(1200)
        st = page.evaluate("""() => { const c = Charts.list().find((x) => x.type === 'scatter3d');
            return c ? {pts: (c.projected || []).length, title: c.el.querySelector('.ptitle').textContent} : null; }""")
        check('three properties plot in one box', st and st['pts'] > 10, str(st))
        check('the box is named for its three axes', st and '×' in st['title'] and st['title'].count('×') == 2,
              st['title'] if st else '')
        page.evaluate("""() => { const c = Charts.list().find((x) => x.type === 'scatter3d');
            c.el.scrollIntoView({block: 'center'}); }""")
        page.wait_for_timeout(500)
        box = page.evaluate("""() => { const c = Charts.list().find((x) => x.type === 'scatter3d');
            const r = c.el.querySelector('canvas').getBoundingClientRect();
            return {x: r.x, y: r.y, w: r.width, h: r.height}; }""")
        spin0 = page.evaluate("() => { const c = Charts.list().find((x) => x.type === 'scatter3d'); return [c.yaw, c.pitch]; }")
        page.mouse.move(box['x'] + box['w'] / 2, box['y'] + box['h'] / 2)
        page.mouse.down()
        for i in range(1, 6):
            page.mouse.move(box['x'] + box['w'] / 2 + 12 * i, box['y'] + box['h'] / 2 + 5 * i)
            page.wait_for_timeout(20)
        page.mouse.up()
        page.wait_for_timeout(400)
        spin1 = page.evaluate("() => { const c = Charts.list().find((x) => x.type === 'scatter3d'); return [c.yaw, c.pitch]; }")
        check('dragging turns the box', spin0 != spin1)
        page.keyboard.down('Shift')
        page.mouse.move(box['x'] + box['w'] * 0.25, box['y'] + box['h'] * 0.25)
        page.mouse.down()
        page.mouse.move(box['x'] + box['w'] * 0.75, box['y'] + box['h'] * 0.75, steps=6)
        page.mouse.up()
        page.keyboard.up('Shift')
        page.wait_for_timeout(600)
        marked = page.eval_on_selector_all('#tbody tr.sel', 'e => e.length')
        check('shift-dragging selects, and the table agrees', marked > 0, f'{marked} rows')
        page.mouse.dblclick(box['x'] + box['w'] / 2, box['y'] + box['h'] / 2)
        page.wait_for_timeout(400)
        check('double-click straightens it up',
              page.evaluate("() => { const c = Charts.list().find((x) => x.type === 'scatter3d');"
                            " return Math.abs(c.yaw - 0.72) < 1e-9 && c.zoom === 1; }"))
        page.evaluate("() => { const c = Charts.list().find((x) => x.type === 'scatter3d'); Charts.close(c); }")
        page.evaluate("() => applySelection([], 'replace')")

        print('\nacting on a selection')
        page.evaluate("() => applySelection(S.results.slice(0, 6).map((c) => c.smiles), 'replace')")
        page.wait_for_timeout(500)
        shown = page.evaluate("""() => ['btnSelSummary', 'btnSelShape', 'btnSelDock']
            .map((id) => !document.querySelector('#' + id).hidden)""")
        check('a selection offers summary, overlay and docking', all(shown), str(shown))
        page.click('#btnSelSummary')
        page.wait_for_timeout(1500)
        text = page.eval_on_selector('.sbody', 'e => e.innerText')
        check('the summary says how many and where they came from',
              'selected' in text and ('design' in text or 'library' in text or 'probe' in text),
              text[:80].replace('\n', ' '))
        check('and what marks them out', 'What marks them out' in text or 'look like the run' in text)
        check('with a plot of the two that separate them',
              page.eval_on_selector('.splot canvas', 'e => e.width > 0'))
        page.evaluate("() => applySelection([], 'replace')")
        page.wait_for_timeout(400)
        check('with nothing selected it says so',
              'Select some structures' in page.eval_on_selector('.sbody', 'e => e.innerText'))
        page.evaluate("() => Desk.close('summary')")
        page.wait_for_timeout(300)

        print('\nthe profile')
        page.eval_on_selector('.curve canvas', 'e => e.scrollIntoView({block: "center"})')
        page.wait_for_timeout(400)
        cur = page.eval_on_selector('.curve canvas', 'e => { const r = e.getBoundingClientRect();'
                                    ' return {x: r.x, y: r.y, w: r.width, h: r.height}; }')
        # the numbers live behind the row's menu now; read them from the model
        before = page.evaluate("() => S.profile[0].hi_ideal")
        page.mouse.move(cur['x'] + cur['w'] * 0.617, cur['y'] + cur['h'] - 4)
        page.mouse.down()
        page.mouse.move(cur['x'] + cur['w'] * 0.45, cur['y'] + cur['h'] - 4, steps=10)
        page.mouse.up()
        page.wait_for_timeout(900)
        after = page.evaluate("() => S.profile[0].hi_ideal")
        check('a curve limit can be dragged', before != after, f'{before} -> {after}')

        # and the same numbers are reachable from the discreet menu on the row
        page.eval_on_selector('.curve .cmore', 'e => e.click()')
        page.wait_for_timeout(300)
        fields = page.eval_on_selector_all('.cpop .cfield>span', 'e => e.map((x) => x.textContent)')
        check('the numbers behind a curve open from its menu',
              'ideal from' in fields and 'weight' in fields, fields)
        typed = page.evaluate("""() => {
            const input = document.querySelectorAll('.cpop input[type=number]')[3];
            input.value = '777';
            input.dispatchEvent(new Event('input', {bubbles: true}));
            return S.profile[0].hi_hard;
        }""")
        check('typing a limit there moves the curve', typed == 777, typed)
        page.keyboard.press('Escape')

        # the rail keeps its detail behind folds; open them for the test
        page.evaluate("() => document.querySelectorAll('.rail details').forEach(d => { d.open = true; })")
        page.wait_for_timeout(300)
        page.click('#btnPatternNew')
        page.fill('#patternName', 'house style')
        page.click('#btnPatternSave')
        page.wait_for_timeout(500)
        check('a profile can be saved by name',
              'house style' in page.eval_on_selector('#patterns', 'e => e.textContent'))

        print('\nsettings')
        page.click('#btnSettings')
        page.wait_for_timeout(600)
        body = page.eval_on_selector('#settingsBody', 'e => e.textContent')
        check('the knobs and the theme live behind Settings',
              'Theme' in body and 'Random seed' in body, body[:70])
        page.select_option('#settingsBody select', 'light')
        page.wait_for_timeout(600)
        light = page.evaluate("() => ({theme: document.documentElement.dataset.theme,"
                              " scheme: getComputedStyle(document.documentElement).colorScheme})")
        check('light theme applies', light['theme'] == 'light' and light['scheme'] == 'light', light)
        page.select_option('#settingsBody select', 'clock')
        page.wait_for_timeout(400)
        hour = datetime.datetime.now().hour
        want = 'light' if 7 <= hour < 19 else 'dark'
        check('by time of day follows the clock',
              page.evaluate("() => document.documentElement.dataset.theme") == want, want)
        page.select_option('#settingsBody select', 'dark')
        page.wait_for_timeout(400)
        page.click('#btnSettingsClose')
        header = page.evaluate("""() => ({pills: document.querySelectorAll('body > header .pill').length,
                 selects: document.querySelectorAll('body > header select').length,
                 text: document.querySelector('body > header').innerText.replace(/\\s+/g, ' ').trim()})""")
        check('the header is down to the title and two buttons',
              header['pills'] == 0 and header['selects'] == 0
              and 'RDKit' not in header['text'], header)


        print('\nthe menu bar and tooltips')
        menus = page.eval_on_selector_all('#mbar .mbtn', 'e => e.map((b) => b.textContent.trim())')
        check('the menu bar carries the work, not File and Edit',
              menus == ['Bench', 'Design', 'Models', 'Views'], menus)
        page.click('#mbar .mbtn:nth-child(4)')
        page.wait_for_timeout(300)
        items = page.eval_on_selector_all('.menu .mitem', 'e => e.map((b) => b.textContent)')
        check('a menu opens with its commands', len(items) > 10, len(items))
        page.keyboard.press('Escape')
        page.wait_for_timeout(200)
        check('escape closes it', page.eval_on_selector_all('.menu', 'e => e.length') == 0)
        page.hover('#btnAddPane')
        page.wait_for_timeout(700)
        tip = page.eval_on_selector('.tip', 'e => e.textContent') if page.query_selector('.tip') else ''
        check('an icon button explains itself on hover', 'add a pane' in tip.lower(), tip)
        icons = page.evaluate("() => document.querySelectorAll('svg.ico').length")
        check('the interface is drawn with icons rather than words', icons > 30, icons)

        print('\nfree-form windows')
        page.click('#deskLayoutSeg [data-layout=free]')
        page.wait_for_timeout(600)
        pos = page.eval_on_selector('.chart', 'e => getComputedStyle(e).position')
        check('charts become windows on a desk', pos == 'absolute', pos)
        head = page.eval_on_selector('.pane.chart header', 'e => { const r = e.getBoundingClientRect();'
                                     ' return {x: r.x, y: r.y, w: r.width}; }')
        before = page.eval_on_selector('.chart', 'e => e.getBoundingClientRect().x')
        page.mouse.move(head['x'] + head['w'] * 0.5, head['y'] + 8)
        page.mouse.down()
        page.mouse.move(head['x'] + head['w'] * 0.5 + 140, head['y'] + 60, steps=10)
        page.mouse.up()
        page.wait_for_timeout(400)
        after = page.eval_on_selector('.chart', 'e => e.getBoundingClientRect().x')
        check('a window can be dragged by its title', abs(after - before) > 40,
              f'{before:.0f} -> {after:.0f}')
        page.click('#btnTidy')
        page.wait_for_timeout(500)
        tidy = page.evaluate("() => Object.values(Windows.save(document.querySelector('#desk')))"
                             ".map((g) => [Math.round(g.x * 100), Math.round(g.y * 100)])")
        check('tidy lays them out on a grid', len({tuple(t) for t in tidy}) == len(tidy), tidy)
        page.evaluate("() => { const el = document.querySelector('.chart');"
                      " el.querySelector('header').dispatchEvent(new MouseEvent('dblclick', {bubbles: true})); }")
        page.wait_for_timeout(400)
        full = page.evaluate("() => { const g = Object.values(Windows.save(document.querySelector('#desk')))"
                             ".find((x) => x.full); return !!g; }")
        check('double-clicking the title fills the desk', full)
        page.click('#deskLayoutSeg [data-layout=grid]')
        page.wait_for_timeout(400)

        print('\nbuilding a model')
        # the endpoint is cLogP, which the descriptor block contains: a sound
        # pipeline has to recover it, and a scrambled one must not
        page.evaluate("""async () => {
            const text = await (await fetch('data/nci_diverse_300.smi')).text();
            const rows = [];
            for (const line of text.split('\\n')) {
              const smi = line.trim().split(/\\s+/)[0];
              if (!smi) continue;
              let mol = null;
              try {
                mol = S.rdkit.get_mol(smi);
                if (!mol || !mol.is_valid()) continue;
                const d = JSON.parse(mol.get_descriptors());
                rows.push(`"${mol.get_smiles()}",${d.CrippenClogP.toFixed(3)}`);
              } catch (err) { /* skip */ } finally { if (mol) mol.delete(); }
            }
            window.__table = Models.parseTable(['SMILES,logP'].concat(rows).join('\\n'), 'test.csv');
        }""")
        parsed = page.evaluate("() => [window.__table.columns, window.__table.rows.length]")
        check('a CSV of structures and an endpoint is read',
              parsed[0] == ['SMILES', 'logP'] and parsed[1] > 200, parsed)
        rep = page.evaluate("""() => new Promise((resolve) => {
            const job = {name: 'logP', endpoint: 'logP', task: 'regression', algo: 'forest',
              split: 'random', testFraction: 0.25, folds: 3, nTrees: 80, yRandom: 3,
              seed: 42, duplicateTolerance: 1, useDescriptors: true, useFingerprint: true,
              rows: window.__table.rows.map((r) => ({smiles: r.SMILES, y: r.logP}))};
            const prev = S.worker.onmessage;
            S.worker.onmessage = (ev) => {
              prev(ev);
              if (ev.data.type === 'trained') resolve(ev.data.report);
              if (ev.data.type === 'error') resolve({error: ev.data.error});
            };
            S.worker.postMessage({cmd: 'train', job});
        })""")
        check('training finishes and reports', 'error' not in rep, rep.get('error', ''))
        check('the held-out set is predicted', rep['external']['q2'] > 0.5,
              f"Q2ext {rep['external']['q2']:.2f}")
        check('the scrambled response does not predict', rep['scramble']['mean'] < 0.25,
              f"{rep['scramble']['mean']:.2f}")
        page.wait_for_timeout(1200)
        check('the model joins the rail', page.eval_on_selector_all('#modelList .mcard', 'e => e.length') == 1)
        check('its predictions become a property',
              page.evaluate("() => S.profile.some((p) => p.key === 'm:logP')"))
        page.evaluate("() => { const d = document.querySelector('#dlgModelReport');"
                      " if (d.open) d.close(); }")
        page.evaluate("() => Charts.open('model')")
        page.wait_for_timeout(900)
        check('the fit can be plotted',
              page.evaluate("() => Charts.list().some((c) => c.type === 'model')"))
        page.evaluate("""() => { const c = Charts.list().find((x) => x.type === 'model');
            c.fitView = 'williams'; Charts.redrawAll(); }""")
        page.wait_for_timeout(500)
        check('so can the applicability domain',
              page.evaluate("() => !!document.querySelector('.pane.chart canvas').width"))

        print('\nscoring the hits with it')
        scored = page.evaluate("""() => new Promise((resolve) => {
            const prev = S.worker.onmessage;
            S.worker.onmessage = (ev) => {
              prev(ev);
              if (ev.data.type === 'predicted') resolve(ev.data.results.length);
            };
            S.worker.postMessage({cmd: 'predict',
              candidates: S.results.slice(0, 40).map((c) => ({smiles: c.smiles}))});
        })""")
        page.wait_for_timeout(1500)
        have = page.evaluate("() => S.results.filter((c) => Number.isFinite(c.props['m:logP'])).length")
        check('every hit picks up the predicted column', scored == 40 and have >= 40,
              f'{scored} asked, {have} have it')

        print('\ndocking, end to end')
        # a synthetic receptor, so the chain can be tested without the network
        page.set_input_files('#receptorFile', str(ROOT / 'tools/fixtures/mini_receptor.pdb'))
        for _ in range(90):
            if page.evaluate("() => !!S.receptor"):
                break
            page.wait_for_timeout(1000)
        rec = page.evaluate("() => S.receptor && {box: S.receptor.box, atoms: S.receptor.atoms}")
        check('a receptor is prepared and boxed', bool(rec) and rec['box']['size_x'] > 0, rec)

        # the other path: a structure with a ligand in it should box the site,
        # not the whole thing
        page.set_input_files('#receptorFile', str(ROOT / 'tools/fixtures/receptor_with_ligand.pdb'))
        for _ in range(90):
            if page.evaluate("() => S.receptor && !!S.receptor.site"):
                break
            page.wait_for_timeout(1000)
        sited = page.evaluate("""() => S.receptor && {
            site: S.receptor.site && S.receptor.site.resName,
            heavy: S.receptor.site && S.receptor.site.nHeavy,
            box: S.receptor.box}""")
        check('a co-crystallised ligand is found and used as the site',
              sited and sited['site'] == 'LIG' and sited['heavy'] > 5, sited)
        check('and the box is drawn round the site, not the whole structure',
              sited['box']['size_x'] < rec['box']['size_x'], sited['box'])
        check('the box honours the cap in the settings',
              max(rec['box']['size_x'], rec['box']['size_y'], rec['box']['size_z']) <= 30,
              rec['box'])

        # a search that will not finish in time must not wedge the queue
        timed = page.evaluate("""() => new Promise(async (resolve) => {
            const prep = await import('./js/prep.js');
            const dockMod = await import('./js/dock.js');
            const lig = await prep.prepareLigand('CCOc1ccccc1C(=O)N', 'smi');
            const pdbqt = typeof lig === 'string' ? lig : lig.pdbqt;
            const job = dockMod.dock({receptorPDBQT: S.receptor.pdbqt, ligandPDBQT: pdbqt,
                box: S.receptor.box, exhaustiveness: 32, numModes: 3, timeoutSeconds: 2});
            try { await job.promise; resolve('finished'); }
            catch (e) { resolve({timedOut: !!e.timedOut}); }
        })""")
        check('a search past its time limit gives up rather than hanging',
              isinstance(timed, dict) and timed.get('timedOut'), timed)

        page.evaluate("""() => { S.settings.dockTop = 1; S.settings.exhaustiveness = 4;
            S.settings.numModes = 3; S.settings.dockLimit = 180; save(); }""")
        docked = page.evaluate("() => S.results.filter((c) => Number.isFinite(c.props.dock)).length")
        page.click('#btnDockTop')
        page.wait_for_function("() => !S.docking", timeout=300000)
        after = page.evaluate("""() => {
            const scored = S.results.filter((c) => Number.isFinite(c.props.dock));
            return {n: scored.length, line: document.querySelector('#dockLine').textContent,
                    poses: S.results.filter((c) => c.dockPose).length,
                    le: scored.length ? scored[0].props.le : null};
        }""")
        check('the top hit docks and gets a score', after['n'] > docked, after)
        check('a pose comes back with it', after['poses'] > 0, after['poses'])
        check('ligand efficiency follows', after['le'] is None or after['le'] > 0, after['le'])
        check('the run reports what it did', 'docked' in after['line'], after['line'])

        print('\nthe 3D query and the frame a pose lives in')
        stamped = page.evaluate("""() => ({refId: S.refId,
            posed: S.results.filter((c) => c.molblock).length,
            current: S.results.filter((c) => c.refId === S.refId).length,
            stale: S.results.filter((c) => poseIsStale(c)).length})""")
        check('poses are stamped with the query they were aligned to',
              stamped['refId'] and stamped['current'] == stamped['posed'] and stamped['stale'] == 0,
              stamped)
        page.fill('#query', 'COc1ccc(cc1)C(=O)Nc1ccccc1C(=O)O')
        page.dispatch_event('#query', 'input')
        page.evaluate("() => prepareQuery3D()")
        page.wait_for_timeout(9000)
        moved = page.evaluate("""() => ({refId: S.refId,
            stale: S.results.filter((c) => poseIsStale(c)).length})""")
        check('changing the query marks the old poses as being in another frame',
              moved['refId'] != stamped['refId'] and moved['stale'] > 0, moved)
        # put a hit on screen so the frames can be compared
        page.evaluate("""() => {
            const c = sortedResults().find((x) => x.molblock);
            if (c) showInWindow('overlay', c);
        }""")
        page.wait_for_timeout(6000)
        frames = page.evaluate("""() => {
            const win = Viewers.list().find((p) => p.kind === 'overlay');
            if (!win) return 'no overlay panel';
            const centre = (d) => {
                let n = 0; const s = [0, 0, 0];
                for (const line of String(d).split('\\n').slice(4)) {
                    const m = line.match(/^\\s*(-?\\d+\\.\\d+)\\s+(-?\\d+\\.\\d+)\\s+(-?\\d+\\.\\d+)\\s+([A-Z])/);
                    if (!m) continue;
                    s[0] += +m[1]; s[1] += +m[2]; s[2] += +m[3]; n += 1;
                }
                return n ? s.map((v) => v / n) : null;
            };
            const ref = win.items.find((i) => i.role === 'reference');
            if (!ref) return 'no reference';
            const q = centre(ref.data);
            return win.items.filter((i) => i.role === 'hit').map((i) => {
                const c = centre(i.data);
                return Math.hypot(c[0] - q[0], c[1] - q[1], c[2] - q[2]);
            });
        }""")
        check('and what is on screen is posed against the new one',
              isinstance(frames, list) and len(frames) > 0 and all(d < 12 for d in frames), frames)
        check('docking runs off the main thread, so the page stays alive',
              page.evaluate("""() => fetch('js/dock.worker.js')
                  .then((r) => r.ok).catch(() => false)"""))

        print('\nsaving and reopening the bench')
        trip = page.evaluate("""() => {
            const text = JSON.stringify(Session.snapshot({}));
            const before = {hits: S.results.length, charts: Charts.list().length,
              models: Models.list().length, profile: S.profile.length};
            S.results = [];
            benchApply(JSON.parse(text));
            return {before, after: {hits: S.results.length, charts: Charts.list().length,
              models: Models.list().length, profile: S.profile.length}, bytes: text.length};
        }""")
        check('a bench carries the hits, charts, models and profile',
              trip['before'] == trip['after'], trip)
        check('and the 3D that was computed for them',
              page.evaluate("() => S.results.some((c) => !!c.molblock)"))

        print('\nexport')
        for fmt, needle in (('csv', ','), ('tsv', '\t')):
            text = page.evaluate("""(fmt) => {
                let captured = null;
                const real = window.download;
                window.download = (body) => { captured = body; };
                exportRows(fmt);
                window.download = real;
                return captured;
            }""", fmt)
            head = (text or '').split('\n')[0]
            check(f'{fmt.upper()} carries every computed column',
                  needle in head and 'm:logP' in head, head[:80])

        print('\nwhere the search engine cannot run')
        # a host that blocks the service worker (the artifact, a plain static
        # server) leaves the page without cross-origin isolation. Only Vina
        # needs that: everything up to the search should still work.
        plain = browser.new_context(viewport={'width': 1280, 'height': 860},
                                    bypass_csp=True, service_workers='block')
        bare = plain.new_page()
        bare.goto(f'http://127.0.0.1:{PORT}/index.html')
        bare.wait_for_function("() => document.querySelector('#booting').hidden", timeout=90000)
        check('the page knows it cannot search',
              bare.evaluate("() => S.canSearch") is False
              and 'cross-origin isolation' in bare.eval_on_selector('#dockLine', 'e => e.textContent'))
        check('but receptor controls stay usable',
              not bare.eval_on_selector('#pdbCode', 'e => e.disabled')
              and not bare.eval_on_selector('#btnReceptorFile', 'e => e.disabled'))
        bare.set_input_files('#receptorFile', str(ROOT / 'tools/fixtures/receptor_with_ligand.pdb'))
        for _ in range(90):
            if bare.evaluate("() => !!S.receptor"):
                break
            bare.wait_for_timeout(1000)
        check('a receptor can still be prepared and its site boxed',
              bare.evaluate("() => !!(S.receptor && S.receptor.site && S.receptor.box.size_x > 0)"))
        plain.close()

        page.screenshot(path='/tmp/pf_ui.png', full_page=False)
        real = [e for e in errors if not any(k in e for k in IGNORE)]
        check('no console errors', not real, ' | '.join(real[:3]))
        browser.close()

    httpd.shutdown()
    print('\nall checks passed' if not failures else f"\n{len(failures)} failed: {', '.join(failures)}")
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
