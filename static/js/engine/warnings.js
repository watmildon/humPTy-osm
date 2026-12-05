// Checks on a calculated route. A warning is { severity, code, message, extra }:
// the code says which warning it is (see codes.js), the message says it in English.
import {
    SEVERITY_HIGH,
    SEVERITY_LOW,
    SEVERITY_UNCHANGED,
    WARNING_END_NOT_REACHED,
    WARNING_NOT_ROUNDTRIP,
    WARNING_STOPS_FAR_AWAY,
    WARNING_STOPS_NOT_REACHED,
    WARNING_TOO_FEW_STOPS,
    WARNING_UNCHANGED,
    WARNING_WAYS_NOT_USED,
} from "./codes.js"
import { latLngKey } from "./geo.js"
import { isRoundtrip } from "./relationBuilder.js"
import { bestOf } from "./stops.js"
import { sortStopsOnPath } from "./stopsOnPath.js"

export { SEVERITY_HIGH, SEVERITY_LOW, SEVERITY_UNCHANGED }

const FAR_AWAY_THRESHOLD = 120 // meters

const warning = (severity, code, message, extra = []) => ({ severity, code, message, extra })

// ways: Map of id -> way (the members); collections: the member stops;
// relationMembers: the relation's current members.
export const checkForIssues = (route, ways, endWayId, collections, relationMembers) => {
    const warnings = []
    const routeWayIds = new Set(route.ways.map((routeWay) => routeWay.way.id))

    const unusedWayIds = [...ways.keys()].filter((id) => !routeWayIds.has(id))
    if (unusedWayIds.length > 0) warnings.push(warning(SEVERITY_HIGH, WARNING_WAYS_NOT_USED, "Some ways are not used", unusedWayIds))

    if (!routeWayIds.has(endWayId)) warnings.push(warning(SEVERITY_HIGH, WARNING_END_NOT_REACHED, "The stop point is not reached"))

    const farAway = sortStopsOnPath(
        collections,
        route.ways.map((routeWay) => routeWay.way),
    ).filter((entry) => entry.distanceFromNeighbor > FAR_AWAY_THRESHOLD)
    if (farAway.length > 0)
        warnings.push(
            warning(
                SEVERITY_LOW,
                WARNING_STOPS_FAR_AWAY,
                "Some stops are far away",
                farAway.map((entry) => bestOf(entry.collection).id),
            ),
        )

    // The stops that were given and are not in the route. Counted, not just
    // looked up: a platform can be in two collections (with the stop position
    // on each of two tracks), and one of them being reached does not make the
    // other reached. The route's collections are not always the very objects
    // given (a stop position that is not on the path is left out of its
    // pair), so they are compared by the element a collection is known by.
    const countById = (list) => {
        const counts = new Map()
        for (const c of list) counts.set(bestOf(c).id, (counts.get(bestOf(c).id) ?? 0) + 1)
        return counts
    }
    const reached = countById(route.busStops)
    const notReached = [...countById(collections)].filter(([id, count]) => (reached.get(id) ?? 0) < count).map(([id]) => id)
    if (notReached.length > 0) warnings.push(warning(SEVERITY_HIGH, WARNING_STOPS_NOT_REACHED, "Some stops are not reached", notReached))

    if (route.busStops.length < 2) warnings.push(warning(SEVERITY_HIGH, WARNING_TOO_FEW_STOPS, "The route has less than 2 stops"))

    if (isRoundtrip(route) && route.latLngs.length > 0 && latLngKey(route.latLngs[0]) !== latLngKey(route.latLngs.at(-1)))
        warnings.push(warning(SEVERITY_LOW, WARNING_NOT_ROUNDTRIP, "The route is not a valid roundtrip"))

    const sameMember = (a, b) => a.id === b.id && a.type === b.type && a.role === b.role
    if (route.members.length === relationMembers.length && route.members.every((member, i) => sameMember(member, relationMembers[i])))
        warnings.push(warning(SEVERITY_UNCHANGED, WARNING_UNCHANGED, "The route is unchanged"))

    // the most severe first
    return warnings.sort((a, b) => b.severity - a.severity)
}
