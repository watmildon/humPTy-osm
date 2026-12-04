// Checks on a calculated route. A warning is { severity, message, extra }.
import { latLngKey } from "./geo.js"
import { isRoundtrip } from "./relationBuilder.js"
import { bestOf } from "./stops.js"
import { sortStopsOnPath } from "./stopsOnPath.js"

export const SEVERITY_LOW = 0
export const SEVERITY_HIGH = 1 // blocks finishing
export const SEVERITY_UNCHANGED = 10

const FAR_AWAY_THRESHOLD = 120 // meters

const warning = (severity, message, extra = []) => ({ severity, message, extra })

// ways: Map of id -> way (the members); collections: the member stops;
// relationMembers: the relation's current members.
export const checkForIssues = (route, ways, endWayId, collections, relationMembers) => {
    const warnings = []
    const routeWayIds = new Set(route.ways.map((routeWay) => routeWay.way.id))

    const unusedWayIds = [...ways.keys()].filter((id) => !routeWayIds.has(id))
    if (unusedWayIds.length > 0) warnings.push(warning(SEVERITY_HIGH, "Some ways are not used", unusedWayIds))

    if (!routeWayIds.has(endWayId)) warnings.push(warning(SEVERITY_HIGH, "The stop point is not reached"))

    const farAway = sortStopsOnPath(
        collections,
        route.ways.map((routeWay) => routeWay.way),
    ).filter((entry) => entry.distanceFromNeighbor > FAR_AWAY_THRESHOLD)
    if (farAway.length > 0)
        warnings.push(
            warning(
                SEVERITY_LOW,
                "Some stops are far away",
                farAway.map((entry) => bestOf(entry.collection).id),
            ),
        )

    if (route.busStops.length !== collections.length) {
        const reached = new Set(route.busStops.map((c) => bestOf(c).id))
        const notReached = [...new Set(collections.map((c) => bestOf(c).id))].filter((id) => !reached.has(id))
        warnings.push(warning(SEVERITY_HIGH, "Some stops are not reached", notReached))
    }

    if (route.busStops.length < 2) warnings.push(warning(SEVERITY_HIGH, "The route has less than 2 stops"))

    if (isRoundtrip(route) && route.latLngs.length > 0 && latLngKey(route.latLngs[0]) !== latLngKey(route.latLngs.at(-1)))
        warnings.push(warning(SEVERITY_LOW, "The route is not a valid roundtrip"))

    const sameMember = (a, b) => a.id === b.id && a.type === b.type && a.role === b.role
    if (route.members.length === relationMembers.length && route.members.every((member, i) => sameMember(member, relationMembers[i])))
        warnings.push(warning(SEVERITY_UNCHANGED, "The route is unchanged"))

    // the most severe first
    return warnings.sort((a, b) => b.severity - a.severity)
}
