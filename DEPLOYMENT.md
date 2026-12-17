# Deploying it

The app is a static site: serve the repository and it works. There is no build
step, no bundler and no server-side anything.

## On your own machine only

```sh
python tools/serve.py
```

http://localhost:8800, nothing published, everything working — including
docking, because the server sends the cross-origin isolation headers itself
rather than leaning on the service worker. This is the right way to run it from
a private repository, and the fastest way to try a change.

## A private repository and GitHub Pages

They do not go together on a personal free account: GitHub Free for personal
accounts includes Pages in public repositories only, and turning a repository
private switches its Pages site off. The options, in the order most people want
them:

1. **Run it locally** (above). Nothing is published, and docking is better
   supported than on Pages.
2. **Make the repository public again.** Pages comes back at the same URL, with
   the same caveat it always had: the site and the source are both public.
3. **GitHub Pro.** Pages can then publish from a private repository — but the
   *site* is still public to anyone with the link. Private source, public page.
4. **Privately published Pages**, where the site is only visible to people with
   read access to the repository, needs an organization on GitHub Enterprise
   Cloud. That is the only configuration where the published site itself is
   access-controlled.
5. **Another static host with a password or an identity check** — Cloudflare
   Pages with Access, or Netlify with password protection — if you want a URL
   you can hand to a colleague without making anything public. The app is just
   files; any of them will serve it, and the two headers in
   `tools/serve.py` are worth setting there too.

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
