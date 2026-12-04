# OSM Relatify, browser edition

An editor for OpenStreetMap bus, trolleybus and tram route relations that runs entirely in the browser. This browser port is by Matthew Whilden, based on [OSM Relatify](https://github.com/Zaczero/osm-relatify) by Kamil Monicz. There is no server to operate: the site is a folder of static files.

The original application is a Python server. Here the same Python code runs in the visitor's browser through [Pyodide](https://pyodide.org/) (CPython compiled to WebAssembly). Overpass and the OpenStreetMap API are called directly from the browser.

Status: an early port. Loading, editing, route calculation and `.osc` export are tested against the original (see [Tests](#tests)). Login has been checked by hand against OpenStreetMap. Upload is implemented and covered by a test with a fake network, but has not yet been run against the real OpenStreetMap API.

## What is different from the original

- **Overpass endpoints are a user setting.** Settings takes a list of interpreter URLs, stored in the browser. They are tried in order, moving on when a server is unreachable, overloaded or rate limiting.
- **Overpass failures are explained** (rate limited, overloaded, unreachable) instead of surfacing as a 500 error.
- **Data age is shown.** Edits are built on Overpass data, so the editor shows how old that data is and warns when it is more than 30 minutes behind.
- **Unsaved changes are kept in the browser.** Every change is saved to `localStorage` straight away, one draft per relation, so it survives the login redirect, a reload, a crash or a power cut. Loading the relation again restores it on fresh data; the load screen lists the drafts, and the editor warns when the relation has changed on OpenStreetMap since. A draft is removed when it is uploaded or discarded.
- **Login is only needed to upload.** Loading, editing and downloading an `.osc` file work without an account. Login uses OAuth 2 with PKCE; there is no client secret.
- **OSM text is escaped** before it is put on the page, and a content security policy restricts scripts to this site. The login token lives in `localStorage`, so this matters more here than on the original.
- **Route calculation is single-threaded** with a 5 second limit, where the server used a process pool with a 3 second limit.

## Download size

The first visit downloads the Python runtime, about 6 MB compressed, which the browser then caches. The original's scientific dependencies (scikit-learn, SciPy, NumPy, networkx, rapidfuzz, rtree) would have added several times that, so they are replaced by small pure-Python equivalents in [py/purelib](py/purelib). No Python packages are downloaded at all.

Moving the core from Python to JavaScript would remove the runtime download. The tests are set up to make that possible: they compare outputs, not implementations.

## Run it locally

```
npm install     # only needed for the tests
npm run serve   # http://127.0.0.1:8000/
```

Any static file server works. `npm run serve` additionally puts private Overpass endpoints, if configured, in front of the defaults (see the comment in [tools/serve.mjs](tools/serve.mjs)).

## Deploy

Publish these to any static host: `index.html`, `config.js`, `LICENSE`, `static/`, `py/`.

Then edit [config.js](config.js):

1. **`osmClientId`**: register an application at <https://www.openstreetmap.org/oauth2/applications>.
   - Redirect URI: the exact URL the page is served from, for example `https://example.org/relatify/`. For local use add `http://127.0.0.1:8000/`.
   - Confidential application: no.
   - Permissions: `read_prefs` and `write_api`.
2. **`repositoryUrl`**: where the source of your deployment lives. The licence (AGPL-3.0) requires offering the source to users.
3. **`defaultOverpassUrls`**: the endpoints used until a visitor sets their own. Anything listed here is public.

A custom Overpass endpoint must send CORS headers, be served over https when the site is, and be kept up to date with OpenStreetMap.

## Layout

| Path | Contents |
|---|---|
| `index.html`, `config.js` | The page and its configuration |
| `static/js/` | Frontend. `api.js`, `worker.js`, `auth.js`, `settings.js` and `app.js` are new; the rest is the original frontend with server calls replaced |
| `py/` | The Python core, loaded into Pyodide. `py/manifest.json` lists the files the worker loads |
| `py/purelib/` | Pure-Python replacements for the scientific libraries |
| `tests/` | Tests |

Most files in `py/` are copies of the original (commit `646f9d5`) with small changes, and keep their names so they can be compared with upstream. `api.py` corresponds to the original `main.py`.

After adding or removing a file in `py/`, update `py/manifest.json`; `npm test` checks it.

## Tests

```
python -m unittest discover -s tests   # unit tests, no packages needed
npm test                               # the core inside Pyodide, under Node
node tests/browser_smoke.mjs           # the whole page in headless Chrome or Edge
```

`npm test` and the parity check below need recorded data first:

```
python tests/parity/run_port.py record tests/out/port.json
```

This queries real servers for the routes listed in [tests/parity/scenarios.py](tests/parity/scenarios.py) and stores the responses in `tests/fixtures/` (not committed).

### Parity with the original

The parity check runs the same recorded data through the original server code and through this port, and compares the results: the loaded relation, the calculated route, the generated osmChange, and merging in a newly downloaded area.

It needs a checkout of the original and a virtual environment with the original's dependencies:

```
python tests/parity/run_port.py replay tests/out/port.json
<venv python> tests/parity/run_original.py <path to osm-relatify> <abs path>/tests/out/port.json <abs path>/tests/out/original.json
python tests/parity/compare.py tests/out/port.json tests/out/original.json
```

With those libraries installed, `tests/test_purelib.py` also compares each pure-Python replacement with the library it replaces.

## Licence

AGPL-3.0, the same as the original; see [LICENSE](LICENSE). The browser port is by Matthew Whilden; the original application it is based on is by Kamil Monicz. `py/xmltodict.py` is [xmltodict](https://github.com/martinblech/xmltodict) 1.0.5, MIT licensed.
