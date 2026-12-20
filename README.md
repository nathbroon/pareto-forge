# Edgeworth

Multi-objective molecular design that runs entirely in a browser tab. Give it a
starting point, say what "better" means, choose how new structures are made,
and it searches — de novo, fragment-based, enumerated or transform-driven — and
hands back a ranked set with the trade-offs drawn out.

Named for Francis Ysidro Edgeworth, who drew the trade-off frontier between
competing objectives in 1881, two decades before Pareto put his name to it — and
because the work here is weighing the worth of a compound at the edge of what is
achievable.

Nothing leaves the machine. RDKit, OpenChemLib, AutoDock Vina and Open Babel are
all compiled to WebAssembly and served from the page itself, so the structures
you type never reach a server. The one exception is fetching a receptor by its
PDB code, which you can avoid by opening a local file instead.

Run it locally with `python tools/serve.py` — see **Running it** below. When the
repository is public, GitHub Pages serves it at
https://nathbroon.github.io/edgeworth/.

![the interface](docs/interface.png)

Charts, structure viewers and the hits table are panes on one desk, sharing one
selection; a model trained on the page is just another column. The desk also
takes a free layout, where every pane is a window to drag, resize and stack:

![free windows](docs/free-windows.png)

A pose panel and an overlay panel side by side — the same molecule docked into
2VCI on the left, overlaid on the 3D query on the right:

![3D windows](docs/windows.jpg)

## What it does

**What goes in — probes, a library, earlier designs**

Three kinds of structure can be opened, and every row in the table records which
kind it is in a **From** column, so a measured compound is never quietly mixed in
with something the generator invented:

| Opened as | What it means |
| --- | --- |
| Probe | a reference you already like — the query, the 3D shape template |
| Library | a set you want to investigate, scored exactly as it stands |
| Earlier designs | designs from a previous round, carried in for comparison |
| Design | made in this run by one of the search strategies |

A library or a design set is a CSV, TSV or SDF with a structure column and any
measurements you already have. Those columns come through untouched and can be
put straight into the profile alongside the computed ones, so you can score on a
measured logD and a predicted one side by side. Three small example files live in
`data/` — `example-probes.csv`, `example-library.csv` and `example-designs.csv` —
and open from the flask button next to each row. They hold real analgesic
structures with invented measurements, marked as such in the file.

**How hard to look — fast, medium or thorough**

A run is costed before it starts: the candidate count and a time estimate appear
under the Run button, and the estimate learns from the runs you have actually
done on this machine rather than guessing forever. Three efforts set the
population, generations and how deep the 3D tier goes — Fast for a look around,
Thorough when the answer matters. Stop lands within a couple of seconds even
with 3D scoring on, and keeps everything scored up to that point.

**Acting on a selection**

Any selection — lassoed on a chart, shift-dragged in the 3D box, picked in the
table — can be summarised, overlaid in 3D or docked straight from the bar above
the desk. The summary pane says how many were chosen and where they came from,
which properties set them apart from everything else (standardised difference,
so a weight and a donor count are comparable), how alike they are to each other
by Tanimoto, and plots the two properties that separate them best. An overlay
pane is a shortlist made by eye, so its own menu will dock what it is showing.

**The views**

Scatter, 3D scatter, histogram, box and whisker, a profile plot across all
objectives, and a model-fit panel. They share one selection: lasso points in
one and the same molecules light up everywhere, including the table. The 3D
scatter puts three properties in a box you turn by dragging — shift-drag draws
a selection rectangle, the wheel zooms, double-click straightens it up — and
the dashed inner box is the part of the space the profile actually wants.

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
  dishonest about what a browser can do. It runs in a worker, so the page keeps
  drawing and *Stop* keeps working while a search is going; it docks the
  selection if there is one and the best few otherwise; and every search has a
  time limit, because an engine that stops inside WebAssembly without saying so
  would otherwise leave the queue behind it waiting for ever. How many hits,
  how hard Vina searches, how many poses to keep, the seed, the threads, the
  time limit and the size of the box are all in Settings. Only the search
  itself needs cross-origin isolation: where a host will not give it — a page
  served without COOP and COEP headers and with the service worker blocked —
  receptors can still be fetched, prepared and inspected, and the page says so
  rather than disabling the lot.
* **Novelty**, as one minus the highest Morgan similarity to the starting set.

**Models — predicting your own endpoints**

The properties above are calculated. The interesting objectives usually are not,
so models can be built here, from your own measured data, and used as objectives
like anything else. Give it a CSV, TSV or SD file with structures and one
endpoint, say which column is which, and it trains in the same worker that does
the design.

The sequence is the one Tropsha and colleagues have argued for since the early
2000s, and none of it is optional:

1. **Curation first.** Structures are parsed, reduced to their largest fragment
   so a salt does not masquerade as a different molecule, and canonicalised.
   Repeat measurements of the same structure are averaged; ones that disagree by
   more than a tolerance you set are dropped, because averaging a contradiction
   invents a number nobody measured.
2. **A test set is held out and never looked at again** — at random, by
   Kennard–Stone so the training set spans the space, or by whole Butina
   clusters, which is the hardest and most realistic split.
3. **k-fold cross-validation inside the training set**, which sets expectations.
   A forest also reports its out-of-bag estimate, which comes free with bagging.
4. **One model is fitted** — random forest by default, with ridge regression and
   similarity-weighted k nearest neighbours as the baselines worth beating. If a
   forest over a fingerprint cannot beat 5-NN over the same fingerprint, the data
   has nothing in it but similarity, and that is worth knowing early.
5. **The held-out set is predicted**, and judged against the Golbraikh–Tropsha
   criteria: Q² > 0.5, R² > 0.6, a regression through the origin with slope
   between 0.85 and 1.15, (R² − R²₀)/R² < 0.1, |R²₀ − R′²₀| < 0.3, and CCC ≥ 0.85.
   Each is reported separately, so a failure says which assumption broke.
6. **The response is scrambled** and the model refitted several times. A
   scrambled model that still predicts has learnt the noise, and the report says
   so in the same units as the real one.
7. **The applicability domain is stated two ways**: leverage in the descriptor
   space against the usual h* = 3(p+1)/n warning limit, drawn as a Williams plot,
   and similarity to the nearest training molecule against a cutoff taken from
   the training set's own nearest-neighbour distribution. A prediction outside
   the domain is still given — refusing to answer helps nobody — but it is marked
   in the table and named in the row's notes as an extrapolation.

Classification works the same way, either from a column of labels or from a
threshold on a continuous endpoint, and is reported with AUC, Matthews'
correlation, balanced accuracy, sensitivity and specificity rather than bare
accuracy, which means nothing on the lopsided sets bioactivity data gives.

Predictions arrive as a property called `m:name`, so they can be plotted,
sorted, given a desirability curve and put in a profile beside MW and cLogP — the
point of building the model in the first place. The forest also reports what it
leaned on, which is the closest thing to a mechanistic reading the method
affords. A model can be saved to a file and reopened later, and travels inside a
bench file with everything else.

**Looking at the answer.** Everything you look at is a **pane on one desk**:
charts, 3D structure viewers and the table of hits, side by side in the same
space and arranged together. Tile them in a grid, one per row, one per column,
one at a time with a strip of tabs, or turn the desk into a small desktop of
free-floating windows. Drag a pane's title onto another to swap the two.

A pane shows what it is and nothing else: an icon, a line saying what it is
showing, and the count. Everything that used to be a row of dropdowns and
buttons is in a menu behind that icon — which axes, which colouring, which
properties, how to split them, where to send the pane. Right-clicking the
header opens the same menu, and the close button appears when the pointer does.

**Charts** are panes you add as you need them — scatter, histogram, box and
whisker, the profile as parallel coordinates, and the fit of a model. Any of them can be
**coloured** by any property, by the score or by
Pareto front: a continuous property is cut into five bands, a histogram stacks
its bins by those bands, and a box
takes the colour of the band most of its members are in. A box panel can hold
**several properties at once** — MW and cLogP side by side — plotted as
desirability or standardised so they share one axis, and split by front, by
filter or by score quartile if you want both at once. They share one selection: drag a box on the scatter and the same
molecules light up in the histogram, in the box plot, in the profile lines and
in the table. Click a histogram bin or a box to take that group, hold Cmd or
Ctrl to add to what is already picked, and use *Keep only these* to narrow every
view to the selection. Each pane says how many candidates it is showing and how
many of them are selected. A scatter zooms with the wheel or a shift-drag, and
double-click puts it back.

The **legend sits under the plot**, not on it. A box floating over the data
hides the very points it describes, and reserving a column for it on the right
wasted a tenth of every chart; underneath, the plot gets the full width of the
pane. Each entry is also a button — click one to select everything in that
band.

The table is sortable, carries the structures and the per-property desirability
colouring, and switches to a **series** view that finds the common substructure
of the top hits and highlights it. CSV and SDF out.

**The panes are almost entirely the thing you are looking at.** A header is a
label rather than a toolbar: no band, no rule, just the kind of chart, what it
is showing and the count, all dim until the pointer is on the pane. Then the
title sharpens, the chart kind takes its colour, and the menu and close button
appear. Everything else — axes, colouring, properties, scale, split — is behind
that menu.

**Structure panes.** 3D sits on the same desk as the plots and the table, so
what you are looking at is beside the numbers rather than on top of them. A pane
can also be sent to a window of its own for a second screen — closing that
window puts it back where it was, with its contents.

The **free layout** turns the desk into a small desktop: every pane becomes a
window that drags by its title bar, resizes from any edge, raises when you click
it, rolls up to its title, or fills the desk on a double-click. Windows snap to
the desk edges and to each other, hold Alt to place one off the grid, and *Tidy*
(⌘J) lays them back out evenly. Where a window sits is remembered as a fraction
of the desk, so a layout made on a wide screen still makes sense on a laptop and
survives being saved in a bench.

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

**The profile starts with five properties** — molecular weight, cLogP, HBA,
HBD and TPSA — and nothing else. Ten curves to read before anything has been
designed is a wall; everything else is one click away under *Property*, and a
preset brings in whatever it needs.

**The profile.** Each property is one line: its name, the curve, and a menu.
The curve is the control — drag its handles to set the window — and the four
limits, the weight, the uncertainty and the filter switch are behind the menu,
for when you know the number you want rather than the shape.

**The interface.** Commands live in a menu bar named for the work rather than
for the filesystem — Bench, Design, Models, Views — and everything else is an
icon that explains itself on hover. Chart kinds, panel kinds, layouts and the
drawing styles are all pictures, so the bars stay narrow and the screen belongs
to the data. Nothing that could be a tooltip is printed on the page.

**Settings.** The knobs — random seed, conformers per candidate, how much of each
batch gets the 3D tier, candidate caps, and the appearance — live behind the
Settings button, so the page itself stays about the design. Light and dark,
either pinned or following the system, or turned over by the clock: `By time of day` is light between 07:00 and 19:00 on the
machine's own clock and re-checks itself every few minutes, so a session that
runs into the evening turns over on its own. Everything — plots, desirability
curves, structure depictions, the 3D backgrounds and the native controls — reads
its colours from one set of variables, so both themes stay consistent.

## Keeping the work

**A bench** is everything the page is holding: the seeds, the search space and
its settings, the profile, every hit with its properties, the 3D conformers and
docked poses that were computed for them, the models, and the charts and panels
with their geometry. *Bench → Save* (⌘S) writes it to a file; where the browser
supports it the file handle is kept, so saving again overwrites the same file the
way a desktop application would, and *Open* (⌘O) brings it all back. The page
also autosaves to IndexedDB after every run — localStorage is nowhere near big
enough for thousands of hits with conformers — so *Restore the last autosave*
recovers a session a closed tab would otherwise have cost.

**Export** gives CSV, TSV or SDF, for every hit, the ones on screen, or the
selection. All three carry every column the run computed — properties, score,
Pareto front, model predictions, docking score and ligand efficiency, and the
parent and operator that made each molecule. The SDF carries geometry as well:
the docked pose where there is one, otherwise the overlay conformer, with a
`geometry` tag saying which, so a file of hits can go straight into whatever
comes next without redoing the 3D.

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

If the page says the search engine or Vina needs cross-origin isolation, it is
being served without those two headers — open it through `tools/serve.py` rather
than from the file system or a plain static server. Everything except the search
worker and docking still works meanwhile: a receptor can be fetched, prepared and
boxed, and the message carries a button that re-registers the fallback service
worker and reloads.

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

3D shape is off until you ask for it: ticking the 3D box adds Shape and Colour
to the profile and builds the query conformer, and unticking it takes them back
out, so an ordinary run never pays for conformer generation.

Conformers are minimised with MMFF94 before they are scored or drawn. The
generator's raw geometry has every bond too long, and not by a constant factor
— aromatic rings by about 14%, saturated ones by 19% — so without it a
five-membered ring looks visibly fatter than the benzene beside it and its
volume, and hence its shape score, is wrong.

The cheap tier only computes what the profile actually asks for: ring statistics,
structural alerts, QED and the synthetic-accessibility estimate are each skipped
when nothing scores on them, and Morgan fingerprints are only built when novelty,
similarity or a model needs them. On a profile of the five basics that is roughly
twice the throughput of computing everything, with identical numbers for the
properties that are computed — the engine tests check both.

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
* **A model built here is as good as the data put into it**, and the report says
  so in numbers: the external Q² or AUC, the scrambled equivalent, and how much
  of the test set fell inside the applicability domain. The forest is a plain
  CART ensemble with histogram splits — no boosting, no hyper-parameter search —
  because a model you can explain and retrain in ten seconds is worth more here
  than a tuned one you cannot. Predictions outside the domain are marked as
  extrapolations wherever they appear.

`VALIDATION.md` has the detail, and `tools/validate_vs_rdkit.py` re-runs the
comparison on every push.

## Repository

```
index.html          the whole interface, with its stylesheet
js/chem.js          properties, QED, complexity, pharmacophore typing
js/objectives.js    desirability, probability, Pareto sorting, expressions
js/build.js         cutting, joining and the construction operators
js/generate.js      the seven search strategies, as generators
js/worker.js        the design worker: scoring tiers, the run loop, training
js/qsar.js          forests, ridge, neighbours, validation statistics, domains
js/train.js         curation, splitting, cross-validation, scrambling, reports
js/models.js        the model builder, the registry and the report
js/viewers.js       the structure panes: 3D viewers, items, undocking
js/desk.js          the one desk: panes, their headers, layouts, tabs
js/windows.js       the free-form window layer
js/charts.js        the charts and the selection they share
js/ui.js            icons, tooltips, menus
js/chrome.js        the menu bar and the tool rows
js/session.js       saving and reopening a bench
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
