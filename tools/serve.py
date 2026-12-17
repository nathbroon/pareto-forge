"""Run Pareto Forge on this machine, with nothing published anywhere.

    python tools/serve.py

Serves the repository on http://localhost:8800 and opens it. Stop it with
Ctrl-C. Everything the app does — RDKit, conformers, the shape overlay, Vina
docking — runs in the browser, so this is a plain static file server; it just
sets two headers the hosted copy has to fake with a service worker:

    Cross-Origin-Opener-Policy: same-origin
    Cross-Origin-Embedder-Policy: require-corp

Those make the page cross-origin isolated, which is what SharedArrayBuffer and
so AutoDock Vina need. Docking therefore works here without the service worker
and without a reload.

Options:
    --port 8800      a different port
    --host 0.0.0.0   reachable from other machines on your network
                     (the default binds to this machine only)
    --no-open        don't open a browser
"""
import argparse
import functools
import http.server
import os
import socketserver
import sys
import threading
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class Handler(http.server.SimpleHTTPRequestHandler):
    """Static files, plus the headers that make Vina usable."""

    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        '.wasm': 'application/wasm',
        '.smi': 'text/plain',
        '.pdbqt': 'text/plain',
        '.mjs': 'text/javascript',
    }

    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        # a local run is for editing, so never let the browser hold an old file
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, fmt, *args):
        if '--verbose' in sys.argv:
            super().log_message(fmt, *args)


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--port', type=int, default=8800)
    ap.add_argument('--host', default='127.0.0.1')
    ap.add_argument('--no-open', action='store_true')
    ap.add_argument('--verbose', action='store_true')
    args = ap.parse_args()

    os.chdir(ROOT)
    socketserver.TCPServer.allow_reuse_address = True
    handler = functools.partial(Handler, directory=str(ROOT))
    port = args.port
    for attempt in range(20):
        try:
            httpd = socketserver.ThreadingTCPServer((args.host, port), handler)
            break
        except OSError:
            port += 1
    else:
        print(f'Could not find a free port near {args.port}.')
        return 1

    url = f'http://{"localhost" if args.host == "127.0.0.1" else args.host}:{port}/'
    print(f'Pareto Forge is running at {url}')
    print(f'  serving {ROOT}')
    print('  cross-origin isolated, so docking works without the service worker')
    if args.host != '127.0.0.1':
        print('  reachable from your network — anyone who can reach this machine can open it')
    print('  Ctrl-C to stop')
    if not args.no_open:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print('\nstopped')
    return 0


if __name__ == '__main__':
    sys.exit(main())
