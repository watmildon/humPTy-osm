# Developing HumPTy-osm

HumPTy-osm is a static site with no build step and no dependencies: plain HTML, CSS and ES
modules. The engine of the original OSM Relatify, a Python server, is rewritten in JavaScript
and runs in the visitor's browser, in a worker. Overpass, Postpass and the OpenStreetMap API are
called directly from the browser, so there is no server to operate.

Routes to try it on by hand are listed in [TEST-ROUTES.md](TEST-ROUTES.md).

## Run locally

```sh
npm run serve   # http://127.0.0.1:8000/
```

There is nothing to install: the site and the tests have no dependencies, only Node 24 or later.

Any static file server works. `npm run serve` additionally puts private Overpass endpoints, if
configured, in front of the defaults (see the comment in [tools/serve.mjs](tools/serve.mjs)).

## Tests

```sh
npm test                                  # everything below, under Node
npm run check                             # syntax, imports and layering of every script
node tests/browser_smoke.mjs              # the whole page in headless Chrome or Edge, downloading with Postpass
node tests/browser_smoke.mjs --overpass   # the same, downloading with Overpass
```

`npm test` runs the files named `tests/test_*.mjs`:

| File | What it checks |
|---|---|
| `test_spatial.mjs`, `test_text.mjs` | The building blocks: spatial search, assignment, name matching, grid arithmetic, XML |
| `test_engine_api.mjs` | The engine's methods with a fake network: Overpass failover, error messages, the upload sequence |
| `test_postpass.mjs` | The Postpass download mode with a fake network |
| `test_routes_in_view.mjs` | Finding the routes in a box, from Overpass and from Postpass: which are listed, under which master, the queries, too-large and bad boxes, Postpass's limit |
| `test_route_list.mjs` | The found routes as the page lists them: sorting by number, grouping under masters, filtering, the line that says what was found (page code) |
| `test_route.mjs` | Loading, routing, members, warnings and the osmChange, on a tiny made-up map |
| `test_ordering.mjs` | Merging download cells into boxes, and the order of things that are otherwise equal |
| `test_history.mjs` | Undo and redo, also when ways are cut differently in between, and the draft that keeps them (page code) |
| `test_way_pieces.mjs` | Carrying the selection over when ways are cut differently (page code) |
| `test_session.mjs` | The editing session: loading, more map, changes, undo, drafts, and the events the page listens to (page code) |
| `test_queues.mjs` | Calculating the route and downloading map with answers arriving late or out of order: a route is only kept for what is on the screen, and a refresh and a download cannot overwrite each other (page code) |
| `test_calc_input.mjs` | Building the route calculation request from the loaded ways and stops |
| `test_stop_members.mjs` | Which stops are on the route, and putting that back after a download (page code) |
| `test_visibility.mjs` | Which ways and stops are shown on the map (page code) |
| `test_page_text.mjs` | Text and HTML made from OpenStreetMap data, including hostile names (page code) |
| `test_start_params.mjs` | What the page's address asks for at start-up: a relation, loading it, going on to the summary (page code) |
| `test_map_hash.mjs` | The map view in the address hash, and rejecting coordinates outside the world (page code) |
| `test_storage_keys.mjs` | Moving what the browser stored under the old name's keys to the new ones (page code) |
| `test_parity.mjs` | Real routes with recorded traffic, compared with stored results. Skipped without the recordings |

`npm run check` covers what the tests cannot reach. The tests only load the modules that run
under Node, so the check parses every script, makes sure every import names a file and an export
that exist, and holds the layers apart: `engine/` imports nothing outside itself, `core/` only
itself and the engine, both must load without a page, and no modules may import each other in a
circle.

Both run on GitHub for every push and pull request, on Node 24.

The browser smoke test talks to real servers, so it is run by hand: the OpenStreetMap API, and
for the map data the Postpass server in `config.js`, which has been the steadier choice. With
`--overpass` it uses Overpass instead: the servers the development server is given (see
[Run locally](#run-locally)), and otherwise the public one in `config.js`.

### Recorded routes

The parity test needs recordings, which are not in the repository (they are OpenStreetMap data,
and large):

```sh
node tests/parity/run.mjs record                           # query live servers, store tests/fixtures/
node tests/parity/run.mjs replay tests/out/reference.json  # the results to compare with from now on
```

`record` queries real servers for the routes listed in
[tests/parity/scenarios.mjs](tests/parity/scenarios.mjs). Each route is loaded, calculated,
exported, shortened so that a way has to be split, exported again, and extended with a newly
downloaded area. `replay` runs the same steps on the recordings. Store its results as the
reference when the engine is in a state you trust; `npm test` then reports any step whose result
changes.

### Where the stored results come from

The stored results are this engine's own output at a moment it was trusted, so the test catches
change, not error. They began as a match with the original: at the time of the rewrite the
engine, then still using the original's merging and set order, matched the original server's
Python code on every step of all six routes, up to the last digit of floating point numbers.
With the [deliberate differences](#deliberate-differences-in-the-engine), one result changed: at
a transit centre where two bays fit a stop position equally well, the stop position is paired
with the other bay. Since then the results have been stored again whenever the engine's output
changed on purpose (for example when warnings got their codes).

## Deploying

Publish these to any static host: `index.html`, `config.js`, `LICENSE`, `static/`. The host must
serve `.mjs` files as JavaScript (MapLibre GL JS is in `static/maplibre/` as modules); the common
ones do.

Then edit [config.js](config.js):

1. **`osmClientId`**: register an application at
   <https://www.openstreetmap.org/oauth2/applications>.
   - Redirect URI: the exact URL the page is served from, for example
     `https://example.org/humpty/`. For local use add `http://127.0.0.1:8000/`.
   - Confidential application: no.
   - Permissions: `read_prefs` and `write_api`.
2. **`repositoryUrl`**: where the source of your deployment lives. The licence (AGPL-3.0)
   requires offering the source to users.
3. **`defaultOverpassUrls`**: the endpoints used until a visitor sets their own. Anything listed
   here is public.
4. **`defaultPostpassUrl`**: the Postpass interpreter used until a visitor sets their own.

A custom Overpass or Postpass endpoint must send CORS headers, be served over https when the site
is, and be kept up to date with OpenStreetMap.

Login uses OAuth 2 with PKCE, so there is no client secret. The login token lives in
`localStorage`, which is why OSM text is escaped before it goes on the page and a content
security policy restricts scripts to the site itself.

## The engine

Everything that is not user interface is in [static/js/engine](static/js/engine): about 3,000
lines of JavaScript modules, under 40 kB compressed. The original's scientific dependencies
(scikit-learn, SciPy, NumPy, networkx, rapidfuzz, rtree) are replaced by small implementations
of the few operations that were used: nearest-neighbour search, assignment, connected components
and fuzzy name matching.

The route search runs in a worker of its own ([routeWorker.js](static/js/routeWorker.js)), with
no time limit. The page's **Cancel** button stops it by ending that worker.

The engine uses nothing that only a browser has. Besides `fetch()` it relies on a few things that
browsers and current server runtimes share (`URL`, `AbortSignal.timeout`,
`crypto.getRandomValues`, `structuredClone`, `performance.now`), so it also runs under Node 24 or
later (and Deno or Bun), for scripts, checks or a service of your own:

```js
import { buildCalcInput } from "./static/js/engine/calcInput.js"
import { createEngine } from "./static/js/engine/engine.js"

const engine = createEngine()
await engine.call("configure", { overpassUrls: ["https://overpass-api.de/api/interpreter"] })

const relation = await engine.call("query", { relationId: 4748655 })
// to edit the route, change `member` on ways and stops here
const route = await engine.call(
    "calc_route",
    buildCalcInput({
        relationId: 4748655,
        ways: relation.ways,
        busStops: relation.busStops,
        startWay: relation.startWay.id,
        stopWay: relation.stopWay.id,
        tags: relation.tags,
    }),
)
console.log(route.warnings)
const osmChange = await engine.call("download_osm_change", { relationId: 4748655, route })
```

The methods are `configure`, `routes_in_view`, `query`, `calc_route`, `download_osm_change` and
`upload_osm`;
[engine.js](static/js/engine/engine.js) describes each. They take and return plain JSON data.
Every warning on a calculated route has a `code` that says which warning it is, and so have the
errors a caller may want to tell apart; [codes.js](static/js/engine/codes.js) lists them. The
texts are English and for people: tell cases apart by the code. `createEngine({ transport })`
replaces the network, which is how the tests run it on recorded and made-up data. The parts can
be used on their own too: [route.js](static/js/engine/route.js) is the path search,
[stops.js](static/js/engine/stops.js) pairs stops with platforms,
[relationBuilder.js](static/js/engine/relationBuilder.js) builds the member list and the
osmChange.

### Finding routes in view

The load view's **Find routes in this view** lists the routes in the part of the map that is
shown, so a route can be opened without knowing its relation id. The page side is
[routeFinder.js](static/js/routeFinder.js); grouping, sorting and filtering the list is in
[core/routeList.js](static/js/core/routeList.js), with no DOM. The engine method is
`routes_in_view`, with what is shared between the data sources in
[routesInBox.js](static/js/engine/routesInBox.js).

- The box is at most `ROUTES_IN_BOX_MAX_SIDE` (0.2°) on either side, about a full screen at zoom
  14. The button asks the user to zoom in beyond that, and the engine refuses a larger box with
  the code `area_too_large`.
- Only PTv2 route relations are looked at, and of those only the ones the editor can open (the
  same `getRouteType` check as loading): bus, trolleybus and tram. `disused:route` and
  `was:route` relations pass that check, so they are listed too.
- Routes are grouped under their route master, in the master's order. A route in two masters is
  a mapping mistake; it is listed under the master with the lower id.
- Lines sort by number the way people expect (2, 10, 10A, C), with unnumbered routes last.
  Typing filters by number, name, ends, network, operator or relation id.
- **Overpass** answers with one query: the PTv2 routes with a member in the box, then
  `rel(br.r)[type=route_master]` for their masters.
- **Postpass** has no geometry for relations, so routes are found through their member ways (roads
  and tram tracks) in the box, at most 1,000 of them. When that limit is hit, the list says there
  are more and asks the user to zoom in. Masters are a second query, which has no index to use
  and takes a few seconds however few routes there are. The tags are as old as the Postpass
  index, which is fine for a list: the relation is read from OpenStreetMap again when it is
  opened.

### Postpass

Overpass is the default. Settings has a "Download from" choice, and a field for a Postpass
endpoint other than the default. With Postpass selected, loading a relation works like this
([postpass.js](static/js/engine/postpass.js)):

1. The relation and its member ways come from the OpenStreetMap API, which gives the area to
   download.
2. Three SQL queries ask Postpass for ids only: the ways a bus or tram can use, the objects that
   may be stops or platforms, and the stop areas they belong to.
3. Those ways, nodes and relations are downloaded from the OpenStreetMap API in batches of 500,
   four requests at a time. Deleted objects are dropped, and the same rules as for Overpass are
   applied to the current tags.

When a way is split, the other relations it belongs to are read from the OpenStreetMap API
directly, not from Postpass.

Things to know:

- A long route in a city makes around a hundred requests to the OpenStreetMap API and downloads
  about as much data as the Overpass query would.
- Roads and stops created after the Postpass timestamp are missing until Postpass catches up,
  usually a few minutes. The editor shows that timestamp.
- A stop area is found through members tagged as public transport or railway objects. One with no
  such member inside the downloaded area is not found.
- The public server at postpass.geofabrik.de is run by Geofabrik on a best-effort basis. Read its
  terms before pointing a busy site at it.

## Differences from OSM Relatify

Matching the original's output is no longer a goal. Compared with the original application:

- Overpass endpoints are a visitor setting: a list of interpreter URLs, tried in order, moving on
  when a server is unreachable, overloaded or rate limiting. Failures are explained instead of
  surfacing as a 500 error.
- Postpass can replace Overpass (see [Postpass](#postpass)).
- Routes can be found on the map instead of by relation id (see
  [Finding routes in view](#finding-routes-in-view)).
- The editor shows how old its data is and warns past 30 minutes.
- Unsaved changes are saved to `localStorage` on every change. There is one draft: loading
  another relation replaces it (the page asks first), and uploading or discarding removes it.
  The editor warns when the relation has changed on OpenStreetMap since the draft was made.
- Undo and redo, 100 changes deep, kept in the draft. When a change that is undone or redone is
  out of view, the map moves to it.
- Login is only needed to upload.
- The route search runs in its own worker with no time limit and can be cancelled, where the
  server used a process pool with a 3 second limit.

### Deliberate differences in the engine

The engine follows the structure of the original's Python code (commit `646f9d5`): `overpass.js`,
`route.js`, `relationBuilder.js`, `warnings.js` and `stops.js` correspond to `overpass.py`,
`cython_lib/route.py`, `relation_builder.py`, `route_warnings.py` and
`bus_collection_builder.py`, and `engine.js` to `main.py`. It differs on purpose in three places:

- Download cells are merged into boxes along rows first or columns first, whichever gives fewer
  boxes. The original always merges rows first.
- Where the original's result depends on the order in which Python happens to go through a set
  (which stop goes with which platform when several fit equally well, and the order of split ways
  in the change), the engine uses ascending order. [legacyOrder.js](static/js/engine/legacyOrder.js)
  reproduces Python's order; it is not used at present.
- A stop position and a platform that are not paired and are at the same place on the route
  become members in that order. In the original their order is that of the set above.

## Layout

| Path | Contents |
|---|---|
| `index.html`, `config.js` | The page and its configuration |
| `static/js/` | The page's scripts: what is on screen. Each part of the editor reads the one editing session and listens for its events, and `app.js` loads them all: what is on the map (`waysLayer.js`, `busStopsLayer.js`, `waysEndpoint.js`, `antPathLayer.js`), the panel over the map with its three views (`loadView.js`, with `routeFinder.js` for finding routes in view, `editView.js`, `submitView.js`), undo (`edits.js`), saving drafts (`draftSaver.js`) and the two queues (`waysRoute.js`, `downloadTriggers.js`). Only `map.js` and `mapView.js` touch the map library: the first sets up the map, the second draws on it and handles clicks. `routeWorker.js` and `routeSearcher.js` run the route search in its own worker |
| `static/js/core/` | Page logic that needs no page, so it also runs (and is tested) under Node. `session.js` is the editing session: the relation that is open, the map data loaded for it, the user's changes and the calculated route. With it: the two queues (calculating the route after every change, downloading map), undo history, drafts, carrying a selection over when ways are cut differently, which ways and stops to show, the list of routes found in view (`routeList.js`), text for the page |
| `static/js/engine/` | The engine. `engine.js` is the entry point |
| `tests/` | Tests |
| `tools/serve.mjs` | A static file server for development |
| `tools/check.mjs` | Checks of the source that the tests cannot make (see [Tests](#tests)) |
| `.github/workflows/ci.yml` | Runs the tests and the checks on GitHub for every push |

## Third-party code

| Project | Used for | Licence |
|---|---|---|
| [OSM Relatify](https://github.com/Zaczero/osm-relatify) | The application this one is derived from | [AGPL-3.0](https://github.com/Zaczero/osm-relatify/blob/main/LICENSE) |
| [Bootstrap](https://getbootstrap.com/) | Page layout and controls | [MIT](https://github.com/twbs/bootstrap/blob/main/LICENSE) |
| [Bootstrap Icons](https://icons.getbootstrap.com/) | The gear and the GitHub mark in the header | [MIT](https://github.com/twbs/icons/blob/main/LICENSE) |
| [MapLibre GL JS](https://maplibre.org/) | The map | [BSD 3-Clause](https://github.com/maplibre/maplibre-gl-js/blob/main/LICENSE.txt) |
| [Pinhead](https://pinhead.ink/) | Map pins, icons and the egg in the logo | [CC0 1.0](https://github.com/waysidemapping/pinhead/blob/main/LICENSE) |
| [Rapid](https://github.com/meta/Rapid) | The one-colour OpenStreetMap logo | [ISC](https://github.com/meta/Rapid/blob/main/LICENSE.md) |
| [RBush](https://github.com/mourner/rbush) | Finding the ways near a stop | [MIT](https://github.com/mourner/rbush/blob/master/LICENSE) |
