// Text and HTML for the page, worked out from data. No DOM.
import {
    ERROR_AREA_TOO_LARGE,
    ERROR_OVERPASS_RATE_LIMITED,
    ERROR_OVERPASS_UNAVAILABLE,
    ERROR_POSTPASS_REJECTED,
    ERROR_POSTPASS_UNAVAILABLE,
    ERROR_POSTPASS_UNREACHABLE,
    ERROR_RELATION_CONFLICT,
    ERROR_WAY_CONFLICT,
} from "../engine/codes.js"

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

// What the user can do in this page about an error of the engine, by the
// error's code (see engine/codes.js). The engine says what went wrong; the
// names of the page's buttons and settings belong here.
const OVERPASS_ADVICE = "You can also set a different Overpass endpoint in Settings."
const POSTPASS_ADVICE = 'You can also set "Download from" to Overpass in Settings.'
const ERROR_ADVICE = {
    [ERROR_OVERPASS_RATE_LIMITED]: OVERPASS_ADVICE,
    [ERROR_OVERPASS_UNAVAILABLE]: OVERPASS_ADVICE,
    [ERROR_POSTPASS_REJECTED]: POSTPASS_ADVICE,
    [ERROR_POSTPASS_UNAVAILABLE]: POSTPASS_ADVICE,
    [ERROR_POSTPASS_UNREACHABLE]: POSTPASS_ADVICE,
    [ERROR_AREA_TOO_LARGE]: "Zoom in and search again.",
    [ERROR_WAY_CONFLICT]: 'Go back and click "Refresh map data", then check the route there.',
    [ERROR_RELATION_CONFLICT]:
        'Uploading would replace what was changed there. Look at the relation on OpenStreetMap first. To go on with your route, go back and click "Refresh map data", then check the route there.',
}

// An error of the engine ({ status, detail, code }) as text for the user.
export const describeEngineError = ({ status, detail, code }) => {
    const advice = ERROR_ADVICE[code]
    return `${detail}${advice ? ` ${advice}` : ""}${status ? ` (${status})` : ""}`
}

// The same as HTML. An error about one object of OpenStreetMap (element:
// { type, id }) gets a link to that object's history there, to see who
// changed it and what.
const ELEMENT_TYPES = ["node", "way", "relation"]
export const describeEngineErrorHtml = (error) => {
    const text = escapeHtml(describeEngineError(error))
    const { type, id } = error.element ?? {}
    if (!ELEMENT_TYPES.includes(type) || !Number.isSafeInteger(id) || id <= 0) return text

    const url = `https://www.openstreetmap.org/${type}/${id}/history`
    return `${text}<br><br><a href="${url}" target="_blank" rel="noopener">See the history of ${type} ${id} on OpenStreetMap</a>`
}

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
