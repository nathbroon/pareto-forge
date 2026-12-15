# Deploying it

The app is a static site: serve the repository and it works. There is no build
step, no bundler and no server-side anything.

## GitHub Pages

Push to `main` and enable Pages on the repository (Settings → Pages → deploy
from branch `main`, folder `/`). That is how
https://nathbroon.github.io/pareto-forge/ is published.

Docking needs `SharedArrayBuffer`, which needs cross-origin isolation, which
needs COOP and COEP response headers that Pages cannot send. `coi-serviceworker.js`
installs a service worker that adds them locally and reloads once; the rest of
the app works whether or not that succeeds.

## Any other static host

Copy the repository and serve it. Two headers are worth sending if the host
allows it, and make docking work without the service worker:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

Serving `.wasm` as `application/wasm` lets the browser compile while streaming,
which cuts a second or two off the first load.

## Behind a firewall, with no internet at all

Everything except fetching a receptor by its PDB code works offline. Drop the
`connect-src https://files.rcsb.org` clause from the policy in `index.html` if
you want to guarantee the page cannot reach anything, and load receptors from
local files.

## House settings

`config.json` carries everything a deployment might want to change — the title,
subtitle, organisation name, accent colour and the default profile preset — so
no code edit is needed to brand it.

A house objective profile is best kept as a JSON file exported from the page
(Export, in the profile panel). Anyone can import it, and it can live in version
control beside the project it belongs to.
