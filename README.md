# Pareto Forge

Multi-objective molecular design that runs entirely in a browser tab. Give it a
starting point, say what "better" means, choose how new structures are made,
and it searches — de novo, fragment-based, enumerated or transform-driven — and
hands back a ranked set with the trade-offs drawn out.

Nothing leaves the machine. RDKit, OpenChemLib, AutoDock Vina and Open Babel are
all compiled to WebAssembly and served from the page itself, so the structures
you type never reach a server. The one exception is fetching a receptor by its
PDB code, which you can avoid by opening a local file instead.

Run it locally with `python tools/serve.py` — see **Running it** below. When the
repository is public, GitHub Pages serves it at
https://nathbroon.github.io/pareto-forge/.

![the interface](docs/screenshot.png)

A pose panel and an overlay panel side by side — the same molecule docked into
2VCI on the left, overlaid on the 3D query on the right:

![3D windows](docs/windows.jpg)

## What it does

**The search space — seven ways to make new molecules**

| Strategy | What it does |
| --- | --- |
| Screen a library | score a set you already have |
| Scaffold and R-groups | a scaffold with `[*:1]` attachment points, times your R-group lists |
| Reaction enumeration | reagent lists through a reaction SMARTS |
| Fragment growing | hang fragments on open positions, keeping the best as a beam |
| Fragment linking | join two fragments through a linker library |
| Transform scan | single-point medicinal-chemistry changes, matched-pair style |
| De novo | a graph genetic algorithm over whole molecules |

Every construction step goes through RDKit itself — MMPA fragmentation for the
cuts, `molzip` for the joins, reaction SMARTS for the transforms — and a product
is only kept if RDKit reads it back as a valid molecule with sensible elements,
charge and size. The fragment pool can be the built-in set or harvested from
your own library, which keeps the search inside chemistry you can actually make.

The de novo search is a graph-based genetic algorithm in the shape of CoG
(Brown, 2003): the chromosome is the molecular graph, crossover exchanges
fragments between two parents at a cut bond, and mutation makes one local change
— grow, swap a substituent, trim, scaffold hop, or apply a transform. Selection
is a tournament on whichever ranking model the profile is using, so with Pareto
ranking it behaves like NSGA-II and with desirability like a fitness tournament.

**The profile — seven ways to say what you want**

* **Desirability, geometric mean** — each property gets a four-point curve; the
  weighted geometric mean means a zero anywhere sinks the molecule.
* **Desirability, weighted sum** — a strong property can compensate for a weak one.
* **Worst term only** — the Chebyshev view: nothing compensates for anything.
* **Probability of success** — each property carries an uncertainty, and the score
  is the chance the molecule really does meet every criterion. Scores come with a
  spread, so candidates that cannot be told apart are not pretended to be ranked.
* **Pareto ranking** — no weights at all. Non-dominated sorting into fronts with
  crowding distance, so the trade-off surface comes back whole.
* **Distance from an ideal** — weighted Euclidean or Manhattan distance from the
  middle of every window.
* **An expression you write** — arithmetic over the property keys, e.g.
  `qed*3 - 0.4*sync + 0.5*shape`, or `-(dock)/heavy` for a ligand-efficiency drive.

Curves are edited where they are drawn: drag a handle to move a limit, or type
the four numbers. A profile you want again can be **saved by name** and brought
back from the list, and exported as JSON to share.

Any objective can also be marked as a **filter**, in which case its outer limits
are hard and candidates that break them rank behind everything feasible. Profiles
export and import as JSON, so a house profile can be kept in version control and
handed round.

**What gets scored**

Properties come from RDKit (MW, cLogP, TPSA, HBD, HBA, rotatable bonds, rings,
Fsp3, heavy atoms, stereocentres, spiro and bridgehead atoms, MR, Labute ASA),
plus QED recomputed from RDKit's own parameters, Delaney's ESOL for solubility,
a synthetic-complexity estimate, and the 116 structural alerts QED uses.

Three objectives are costly, so they are tiered:

* **3D shape and pharmacophore overlap** against the query — conformers from
  OpenChemLib, Gaussian overlay as in shape-it — computed for the best of each
  batch rather than every candidate. Ticking "use the first structure as a 3D
  shape query" puts Shape and Colour in the profile, and a run that scores them
  waits for the reference conformer before it starts. A candidate that never
  reached the 3D tier is scored on the objectives it does have and ranked below
  the ones that were overlaid, rather than being given a zero it never earned.
* **Docking** with AutoDock Vina, run on the hits you choose, never on the whole
  population: it is far too slow for that, and pretending otherwise would be
  dishonest about what a browser can do.
* **Novelty**, as one minus the highest Morgan similarity to the starting set.

**Looking at the answer.** The page is three decks: views on top, structures in
the middle, hits below, each resizable by the handle between them.

**Views** are charts you add as you need them — scatter, histogram, box and
whisker, and the profile as parallel coordinates — arranged as a grid, rows or
columns. Any of them can be **coloured** by any property, by the score or by
Pareto front: a continuous property is cut into five bands and a legend says
what the colours mean, a histogram stacks its bins by those bands, and a box
takes the colour of the band most of its members are in. A box panel can hold
**several properties at once** — MW and cLogP side by side — plotted as
desirability or standardised so they share one axis, and split by front, by
filter or by score quartile if you want both at once. They share one selection: drag a box on the scatter and the same
molecules light up in the histogram, in the box plot, in the profile lines and
in the table. Click a histogram bin or a box to take that group, hold Cmd or
Ctrl to add to what is already picked, and use *Keep only these* to narrow every
view to the selection. Each chart says how many candidates it is showing and how
many of them are selected. A scatter zooms with the wheel or a shift-drag, and
double-click puts it back.

The table is sortable, carries the structures and the per-property desirability
colouring, and switches to a **series** view that finds the common substructure
of the top hits and highlights it. CSV and SDF out.

**Structure panels.** 3D lives in a dock across the middle of the page, between
the plots and the table, so what you are looking at sits beside the numbers
rather than on top of them. Panels can be arranged as a grid, one per row, one
per column or one at a time, dragged into a different order, and undocked into a
window of their own for a second screen — closing that window puts the panel
back where it was, with its contents.

There are two kinds, and they are deliberately not interchangeable:

* an **overlay panel** holds the 3D query and any structures posed against it by
  the shape overlay — all in the same frame, so they can be read on top of each
  other. The `3D` button on a table row adds that structure; if it never reached
  the 3D tier, its overlay is computed there and then.
* a **pose panel** holds docked poses in the receptor's frame, with the receptor
  as cartoon and the co-crystallised ligand as a reference. The `dock` button on
  a row docks that one structure and puts the pose in the panel.

Both kinds can draw the **pharmacophore** as well as the structures: the `pharm`
button puts the feature points on screen — donor, acceptor, cation, anion and
ring centroid, in the same five types the Colour score is scored on — hollow for
the reference and solid for a hit, so a feature that matches reads as a solid
sphere sitting inside an open one, and one that does not stands on its own.

Keeping them apart is the point: a docked pose and a shape overlay are different
conformers found by different methods in different coordinate frames, and laying
one over the other would look like a comparison while meaning nothing. Each panel
carries its own colour key, per-structure visibility, drawing style and hydrogen
toggle, and an `add` menu for the obvious things — the query, the selected hit,
the best five, every pose docked so far. An empty panel says what it is waiting
for rather than showing nothing.

**Settings.** The knobs — random seed, conformers per candidate, how much of each
batch gets the 3D tier, candidate caps, and the appearance — live behind the
Settings button, so the page itself stays about the design. Light and dark,
either pinned or following the system, or turned over by the clock: `By time of day` is light between 07:00 and 19:00 on the
machine's own clock and re-checks itself every few minutes, so a session that
runs into the evening turns over on its own. Everything — plots, desirability
curves, structure depictions, the 3D backgrounds and the native controls — reads
its colours from one set of variables, so both themes stay consistent.

## Running it

It is a static page: there is no server side, no build step and no database.

**On your own machine, with nothing published anywhere:**

```sh
python tools/serve.py
```

That serves the repository at http://localhost:8800 and opens it. It also sends
the two headers that make the page cross-origin isolated, so AutoDock Vina works
straight away — no service worker, no reload. `--port` picks a different port,
`--host 0.0.0.0` makes it reachable from the rest of your network, `--no-open`
leaves the browser alone. Any other static server works too (`python -m
http.server` will do everything except docking).

**Published, for other people to use:** push to a public repository and turn on
GitHub Pages — see `DEPLOYMENT.md`, which also covers what changes when the
repository is private.

Chrome on a desktop is what it is built for; it works in Firefox and Safari, and
on a phone it is cramped but usable.

## Why the tiers matter

A genetic algorithm asks for tens of thousands of scores. Properties cost
microseconds, a conformer ensemble and shape overlay cost tens of milliseconds,
and a docking run costs seconds. Scoring everything the same way would mean
either a tiny search or a long wait, so the cheap tier drives the search, the 3D
tier refines the best of each batch, and docking is reserved for the hits you
decide to spend time on. The table says plainly which candidates never reached
the 3D tier rather than scoring them zero.

## Honesty about the numbers

* **QED** agrees with `rdkit.Chem.QED.qed` to within 1e-15 on a 400-molecule
  sample — it is RDKit's model, recomputed in JavaScript because the WebAssembly
  build does not expose it.
* **logS** is Delaney's ESOL equation, reproduced exactly; it is a 2004 fit, not
  a measurement.
* **SynC is not SA score.** Ertl and Schuffenhauer's score needs unfolded Morgan
  fragment identifiers, which MinimalLib does not expose, so it cannot be
  reproduced here. SynC is an explicit penalty sum over size, ring fusion, spiro
  and bridgehead centres, stereocentres, macrocycles and unusual elements. It
  ranks molecules in roughly the same order (Spearman 0.61 against SA score on
  400 molecules) and should be read as a nudge, not a synthesis route.
* **Docking scores are Vina's**, with the usual caveats, from a rigid receptor
  prepared automatically. Treat them as a sort key, not a prediction.

`VALIDATION.md` has the detail, and `tools/validate_vs_rdkit.py` re-runs the
comparison on every push.

## Repository

```
index.html          the whole interface, with its stylesheet
js/chem.js          properties, QED, complexity, pharmacophore typing
js/objectives.js    desirability, probability, Pareto sorting, expressions
js/build.js         cutting, joining and the construction operators
js/generate.js      the seven search strategies, as generators
js/worker.js        the design worker: scoring tiers and the run loop
js/viewers.js       the structure dock: panels, layouts, undocking
js/popup.js         the undocked panel window
js/shape.js         Gaussian shape and pharmacophore overlay
js/dock.js, prep.js AutoDock Vina and Open Babel, from Dock Lens
js/app.js           the page
data/               bundled sets and QED's parameters
tools/              the test harnesses
```

## Testing

```sh
node tools/engine_test.js          # chemistry and every search strategy, headless
python tools/validate_vs_rdkit.py  # the browser's numbers against RDKit in Python
python tools/test_browser.py       # the real page in headless Chromium
python tools/ci_check.py           # all three, as the workflow runs them
```

## Licence

MIT, Copyright (c) 2026 Nathan Brown, Croftware. The bundled engines keep their
own licences — see `THIRD-PARTY.md`.
