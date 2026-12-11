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
    WARNING_WAYS_AFTER_END,
    WARNING_WAYS_BEFORE_START,
    WARNING_WAYS_NOT_USED,
    WARNING_WAYS_ONLY_IN_LOOP,
} from "./codes.js"
import { latLngKey } from "./geo.js"
import { isRoundtrip } from "./relationBuilder.js"
import { bestOf } from "./stops.js"
import { sortStopsOnPath } from "./stopsOnPath.js"

export { SEVERITY_HIGH, SEVERITY_LOW, SEVERITY_UNCHANGED }

const FAR_AWAY_THRESHOLD = 120 // meters

// How far along the route from its end (or start) unused ways may meet it, to
// be taken as going on past the end (or leading up to the start).
const NEAR_ROUTE_END = 500 // meters

// A loop that takes in ways the route uses nowhere else is a low warning up
// to this long, and a high one beyond.
const SMALL_LOOP = 300 // meters

const warning = (severity, code, message, extra = []) => ({ severity, code, message, extra })

// The route searched for takes in as many member ways as it can. Where a
// member can only be driven against the route, as the other carriageway of a
// divided road, the route goes round: along the way, back along that member,
// and along the way again. A bus drives a way twice in the same direction
// only on a lap, which would not take in ways it uses nowhere else.
// -> { wayIds: the ways only driven in such loops, longest: the longest loop in meters }
const loopsForWays = (route) => {
    const keys = route.ways.map((routeWay) => `${routeWay.way.id}:${routeWay.reversed_latLngs ? "-" : "+"}`)
    const uses = new Map()
    for (const routeWay of route.ways) uses.set(routeWay.way.id, (uses.get(routeWay.way.id) ?? 0) + 1)

    const wayIds = new Set()
    let longest = 0
    const lastSeen = new Map()
    for (const [j, key] of keys.entries()) {
        const i = lastSeen.get(key)
        lastSeen.set(key, j)
        if (i === undefined) continue

        // the loop: from the first drive along the way up to the second
        const loop = route.ways.slice(i, j)
        const inLoop = new Map()
        for (const routeWay of loop) inLoop.set(routeWay.way.id, (inLoop.get(routeWay.way.id) ?? 0) + 1)
        const onlyHere = [...inLoop].filter(([id, count]) => uses.get(id) === count && id !== route.ways[j].way.id).map(([id]) => id)
        if (onlyHere.length === 0) continue

        for (const id of onlyHere) wayIds.add(id)
        longest = Math.max(longest, loop.reduce((sum, routeWay) => sum + (routeWay.way.length ?? 0), 0))
    }
    return { wayIds: [...wayIds], longest }
}

// Unused ways that go on from where the route ends, or lead up to where it
// starts. That happens when the first or the last way of the relation is not
// really where the route starts or ends: one added at the end of the list
// instead of in its place, say. Such an end is not a dead end among the
// members, while the unused ways that meet the route near it lead to one.
// -> [{ code, message, extra }]: extra is the dead end, where the route may
// really end (or start), then the other unused ways that lead there.
const misplacedEnds = (route, ways, unusedWayIds, endWayId) => {
    if (route.ways.length === 0 || unusedWayIds.length === 0) return []
    const memberNeighbors = (id) => (ways.get(id)?.connectedTo ?? []).filter((other) => other !== id && ways.has(other))

    // A dead end: a way with an end that no other member shares. (Ways are cut
    // where they meet, so they meet at their ends.)
    const endsOf = (way) => [latLngKey(way.latLngs[0]), latLngKey(way.latLngs.at(-1))]
    const waysAtPoint = new Map()
    for (const way of ways.values()) for (const key of new Set(endsOf(way))) waysAtPoint.set(key, (waysAtPoint.get(key) ?? 0) + 1)
    const isDeadEnd = (id) => {
        const way = ways.get(id)
        return !way || endsOf(way).some((key) => waysAtPoint.get(key) === 1)
    }

    // the unused ways, in groups that are connected among themselves
    const unused = new Set(unusedWayIds)
    const groups = []
    const grouped = new Set()
    for (const id of unusedWayIds) {
        if (grouped.has(id)) continue
        const group = []
        const queue = [id]
        grouped.add(id)
        while (queue.length > 0) {
            const current = queue.shift()
            group.push(current)
            for (const next of memberNeighbors(current))
                if (unused.has(next) && !grouped.has(next)) {
                    grouped.add(next)
                    queue.push(next)
                }
        }
        groups.push(group)
    }

    // how far along the route each of its ways starts
    const routeIds = route.ways.map((routeWay) => routeWay.way.id)
    const startsAt = []
    let total = 0
    for (const routeWay of route.ways) {
        startsAt.push(total)
        total += routeWay.way.length ?? 0
    }

    // the dead end of the group farthest from where it meets the route
    const farthestDeadEnd = (group, from) => {
        const inGroup = new Set(group)
        const seen = new Set(from)
        let queue = [...from]
        let found = null
        while (queue.length > 0) {
            const deadEnds = queue.filter(isDeadEnd)
            if (deadEnds.length > 0) found = deadEnds[0]
            const next = []
            for (const id of queue)
                for (const other of memberNeighbors(id))
                    if (inGroup.has(other) && !seen.has(other)) {
                        seen.add(other)
                        next.push(other)
                    }
            queue = next
        }
        return found
    }

    const startWayId = routeIds[0]
    const endReached = routeIds.includes(endWayId)
    const lengthOf = (group) => group.reduce((sum, id) => sum + (ways.get(id).length ?? 0), 0)

    // One of each at most, from the longest group down: two places to end
    // would not say which. On a short route, as a roundtrip that has lost its
    // middle, a group can be near both ends: it is taken for the end first.
    let afterEnd = null
    let beforeStart = null
    for (const group of [...groups].sort((a, b) => lengthOf(b) - lengthOf(a))) {
        if (afterEnd && beforeStart) break
        if (!group.some(isDeadEnd)) continue
        const indexes = routeIds.map((_, i) => i).filter((i) => memberNeighbors(routeIds[i]).some((id) => group.includes(id)))
        if (indexes.length === 0) continue

        // the ways of the group where it meets the route way at index i
        const meeting = (i) => group.filter((id) => memberNeighbors(routeIds[i]).includes(id))
        const extra = (deadEnd) => [deadEnd, ...group.filter((id) => id !== deadEnd)]

        const lastIndex = Math.max(...indexes)
        const fromEnd = total - startsAt[lastIndex] - (route.ways[lastIndex].way.length ?? 0)
        if (!afterEnd && endReached && !isDeadEnd(endWayId) && fromEnd <= NEAR_ROUTE_END) {
            const deadEnd = farthestDeadEnd(group, meeting(lastIndex))
            if (deadEnd !== null && deadEnd !== startWayId) {
                afterEnd = { code: WARNING_WAYS_AFTER_END, message: "Some ways go on past the end", extra: extra(deadEnd) }
                continue
            }
        }

        const firstIndex = Math.min(...indexes)
        if (!beforeStart && !isDeadEnd(startWayId) && startsAt[firstIndex] <= NEAR_ROUTE_END) {
            const deadEnd = farthestDeadEnd(group, meeting(firstIndex))
            if (deadEnd !== null && deadEnd !== endWayId)
                beforeStart = { code: WARNING_WAYS_BEFORE_START, message: "Some ways come before the start", extra: extra(deadEnd) }
        }
    }
    return [afterEnd, beforeStart].filter(Boolean)
}

// ways: Map of id -> way (the members); collections: the member stops;
// relationMembers: the relation's current members.
export const checkForIssues = (route, ways, endWayId, collections, relationMembers) => {
    const warnings = []
    const routeWayIds = new Set(route.ways.map((routeWay) => routeWay.way.id))

    let unusedWayIds = [...ways.keys()].filter((id) => !routeWayIds.has(id))

    // Ways that the route would take if it ended (or started) elsewhere are
    // said so, and not listed as unused: "Deselect all" would throw them away.
    for (const { code, message, extra } of misplacedEnds(route, ways, unusedWayIds, endWayId)) {
        warnings.push(warning(SEVERITY_HIGH, code, message, extra))
        unusedWayIds = unusedWayIds.filter((id) => !extra.includes(id))
    }

    if (unusedWayIds.length > 0) warnings.push(warning(SEVERITY_HIGH, WARNING_WAYS_NOT_USED, "Some ways are not used", unusedWayIds))

    const loops = loopsForWays(route)
    if (loops.wayIds.length > 0)
        warnings.push(
            warning(
                loops.longest <= SMALL_LOOP ? SEVERITY_LOW : SEVERITY_HIGH,
                WARNING_WAYS_ONLY_IN_LOOP,
                "Some ways are only used in a loop",
                loops.wayIds,
            ),
        )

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
