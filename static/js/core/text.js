// Text and HTML for the page, worked out from data. No DOM.

// OSM data (names, tags) is written by anyone. Escape it before putting it into HTML.
export const escapeHtml = (text) =>
    String(text)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;")

// The name of a stop collection: the longer of the platform's and the stop
// position's. Returns HTML.
export const getBusCollectionName = (collection) => {
    const displayName = (stop) => (stop ? stop.name : "")
    const platformName = displayName(collection.platform)
    const stopName = displayName(collection.stop)
    const longestDisplayName = platformName.length >= stopName.length ? platformName : stopName
    return longestDisplayName ? escapeHtml(longestDisplayName) : "<i>Unnamed</i>"
}

// Sets a stop number at the start or the end of a name in boxed digits.
// Takes and returns HTML.
export const styleStopName = (name) =>
    name.replace(/^(?:\d+)|(?:\d+)$/, (match) =>
        match
            .split("")
            .map((d) => `<span class="digit digit-${d}">${d}</span>`)
            .join(""),
    )

// When a draft was saved, in the reader's own date format.
export const formatSavedAt = (savedAt) => new Date(savedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })

// Data older than this many minutes gets a warning.
export const STALE_DATA_MINUTES = 30

// How old the downloaded data is, for the banner in the editor: { text, stale },
// or null when the age is not known. data: a result of the engine's query;
// now: milliseconds, as Date.now().
//
// Edits are built on the downloaded data, so the text warns when the server is
// behind. With Postpass the objects themselves are current; only the list of
// which objects to download can be behind.
export const describeDataAge = (data, now) => {
    const timestamp = data.overpassTimestamp ? Date.parse(data.overpassTimestamp) : Number.NaN
    if (Number.isNaN(timestamp)) return null

    const minutes = Math.max(0, Math.round((now - timestamp) / 60000))
    const stale = minutes > STALE_DATA_MINUTES
    const age = minutes < 120 ? `${minutes} min` : `${Math.round(minutes / 60)} hours`

    let text
    if (data.dataSource === "Postpass")
        text = stale
            ? `The Postpass index is ${age} old. Roads and stops added since then are missing. Everything shown is current OpenStreetMap data.`
            : `Postpass index: ${age} old, objects downloaded live from OpenStreetMap`
    else
        text = stale
            ? `The Overpass data is ${age} old. Recent map changes are missing, and uploading may undo or conflict with them.`
            : `Overpass data: ${age} old`

    return { text, stale }
}
