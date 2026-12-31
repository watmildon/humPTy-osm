// Checks on a calculated route. A warning is { severity, code, message, extra }:
// the code says which warning it is (see codes.js), the message says it in English.
import {
    SEVERITY_HIGH,
    SEVERITY_LOW,
    SEVERITY_UNCHANGED,
    WARNING_DOUBLED_BACK,
    WARNING_END_NOT_REACHED,
    WARNING_END_TAGS_UNCHANGED,
    WARNING_MEMBERS_NOT_LOADED,
    WARNING_NOT_ROUNDTRIP,
    WARNING_RELATION_CHECK_ROUNDABOUT,
    WARNING_RELATION_INVALID,
    WARNING_RELATION_NOT_UPDATED,
    WARNING_ROUNDTRIP_VALUE,
    WARNING_SEARCH_STOPPED,
    WARNING_STOPS_FAR_AWAY,
    WARNING_STOPS_FAR_SIDE,
    WARNING_STOPS_NOT_REACHED,
    WARNING_TAGS_REMOVED,
    WARNING_TOO_FEW_STOPS,
    WARNING_TURN_RESTRICTION_AVOIDED,
    WARNING_TURN_RESTRICTION_BROKEN,
    WARNING_UNCHANGED,
    WARNING_WAYS_AFTER_END,
    WARNING_WAYS_BEFORE_START,
    WARNING_WAYS_DRIVEN_LESS,
    WARNING_WAYS_NOT_USED,
} from "./codes.js"
import { baseWayId } from "./elementId.js"
import { latLngKey } from "./geo.js"
import { normalizeName } from "./names.js"
import { TRAM_TRACK } from "./overpass.js"
import { relationLabel } from "./parentRelations.js"
import { endsWhereItStarts, isRoundtrip } from "./relationBuilder.js"
import { bestOf, isSamePlace, isStopRole, typedId } from "./stops.js"
import { isClearlyOnFarSide, isOnKerbSide, sortStopsOnPath } from "./stopsOnPath.js"
import { DESCRIPTIVE_KEYS, tagValue } from "./tags.js"
import { WAY_ROLES } from "./turnPoints.js"

const FAR_AWAY_THRESHOLD = 120 // meters

// How far along the route from its end (or start) unused ways may meet it, to
// be taken as going on past the end (or leading up to the start).
const NEAR_ROUTE_END = 500 // meters

const warning = (severity, code, message, extra = []) => ({ severity, code, message, extra })

// What the turn restrictions have to do with the route.
//
// Broken: the route makes a turn that a restriction does not allow. The
// search does that only to reach the end or a member stop, or to turn round
// where the relation or the user says so (see route.js).
//
// Avoided: a restriction is why a member way is not used. The route drives
// the restriction's from way (and its via ways) as the restriction has them,
// and the turn that is not allowed leads onto an unused member way: the to
// way of a "no" restriction, or any other way at the via node of an "only"
// restriction. Or the restriction does not allow turning round at the end of
// an unused way, where only the map has a turn-round point. Whether the route
// would take that way otherwise is not known; it is said as what the
// restriction does, next to the warning about the way.
//
// ways: Map of id -> way, the members; unusedWayIds: the members not on the route.
// -> warnings, one for each restriction, with `ways` (the ways the route
// turns into, or is kept from) and `at` (where the from way ends: the turn)
const turnRestrictionWarnings = (route, ways, unusedWayIds, { restrictions = [], broken = [] }) => {
    const valueOf = new Map(restrictions.map((restriction) => [restriction.id, restriction.value]))
    const named = (id) => (valueOf.has(id) ? `${id} (${valueOf.get(id)})` : String(id))
    // where the from way of the restriction ends
    const turnAt = (id) => {
        const from = restrictions.find((restriction) => restriction.id === id && ways.has(restriction.from[0]))?.from
        return from ? (from[1] ? ways.get(from[0]).latLngs.at(-1) : ways.get(from[0]).latLngs[0]) : null
    }
    const collect = (byId, id, wayIds) => {
        if (!byId.has(id)) byId.set(id, [])
        for (const wayId of wayIds) if (!byId.get(id).includes(wayId)) byId.get(id).push(wayId)
    }

    const brokenWays = new Map()
    for (const [id, wayId] of broken) collect(brokenWays, id, [wayId])

    const unused = new Set(unusedWayIds)
    const stepKey = ([wayId, forward]) => `${wayId}:${forward ? "+" : "-"}`
    const driven = route.ways.map((routeWay) => stepKey([routeWay.way.id, !routeWay.reversed_latLngs]))
    const drives = (steps) => {
        const keys = steps.map(stepKey)
        return driven.some((_, i) => keys.every((key, j) => driven[i + j] === key))
    }
    // whether the way can be entered at the point
    const entersAt = (way, point) =>
        (latLngKey(way.latLngs[0]) === point && way.oneway !== -1) || (latLngKey(way.latLngs.at(-1)) === point && way.oneway !== 1)

    const avoidedWays = new Map()
    for (const { id, kind, from, via, to } of restrictions) {
        if (brokenWays.has(id)) continue
        if (kind === "no" && via.length === 0 && from[0] === to[0]) {
            const way = ways.get(from[0])
            const fromMap = way && (from[1] ? way.turn_in_place_end && !way.turn_chosen_end : way.turn_in_place_start && !way.turn_chosen_start)
            if (fromMap && unused.has(way.id) && way.oneway === 0) collect(avoidedWays, id, [way.id])
            continue
        }
        if (!drives([from, ...via])) continue
        if (kind === "no") {
            const way = ways.get(to[0])
            if (way && unused.has(way.id) && way.oneway !== (to[1] ? -1 : 1)) collect(avoidedWays, id, [way.id])
        } else if (via.length === 0) {
            const fromWay = ways.get(from[0])
            const point = latLngKey(turnAt(id))
            const others = fromWay.connectedTo.filter((wayId) => wayId !== to[0] && unused.has(wayId) && entersAt(ways.get(wayId), point))
            if (others.length > 0) collect(avoidedWays, id, others)
        }
    }

    return [
        ...[...brokenWays].map(([id, wayIds]) => ({
            ...warning(SEVERITY_LOW, WARNING_TURN_RESTRICTION_BROKEN, `The route makes a turn that turn restriction ${named(id)} does not allow`, [id]),
            ways: wayIds,
            at: turnAt(id),
        })),
        ...[...avoidedWays].map(([id, wayIds]) => ({
            ...warning(SEVERITY_LOW, WARNING_TURN_RESTRICTION_AVOIDED, `Turn restriction ${named(id)} does not allow the turn onto a way that is not used`, [id]),
            ways: wayIds,
            at: turnAt(id),
        })),
    ]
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

// The ways that the relation lists more times than the route drives them, each
// as one of its pieces on the route. A way the route does not drive at all is
// left out: it is warned about as unused, or was taken off the route.
//
// Times are passes: pieces of one way driven one after the other are one, and
// the same piece again directly after itself (the route turning round) starts
// another. So a way driven in two parts at different times counts twice.
// A way is also driven at least as often as any one of its pieces: one that is
// a street with a loop at its end is driven along the street, round the loop
// and back along the street in a row, and is listed twice, out and back.
const waysDrivenLess = (route, relationMembers) => {
    const listed = new Map()
    for (const member of relationMembers) {
        if (member.type !== "way" || !WAY_ROLES.includes(member.role)) continue
        const id = String(member.id)
        listed.set(id, (listed.get(id) ?? 0) + 1)
    }

    const driven = new Map() // OSM way id -> { passes, piece, times: Map of piece -> times driven }
    let previous = null
    for (const { way } of route.ways) {
        const id = baseWayId(way.id)
        const entry = driven.get(id) ?? { passes: 0, piece: way.id, times: new Map() }
        driven.set(id, entry)
        entry.times.set(way.id, (entry.times.get(way.id) ?? 0) + 1)
        const before = previous
        previous = way.id
        if (before !== null && baseWayId(before) === id && before !== way.id) continue
        entry.passes++
    }

    return [...driven].filter(([id, { passes, times }]) => Math.max(passes, ...times.values()) < (listed.get(id) ?? 0)).map(([, { piece }]) => piece)
}

// A platform this close to a road is beside it, and on one side of it. Farther
// off it is in a station or a yard, or across another road.
const BESIDE_ROAD = 25 // meters

// The stops that are likely those of the other direction: the route only passes
// them on the other side of the road. That alone says little: platforms between
// the tracks, bus stations and stops on the left of a one-way street are right
// as they are. So there has to be a sign as well:
//   - the route could come the other way: a bus, on a road that is not one-way.
//     A tram track says little, as trams have platforms on either side.
//   - or there is a stop of the same name that is not on the route, and that
//     the route passes on the kerb side. This one finds the stops on the other
//     carriageway of a divided road.
// And not where the route starts or ends: there one stop often serves both
// directions, and a bus may turn round, or stand, on the other side.
// The sides are read from the route, not from the search, which does not count
// a stop that is passed on the way back from a U-turn.
// namesakes: see stops.findNamesakes. -> the stops' ids ("node/104")
const stopsOfOtherDirection = (route, collections, namesakes) => {
    const ways = new Map() // each once, though the route may drive it again
    const driven = new Set()
    for (const { way, reversed_latLngs } of route.ways) {
        ways.set(way.id, way)
        driven.add(`${way.id}:${!reversed_latLngs}`)
    }
    const entriesOf = (list) => sortStopsOnPath(list, [...ways.values()], { alongStopPosition: true })
    const isServed = (entry) => [true, false].some((forward) => driven.has(`${entry.neighborId}:${forward}`) && isOnKerbSide(entry, forward))
    const isBeside = (entry) => entry.distanceFromNeighbor <= BESIDE_ROAD
    const keyOf = (entry) => typedId(bestOf(entry.collection))

    const entries = entriesOf(collections)
    const served = new Set(entries.filter(isServed).map(keyOf))
    const passedOnFarSide = entries.filter(
        (entry) => entry.collection.platform && !entry.also && !served.has(keyOf(entry)) && isClearlyOnFarSide(entry.collection.platform.latLng, route.latLngs),
    )
    if (passedOnFarSide.length === 0) return []

    const ends = [route.busStops[0], route.busStops.at(-1)].filter(Boolean)
    const isAtEnd = ({ collection }) => ends.some((end) => typedId(bestOf(end)) === typedId(bestOf(collection)) || isSamePlace(end, collection))
    const farSide = passedOnFarSide.filter((entry) => !isAtEnd(entry))

    const isBus = !TRAM_TRACK.includes(route.tags.route)
    const nearSide = entriesOf(namesakes).filter((entry) => isBeside(entry) && isServed(entry)).map((entry) => entry.collection)
    const likely = farSide.filter(
        (entry) => (isBus && isBeside(entry) && ways.get(entry.neighborId).oneway === 0) || nearSide.some((other) => isSamePlace(entry.collection, other)),
    )
    return [...new Set(likely.map(keyOf))]
}

// Is the text in the name, as whole words?
const isInName = (text, name) => {
    const [part, whole] = [text, name].map((value) => normalizeName(value, { lower: true, special: true, whitespace: true }))
    return part !== "" && ` ${whole} `.includes(` ${part} `)
}

// A name that says where the route goes, whatever its other tags: "Bus 1: A => B".
const NAMES_ENDS = /=>|->|→|⇒/

// The route starts or ends at another stop than the relation did, and the tags
// that describe its ends are as they were: from or to, and the name. Whether
// they still fit is for the user to say: they are often not a stop's name
// ("Downtown Seattle"), so they are not compared with the stop that was there.
// Only where the new stop's name has all of from (or to) in it, as another bay
// of the same station does, that end is taken to be described still.
//
// An end has moved when the stop there is new on the route, when the one that
// was there is gone, or when the two ends have changed places. Not when both
// are still on the route otherwise: many relations list their stops out of
// order, and are put in order without the user having changed anything.
// The stop position and the platform of one stop are the same end. Hidden
// members are left out: the route cannot start or end at them.
// -> a warning, or null
const endTagsUnchanged = (route, collections, relationMembers, hiddenMembers) => {
    const hidden = new Set(hiddenMembers.map(typedId))
    const stopKeys = (members) => members.filter((member) => isStopRole(member.role) && !hidden.has(typedId(member))).map(typedId)
    const before = stopKeys(relationMembers)
    const now = stopKeys(route.members)
    if (before.length === 0 || now.length === 0) return null

    // a stop's elements: itself, and the other half of its pair
    const elementsOf = (key) => collections.map((c) => [c.platform, c.stop].filter(Boolean)).filter((pair) => pair.some((element) => typedId(element) === key)).flat()
    const isAmong = (key, keys) => keys.includes(key) || elementsOf(key).some((element) => keys.includes(typedId(element)))
    const isSame = (key, other) => isAmong(key, [other])
    // the first way tells a route that was turned round from stops listed backwards
    const firstWay = (members) => baseWayId(members.find((member) => member.type === "way" && !isStopRole(member.role) && !hidden.has(typedId(member)))?.id)
    const reversed = isSame(now[0], before.at(-1)) && isSame(now.at(-1), before[0]) && firstWay(route.members) !== firstWay(relationMembers)

    const changes = route.tagChanges ?? {}
    // the relation's own value of a tag that the user left alone, else null
    const unchangedValue = (key) => (Object.hasOwn(changes, key) ? null : tagValue(route.tags, key))
    const name = unchangedValue("name")
    const hasEnds = ["from", "to"].some((key) => tagValue(route.tags, key) !== null || Object.hasOwn(changes, key))

    const moved = []
    const keys = []
    for (const [index, verb, key] of [
        [0, "starts", "from"],
        [-1, "ends", "to"],
    ]) {
        const [stop, old] = [now.at(index), before.at(index)]
        if (isSame(stop, old) || (!reversed && isAmong(stop, before) && isAmong(old, now))) continue

        const stopName = elementsOf(stop).map((element) => element.tags?.name?.trim()).find(Boolean) ?? null
        const value = unchangedValue(key)
        if (value !== null && stopName !== null && isInName(value, stopName)) continue

        moved.push(`${verb} at ${stopName === null ? "another stop" : `"${stopName}"`}`)
        if (value !== null) keys.push(key)
    }
    if (moved.length > 0 && name !== null && (hasEnds || NAMES_ENDS.test(name))) keys.push("name")
    if (keys.length === 0) return null
    return warning(SEVERITY_LOW, WARNING_END_TAGS_UNCHANGED, `The route now ${moved.join(" and ")}. Check that these tags still fit: ${keys.join(", ")}`, keys)
}

// ways: Map of id -> way (the members); collections: the member stops;
// relationMembers: the relation's current members; hiddenMembers: those of
// them that were not loaded (see relationBuilder.keepHiddenMembers).
// search: { restrictions: the turn restrictions the search was given, broken:
// those the path breaks, doubledBack: the ways it drives out and back for no
// stop, stopped: whether it gave up, all three as route.searchRoute gives them;
// namesakes: the stops off the route with the name of one on it }
export const checkForIssues = (route, ways, endWayId, collections, relationMembers, hiddenMembers = [], search = {}) => {
    const warnings = []
    if (search.stopped)
        warnings.push(
            warning(
                SEVERITY_HIGH,
                WARNING_SEARCH_STOPPED,
                "The selected ways are too complex: the search for the route was stopped, and this may not be the best route. Unselect ways that the route does not take.",
            ),
        )
    const routeWayIds = new Set(route.ways.map((routeWay) => routeWay.way.id))

    if (search.doubledBack?.length > 0)
        warnings.push(warning(SEVERITY_LOW, WARNING_DOUBLED_BACK, "The route drives some ways out and back without reaching a stop in between", search.doubledBack))

    const drivenLess = waysDrivenLess(route, relationMembers)
    if (drivenLess.length > 0)
        warnings.push(
            warning(
                SEVERITY_LOW,
                WARNING_WAYS_DRIVEN_LESS,
                "Routes driving a loop more than once are currently unsupported. Uploading from here will remove repeat passes of these ways.",
                drivenLess,
            ),
        )

    let unusedWayIds = [...ways.keys()].filter((id) => !routeWayIds.has(id))
    warnings.push(...turnRestrictionWarnings(route, ways, unusedWayIds, search))

    // Ways that the route would take if it ended (or started) elsewhere are
    // said so, and not listed as unused: "Deselect all" would throw them away.
    for (const { code, message, extra } of misplacedEnds(route, ways, unusedWayIds, endWayId)) {
        warnings.push(warning(SEVERITY_HIGH, code, message, extra))
        unusedWayIds = unusedWayIds.filter((id) => !extra.includes(id))
    }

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
                farAway.map((entry) => typedId(bestOf(entry.collection))),
            ),
        )

    const farSide = stopsOfOtherDirection(route, collections, search.namesakes ?? [])
    if (farSide.length > 0)
        warnings.push(
            warning(
                SEVERITY_LOW,
                WARNING_STOPS_FAR_SIDE,
                farSide.length === 1
                    ? "A stop is on the other side of the road. Check that it is not the one for the opposite direction."
                    : "Some stops are on the other side of the road. Check that they are not the ones for the opposite direction.",
                farSide,
            ),
        )

    // The stops that were given and are not in the route. Counted, not just
    // looked up: a platform can be in two collections (with the stop position
    // on each of two tracks), and one of them being reached does not make the
    // other reached. The route's collections are not always the very objects
    // given (a stop position that is not on the path is left out of its
    // pair), so they are compared by the element a collection is known by:
    // by type and id, as a node and a way can have the same number, and the
    // warning names them so ("node/104"), as the stops far away are named.
    const countByElement = (list) => {
        const counts = new Map()
        for (const c of list) counts.set(typedId(bestOf(c)), (counts.get(typedId(bestOf(c))) ?? 0) + 1)
        return counts
    }
    const reached = countByElement(route.busStops)
    const notReached = [...countByElement(collections)].filter(([key, count]) => (reached.get(key) ?? 0) < count).map(([key]) => key)
    if (notReached.length > 0) warnings.push(warning(SEVERITY_HIGH, WARNING_STOPS_NOT_REACHED, "Some stops are not reached", notReached))

    if (route.busStops.length < 2) warnings.push(warning(SEVERITY_HIGH, WARNING_TOO_FEW_STOPS, "The route has less than 2 stops"))

    if (isRoundtrip(route) && route.latLngs.length > 0 && !endsWhereItStarts(route))
        warnings.push(warning(SEVERITY_LOW, WARNING_NOT_ROUNDTRIP, "The route is not a valid roundtrip"))

    const { roundtrip } = route.tags
    if (roundtrip !== undefined && roundtrip !== "yes" && roundtrip !== "no")
        warnings.push(warning(SEVERITY_LOW, WARNING_ROUNDTRIP_VALUE, `The tag roundtrip should be "yes" or "no". With "${roundtrip}" the route is not treated as a roundtrip`))

    const removed = DESCRIPTIVE_KEYS.filter((key) => route.tagChanges?.[key] === null)
    if (removed.length > 0) warnings.push(warning(SEVERITY_LOW, WARNING_TAGS_REMOVED, `You removed tags that a route should have: ${removed.join(", ")}`, removed))

    // Not while the route has errors: where it starts and ends is not settled.
    if (warnings.every(({ severity }) => severity === SEVERITY_LOW)) {
        const endTags = endTagsUnchanged(route, collections, relationMembers, hiddenMembers)
        if (endTags) warnings.push(endTags)
    }

    // Each member once, with its role, which the page shows with it.
    const hidden = new Map()
    for (const member of hiddenMembers) {
        const key = typedId(member)
        if (!hidden.has(key)) hidden.set(key, { type: member.type, id: Number(member.id), role: member.role })
    }
    if (hidden.size > 0)
        warnings.push({
            ...warning(SEVERITY_LOW, WARNING_MEMBERS_NOT_LOADED, "Some members cannot be shown here and are kept where they are in the member list", [...hidden.keys()]),
            members: [...hidden.values()],
        })

    const sameMember = (a, b) => a.id === b.id && a.type === b.type && a.role === b.role
    if (!route.tagChanges && route.members.length === relationMembers.length && route.members.every((member, i) => sameMember(member, relationMembers[i])))
        warnings.push(warning(SEVERITY_UNCHANGED, WARNING_UNCHANGED, "The route is unchanged"))

    // the most severe first
    return warnings.sort((a, b) => b.severity - a.severity)
}

// Warnings about the other relations of split ways (see parentRelations.js):
// problems and unclear as relationBuilder.splitRelationProblems gives them.
// High for those that would be left as they are: the route cannot be uploaded
// with them. Low for routes to look at afterwards.
export const checkSplitRelations = ({ problems, unclear }) => [
    ...problems.map(({ relation, tags, problem, invalid }) => {
        const label = relationLabel(relation, tags)
        const id = relation["@id"]
        if (invalid)
            return warning(
                SEVERITY_HIGH,
                WARNING_RELATION_INVALID,
                `The route splits a way of ${label}, which is broken: ${problem}. Fix it on OpenStreetMap, or keep the route from splitting the way.`,
                [id],
            )
        const why = problem ?? (tags.type ? `relations of type "${tags.type}" are not updated` : "it has no type")
        return warning(
            SEVERITY_HIGH,
            WARNING_RELATION_NOT_UPDATED,
            `The route splits a way of ${label}, which this editor cannot update: ${why}. Export the change and edit it in another editor, or keep the route from splitting the way.`,
            [id],
        )
    }),
    ...unclear.map(({ relation, tags, wayId }) =>
        warning(
            SEVERITY_LOW,
            WARNING_RELATION_CHECK_ROUNDABOUT,
            `The route splits way ${wayId}, a loop that ${relationLabel(relation, tags)} also uses. It is not clear which part of it that route drives, so it keeps all of it: check that route after uploading.`,
            [relation["@id"], wayId],
        ),
    ),
]
