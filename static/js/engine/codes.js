// Stable names for what the engine reports, so that whoever uses it can tell
// one case from another without reading the English text, which may be
// reworded or translated. Imports nothing: the page uses these names as well.

// How much a warning matters. Only a route whose warnings are all LOW can be
// finished.
export const SEVERITY_LOW = 0
export const SEVERITY_HIGH = 1
export const SEVERITY_UNCHANGED = 10 // there is nothing to upload

// The `code` of a warning on a calculated route (see warnings.js). `extra`
// holds ids where noted.
export const WARNING_WAYS_NOT_USED = "ways_not_used" // extra: the ids of the ways
// Unused ways go on from the route's end, or lead up to its start, which is
// then likely in the wrong place. extra: the way where the route may really
// end (or start), then the other ways of that group.
export const WARNING_WAYS_AFTER_END = "ways_after_end"
export const WARNING_WAYS_BEFORE_START = "ways_before_start"
// The route goes round a loop and drives a way again the same way, only to
// take in ways it uses nowhere else: a one-way street against the route, say.
// Low for a short loop, high for a long one. extra: those ways.
export const WARNING_WAYS_ONLY_IN_LOOP = "ways_only_in_loop"
export const WARNING_END_NOT_REACHED = "end_not_reached"
export const WARNING_STOPS_FAR_AWAY = "stops_far_away" // extra: the ids of the stops
export const WARNING_STOPS_NOT_REACHED = "stops_not_reached" // extra: the ids of the stops
export const WARNING_TOO_FEW_STOPS = "too_few_stops"
export const WARNING_NOT_ROUNDTRIP = "not_roundtrip"
export const WARNING_UNCHANGED = "unchanged"

// The `code` of an error, where there is something particular to do about it.
// Other errors have none.
export const ERROR_OVERPASS_RATE_LIMITED = "overpass_rate_limited"
export const ERROR_OVERPASS_UNAVAILABLE = "overpass_unavailable"
export const ERROR_OVERPASS_UNREACHABLE = "overpass_unreachable"
export const ERROR_POSTPASS_REJECTED = "postpass_rejected"
export const ERROR_POSTPASS_UNAVAILABLE = "postpass_unavailable"
export const ERROR_POSTPASS_UNREACHABLE = "postpass_unreachable"
// The route calculation was stopped before it had finished.
export const ERROR_ROUTE_CANCELLED = "route_cancelled"
// A way changed on OpenStreetMap after it was downloaded: download the map again.
export const ERROR_WAY_CONFLICT = "way_conflict"
// The relation changed on OpenStreetMap after it was loaded: likewise.
export const ERROR_RELATION_CONFLICT = "relation_conflict"
// The box to search for routes is larger than is searched: ask for a smaller one.
export const ERROR_AREA_TOO_LARGE = "area_too_large"
