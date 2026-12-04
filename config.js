// Site configuration. Edit this file for your deployment.
export const config = {
    // OAuth 2 client ID of an application registered at
    // https://www.openstreetmap.org/oauth2/applications
    //   - Redirect URI: the exact URL this page is served from
    //   - Confidential application: no (this is a browser app, it uses PKCE)
    //   - Permissions: read_prefs, write_api
    // A client ID is not a secret. Leave empty to disable login and uploading;
    // loading, editing and downloading .osc files still work.
    osmClientId: "bDL9SsDUsL-TUsQxvBqbn0hfOdEFF1Ku-3OEeiky2Xg",

    // Used until the visitor sets their own in Settings. Tried in order.
    defaultOverpassUrls: ["https://overpass-api.de/api/interpreter"],

    // Postpass interpreter, used when the visitor picks Postpass under
    // "Download from" in Settings, until they set their own there.
    defaultPostpassUrl: "https://postpass.geofabrik.de/api/interpreter",

    // Where the Python runtime is loaded from. To self-host it, copy the files
    // from the "pyodide" npm package next to this page and point this at them.
    pyodideBaseUrl: "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/",

    // Link to the source code of this deployment (the licence, AGPL-3.0, asks
    // for one) and where to send bug reports. Leave empty to hide the links.
    repositoryUrl: "https://github.com/watmildon/osm-relatify-js",
}
