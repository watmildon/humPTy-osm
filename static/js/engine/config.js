// Engine constants.
export const VERSION = "0.2.0"
export const CREATED_BY = `osm-relatify-js ${VERSION}`

export const DEFAULT_OVERPASS_API_INTERPRETER = "https://overpass-api.de/api/interpreter"
export const DEFAULT_POSTPASS_API_INTERPRETER = "https://postpass.geofabrik.de/api/interpreter"
export const OSM_API_URL = "https://api.openstreetmap.org/api"

export const TAG_MAX_LENGTH = 255

// Multi-fetch calls to the OSM API (used by the Postpass download mode). The ids
// go in the URL, which the API limits to about 8000 characters.
export const OSM_MULTI_FETCH_SIZE = 500
export const OSM_MULTI_FETCH_CONCURRENCY = 4

// Route calculation runs on a single thread.
export const CALC_ROUTE_TIMEOUT = 5 // seconds

// Stands in for the changeset id until the changeset has been opened. The
// random part keeps it from matching anything in the data.
const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("")
export const CHANGESET_ID_PLACEHOLDER = `__CHANGESET_ID_PLACEHOLDER__${randomToken()}__`

export const DOWNLOAD_RELATION_WAY_BB_EXPAND = 250 // meters
export const DOWNLOAD_RELATION_GRID_SIZE = 0.01 // degrees
export const DOWNLOAD_RELATION_GRID_CELL_EXPAND = 0.001 // degrees, internal only, not sent to the user

export const BUS_COLLECTION_SEARCH_AREA = 50 // meters
