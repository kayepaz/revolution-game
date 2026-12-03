# Maps

Interactive viewer: https://kayepaz.github.io/revolution-game/viewer/ (source in `viewer/index.html`).

One JSON + one SVG per map, rebuilt from the 2001 artwork and `revolution.mdb`.

- `*.json`: the map data the app uses. Country `id`s match `tblcountry.countryid` and continent `id`s match `tblbonus.contid`.
  - `countries[].path`: SVG path (even-odd fill) in `viewBox` units, which are 2× the original 760 px images.
  - `countries[].label` / `labelRoom`: centre and radius for a troop badge (the most interior point of the country).
  - `countries[].legacyXY`: the original `tblcountry.x,y`, kept for reference.
  - `adjacency`: undirected pairs, symmetrised from `tbladjancency`.
  - `connectors`: lines to draw for adjacent countries that don't share a border. `wrap: true` means both ends run off the map edge.
  - `decor`: non-playable land (only used on the US map).
- `*.svg`: standalone styled renders, useful for previews, thumbnails and the README.

## Regenerating

`tools/maps/` has the pipeline (Python 3, numpy, scipy, scikit-image, opencv):

1. `mdbread.py revolution.mdb maps.json tblmap tblcountry tbladjancency tblcont tblbonus` reads the Access DB (Jet 4) without mdbtools.
2. `seg.py 0 1 2 3 4` segments each `mapview.jpg` into countries (watershed seeded from the DB points). `seed_overrides.json` holds the manual fixes: seeds that were off-country, extra seeds, Rhode Island and Maryland painted from raw pixels, and the seahorse removed.
3. `vectorize.py 0 1 2 3 4` smooths, traces and writes the JSON (fits true circles on Shapes).
4. `render.py <slug>...` writes the SVGs.

Paths are hard-coded to the working folders, so adjust them before rerunning.

## Manual fixes after generating

- **Shapes, Deep Purple ↔ Yellow Rubber Ducky** (FR-18): the generated line started exactly where Deep Purple, Blue Moon and Purple Star meet, so it was unclear which one it belonged to. Its start was moved to (736, 722), inside Deep Purple's edge and about 35 units from the other two, in both `shapes.json` and `shapes.svg`. Re-apply this if the maps are regenerated.

## Data issues found in the legacy DB

- **One-way adjacencies** (made two-way in the JSON, per RULES.md): Henon Harga Unisable→Pazdokeen and Aroly→Klinc; Shapes Purple Heart→Purple People Eater; US Arkansas→Texas and Oregon→California.
- **Touch in the art but aren't adjacent in the data:** Global Conquest North Africa/South Africa; Canadian Separation Northern B.C./Western Alberta, Northern Saskatchewan/Southern Manitoba, Northern Manitoba/Northwest Territories; US Colorado/Arizona (a corner touch); several Shapes pieces that meet at a corner.
- **Global Conquest:** the Arctic islands are coloured as Greenland and treated as part of it, which fits Greenland's adjacency to Northwest Territories and Central Canada.
- **Card types:** each map has three card pictures, but the DB doesn't say which country gets which type. Types are shuffled each game instead (see Cards below).

## Cards

Each map has 3 card types (name and picture) and default card values, from the 2001 site's config. They live in `src/maps.ts`; see RULES.md §3 and §15. Map ids 0–4 in that config match the `id` in each JSON file. Which country gets which card type isn't stored: it's shuffled at the start of each game (RULES.md §8.1).
