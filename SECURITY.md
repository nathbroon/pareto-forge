# Security and privacy

## Nothing leaves the browser

Structures typed, pasted or drawn here are processed on the device. The
Content-Security-Policy in `index.html` is what enforces that rather than a
promise: `default-src 'self'` with `connect-src 'self' https://files.rcsb.org`
means the page cannot open a connection to anywhere else, so a mistake in the
code cannot leak a structure to a third party.

The single outside host is the PDB file service, used only when you type a PDB
code to fetch a receptor. Open a local PDB file instead and the page talks to
nothing at all. Nothing is stored server-side: the profile, settings and the
text you typed are kept in the browser's own local storage, and clearing site
data removes them.

There is no analytics, no telemetry and no error reporting.

One loosening is worth naming: `script-src` allows `'unsafe-eval'`, because
Open Babel's WebAssembly glue builds functions from strings and will not load
without it. That is about what code may run, not about where data may go —
`connect-src` is what stops a structure leaving the device, and it is
unchanged. If you do not need docking, delete `'unsafe-eval'` from the policy
in `index.html` and everything else still works.

## What the page runs

Four WebAssembly engines — RDKit, OpenChemLib, AutoDock Vina and Open Babel —
all vendored in this repository at the versions listed in `THIRD-PARTY.md`.
Nothing is loaded from a CDN, so what is reviewed here is what runs.

`coi-serviceworker.js` installs a service worker that adds the COOP and COEP
headers Vina's threaded build needs. It touches responses from this origin only.

## Reporting something

Open an issue, or write to nathan@croftware.com. If it is a genuine security
problem rather than a bug, please say so in the subject and do not include a
working exploit in a public issue.
