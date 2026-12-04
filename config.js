// Site configuration. Edit this file for your deployment.
export const config = {
    // OAuth 2 client ID of an application registered at
    // https://www.openstreetmap.org/oauth2/applications
    //   - Redirect URI: the exact URL this page is served from
    //   - Confidential application: no (this is a browser app, it uses PKCE)
    //   - Permissions: read_prefs, write_api
    // A client ID is not a secret. Leave empty to disable login and uploading;
    // loading, editing and downloading .osc files still work.
    osmClientId: "",

    // Used until the visitor sets their own in Settings. Tried in order.
    defaultOverpassUrls: ["https://overpass-api.de/api/interpreter"],

    // Where the Python runtime is loaded from. To self-host it, copy the files
    // from the "pyodide" npm package next to this page and point this at them.
    pyodideBaseUrl: "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/",
}
