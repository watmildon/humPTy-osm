# <img height="24" src="https://github.com/Zaczero/osm-relatify/blob/main/static/img/favicon/256.webp?raw=true" alt="🗺️"> OSM Relatify

[![Liberapay Patrons](https://shields.monicz.dev/liberapay/patrons/Zaczero?logo=liberapay)](https://liberapay.com/Zaczero/)
[![GitHub Sponsors](https://shields.monicz.dev/github/sponsors/Zaczero?logo=github&label=Sponsors&color=%23db61a2)](https://github.com/sponsors/Zaczero)
[![GitHub repo stars](https://shields.monicz.dev/github/stars/Zaczero/osm-relatify?style=social)](https://github.com/Zaczero/osm-relatify)

OpenStreetMap public transport made easy.

You can access the **official instance** of osm-relatify at [relatify.monicz.dev](https://relatify.monicz.dev).

<img width="60%" src="https://github.com/Zaczero/osm-relatify/blob/main/resources/application-preview.png?raw=true" alt="Application preview">

## About

OSM Relatify is a user-friendly web application specifically designed for editing public transport relations within OpenStreetMap (OSM).

The application relies on the OSM data to be (more-or-less) accurately tagged. Incorrect or poor tagging may necessitate manual corrections using an OSM editor, like iD or JOSM.

Please note that, for now, OSM Relatify only supports **bus** and **tram** relations.

## How it runs

OSM Relatify runs entirely in the browser; the site is a folder of static files and there is no server to operate. The Python core in [py](py) runs through [Pyodide](https://pyodide.org/) (CPython compiled to WebAssembly), and Overpass and the OpenStreetMap API are called directly from the browser. The first visit downloads the Python runtime, about 6 MB compressed, which the browser then caches.

Each user can set their own list of Overpass API endpoints under **Settings**. They are tried in order, moving on when a server is unreachable, overloaded or rate limiting. A custom endpoint must send CORS headers and be served over https.

Login uses OAuth 2 with PKCE and is only needed to upload; loading, editing and downloading an `.osc` file work without an account.

## Hosting

Publish `index.html`, `config.js`, `LICENSE`, `static/` and `py/` to any static host, then edit [config.js](config.js):

- `osmClientId`: register an application at <https://www.openstreetmap.org/oauth2/applications> with the exact URL the page is served from as the redirect URI, "Confidential application" unchecked, and the `read_prefs` and `write_api` permissions.
- `defaultOverpassUrls`: the endpoints used until a visitor sets their own.

To run it locally, use any static file server, or `node tools/serve.mjs` (<http://127.0.0.1:8000/>; add that address as a redirect URI to log in).

After adding or removing a file in `py/`, update `py/manifest.json`.

## User documentation

<https://wiki.openstreetmap.org/wiki/Relatify>

## Features

### Supported

- ✅ Bus routes
- ✅ Tram routes
- ✅ One-way roads
- ✅ Roundabouts
- ✅ Right-hand traffic
- ✅ `ref` & `local_ref`
- ✅ `roundtrip`
- ✅ `public_transport:version=2`
- ✅ `public_transport=platform`
- ✅ `public_transport=stop_position`
- ✅ `public_transport=stop_area`

### Planned

- ⏳ Custom changeset comment
- ⏳ Tag editing
- ⏳ Creating new relations
- ⏳ Creating new bus stops
- ⏳ Left-hand traffic
- ⏳ Relation `type=restriction`
- ⏳ `direction=*`
- ⏳ `oneway=-1`
- ⏳ Trolleybuses, trains, etc.

### Unsupported

- ❌ Exceptionally poor tagging
- ❌ `public_transport:version=1`
