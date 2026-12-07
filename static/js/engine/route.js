// Finding the route: the path through the member ways, from the start way to
// the end way, that covers the most ways and passes the most stops.
//
// Every way has two graph nodes, one for each direction of travel:
//   { way, isStart, opposite, intersectionId, connectedTo }
// A node with isStart is the way entered at its first point (travelled
// forward); the other one is the way entered at its last point. A node's
// connectedTo lists the nodes that can be entered at the point where this node
// is entered. So the ways that can follow a node are node.opposite.connectedTo.
//
// The search has no time limit: on a tangled set of ways it can run for very
// long. The page runs it in a worker of its own and stops it by ending that
// worker (see static/js/routeSearcher.js).
import { degrees, haversineDistance, latLngKey, sameLatLng } from "./geo.js"
import { bestOf } from "./stops.js"
import { sortStopsOnPath } from "./stopsOnPath.js"

const VISITED_LIMIT = 2
const MAX_LOOP_LENGTH = 1000
const MAX_AFTER_FINISH_LENGTH = 1000
const MAX_EXTRA_DISTANCE_TO_CONVERT = 1000
const MAX_PATH_LENGTH_FACTOR = 2.2

const last = (array) => array[array.length - 1]

const zeroPath = () => ({
    path: [],
    visitedStops: new Map(),
    stopsCount: 0,
    almostStopsCount: 0,
    length: 0,
    completeLength: 0,
    angleSum: 0,
})

// The better of two paths; `current` when they are equal.
export const selectBest = (current, other) => {
    let completeLengthDiff = other.completeLength - current.completeLength
    if (Math.abs(completeLengthDiff) < 0.1) completeLengthDiff = 0 // avoid floating point errors

    // more complete
    if (completeLengthDiff > 0) return other
    if (completeLengthDiff < 0) return current

    let lengthDiff = other.length - current.length
    if (Math.abs(lengthDiff) < 0.1) lengthDiff = 0 // avoid floating point errors

    const stopsCountDiff = other.stopsCount - current.stopsCount
    const almostStopsCountDiff = other.almostStopsCount - current.almostStopsCount

    // Stops passed on the wrong side became stops passed on the right side (or
    // the other way round): worth a detour, up to a limit.
    if (stopsCountDiff && stopsCountDiff + almostStopsCountDiff === 0) {
        const maxConvertDistance = MAX_EXTRA_DISTANCE_TO_CONVERT * stopsCountDiff
        if (lengthDiff < maxConvertDistance && maxConvertDistance < 0) return other
        if (0 < maxConvertDistance && maxConvertDistance < lengthDiff) return current
    }

    // more stops
    if (stopsCountDiff > 0) return other
    if (stopsCountDiff < 0) return current

    if (almostStopsCountDiff > 0) return other
    if (almostStopsCountDiff < 0) return current

    // shorter path
    if (lengthDiff < 0) return other
    if (lengthDiff > 0) return current

    // simpler angles
    if (current.angleSum > other.angleSum) return other
    return current
}

// ways: Map of id -> way (members only). Returns a Map of way id -> its two
// graph nodes, { start, end }.
export const buildGraph = (ways) => {
    const graph = new Map()
    for (const way of ways.values()) {
        const start = { way, isStart: true, intersectionId: -1, connectedTo: [] }
        const end = { way, isStart: false, intersectionId: -1, connectedTo: [] }
        start.opposite = end
        end.opposite = start
        graph.set(way.id, { start, end })
    }

    const order = []
    for (const way of ways.values()) {
        const connectionsAt = (latLng) => {
            const connections = []
            for (const connectedId of way.connectedTo) {
                const connected = ways.get(connectedId)
                if (!connected) continue // not a member
                if (sameLatLng(latLng, connected.latLngs[0])) connections.push(graph.get(connectedId).start)
                else if (sameLatLng(latLng, last(connected.latLngs)) && !connected.oneway) connections.push(graph.get(connectedId).end)
            }
            return connections
        }

        const { start, end } = graph.get(way.id)

        start.connectedTo = connectionsAt(way.latLngs[0])
        // U-turn at the start: also connect to ways at the end
        if (way.turn_in_place_start && !way.oneway) start.connectedTo.push(...connectionsAt(last(way.latLngs)))

        end.connectedTo = connectionsAt(last(way.latLngs))
        // U-turn at the end: also connect to ways at the start
        if (way.turn_in_place_end) end.connectedTo.push(...connectionsAt(way.latLngs[0]))

        order.push(start, end)
    }

    // Number the intersections: nodes entered at the same point share a number.
    let intersectionId = -1
    const pending = new Set(order)
    for (let i = order.length - 1; i >= 0; i--) {
        const node = order[i]
        if (!pending.delete(node)) continue
        intersectionId++
        node.intersectionId = intersectionId
        for (const neighbor of node.connectedTo) {
            pending.delete(neighbor)
            neighbor.intersectionId = intersectionId
        }
    }

    return graph
}

// The angle in degrees between two connected ways, at the point where they meet.
export const angleBetweenWays = (latLngs1, latLngs2) => {
    const start1 = latLngs1[0]
    const end1 = last(latLngs1)
    const start2 = latLngs2[0]
    const end2 = last(latLngs2)

    // only the segments next to the meeting point are considered; the angle is at b
    let a
    let b
    let c
    if (sameLatLng(end1, start2)) [a, b, c] = [latLngs1[latLngs1.length - 2], end1, latLngs2[1]]
    else if (sameLatLng(end1, end2)) [a, b, c] = [latLngs1[latLngs1.length - 2], end1, latLngs2[latLngs2.length - 2]]
    else if (sameLatLng(start1, start2)) [a, b, c] = [start1, latLngs1[1], latLngs2[1]]
    else if (sameLatLng(start1, end2)) [a, b, c] = [start1, latLngs1[1], latLngs2[latLngs2.length - 2]]
    else throw new Error("Ways are not connected")

    const d12 = haversineDistance(a, b)
    const d23 = haversineDistance(b, c)
    const d13 = haversineDistance(a, c)

    // repeated points: treat as going straight on
    if (!(d12 > 0 && d23 > 0)) return 180

    // law of cosines
    const cosAngle = (d12 * d12 + d23 * d23 - d13 * d13) / (2 * d12 * d23)
    return degrees(Math.acos(Math.min(Math.max(cosAngle, -1), 1)))
}

// [neighbor, how far it is from going straight on, in degrees (0-90)]
const selectNeighbors = (way, neighbors) => {
    if (neighbors.length === 0) return []
    if (neighbors.length === 1) return [[neighbors[0], 0]]
    // TODO: support 0-180 range by utilizing isStart
    return neighbors.map((neighbor) => [neighbor, 90 - Math.abs(90 - angleBetweenWays(way.latLngs, neighbor.way.latLngs))])
}

// The stops along a way in the direction of travel: [on the side of travel, on the other side]
const stopsAt = (node, stopsByWay) => {
    const visited = []
    const almostVisited = []
    for (const entry of stopsByWay.get(node.way.id) ?? []) {
        if (entry.rightHandSide === null || node.isStart === entry.rightHandSide) visited.push(entry)
        else almostVisited.push(entry)
    }
    if (!node.isStart) {
        visited.reverse()
        almostVisited.reverse()
    }
    return [visited, almostVisited]
}

const stopId = (entry) => bestOf(entry.collection).id

// Depth-first search over the paths that start with those on the stack.
// Returns the best paths found: { valid, invalid }.
const searchPaths = (endWayId, stopsByWay, stack, best, maxLength) => {
    while (stack.length > 0) {
        const s = stack.pop()

        const current = last(s.path)
        const exit = current.opposite
        const stopsSoFar = s.visitedStops.size + s.almostVisitedStops.size

        const candidate = {
            path: s.path,
            visitedStops: new Map([...s.visitedStops, ...s.almostVisitedStops]),
            stopsCount: s.visitedStops.size,
            almostStopsCount: s.almostVisitedStops.size,
            length: s.length,
            completeLength: s.completeLength,
            angleSum: s.angleSum,
        }

        if (current.way.id === endWayId) best = { ...best, valid: selectBest(best.valid, candidate) }
        else best = { ...best, invalid: selectBest(best.invalid, candidate) }

        // An intersection may be passed again only a limited number of times
        // without a new stop in between.
        const snapshot = s.intersectionSnapshot.get(exit.intersectionId)
        let visitCount
        let snapshotStops
        if (snapshot === undefined || snapshot[0] < stopsSoFar) {
            visitCount = 1
            snapshotStops = stopsSoFar
        } else if (snapshot[1] < VISITED_LIMIT) {
            visitCount = snapshot[1] + 1
            snapshotStops = snapshot[0]
        } else continue

        const newSnapshot = new Map(s.intersectionSnapshot)
        newSnapshot.set(exit.intersectionId, [snapshotStops, visitCount])

        for (const [neighbor, neighborAngle] of selectNeighbors(current.way, exit.connectedTo)) {
            const neighborWay = neighbor.way
            const newPathLength = s.path.length + 1

            const [visited, almostVisited] = stopsAt(neighbor, stopsByWay)
            let newVisitedStops = s.visitedStops
            let newAlmostVisitedStops = s.almostVisitedStops

            if (visited.length > 0 || almostVisited.length > 0) {
                newVisitedStops = new Map(s.visitedStops)
                for (const entry of visited) if (!newVisitedStops.has(stopId(entry))) newVisitedStops.set(stopId(entry), newPathLength)

                newAlmostVisitedStops = new Map()
                for (const [id, at] of s.almostVisitedStops) if (!newVisitedStops.has(id)) newAlmostVisitedStops.set(id, at)
                for (const entry of almostVisited) {
                    const id = stopId(entry)
                    if (!newVisitedStops.has(id) && !newAlmostVisitedStops.has(id)) newAlmostVisitedStops.set(id, newPathLength)
                }
            }

            const newLength = s.length + neighborWay.length
            if (newLength > maxLength) continue

            let newCompletePath = s.completePath
            let newCompleteLength = s.completeLength
            if (!s.completePath.has(neighborWay.id)) {
                newCompletePath = new Set(s.completePath)
                newCompletePath.add(neighborWay.id)
                newCompleteLength += neighborWay.length
            }

            // roundabout looping and exits are free
            const newAngleSum = current.way.roundabout ? s.angleSum : s.angleSum + neighborAngle

            // stop the path if it loops for too long
            const newLoopLength = visitCount > 1 ? s.loopLength + neighborWay.length : 0
            if (newLoopLength > MAX_LOOP_LENGTH) continue

            // stop the path if it goes on for too long after the end way
            const newAfterFinishLength = s.afterFinishLength > 0 || neighborWay.id === endWayId ? s.afterFinishLength + neighborWay.length : 0
            if (newAfterFinishLength > MAX_AFTER_FINISH_LENGTH) continue

            let newRoundaboutEnter = null
            if (neighborWay.roundabout) {
                // stop the path if it goes around a roundabout
                if (s.roundaboutEnter === neighbor) continue
                newRoundaboutEnter = s.roundaboutEnter ?? neighbor
            }

            stack.push({
                path: [...s.path, neighbor],
                visitedStops: newVisitedStops,
                almostVisitedStops: newAlmostVisitedStops,
                intersectionSnapshot: newSnapshot,
                length: newLength,
                completePath: newCompletePath,
                completeLength: newCompleteLength,
                angleSum: newAngleSum,
                loopLength: newLoopLength,
                afterFinishLength: newAfterFinishLength,
                roundaboutEnter: newRoundaboutEnter,
            })
        }
    }

    return best
}

const search = (graph, ways, startWayId, endWayId, stopsByWay) => {
    let totalLength = 0
    for (const way of ways.values()) totalLength += way.length
    const maxLength = MAX_PATH_LENGTH_FACTOR * totalLength

    const startWay = ways.get(startWayId)
    const initial = (node) => {
        const [visited, almostVisited] = stopsAt(node, stopsByWay)
        return {
            path: [node],
            visitedStops: new Map(visited.map((entry) => [stopId(entry), 1])),
            almostVisitedStops: new Map(almostVisited.map((entry) => [stopId(entry), 1])),
            intersectionSnapshot: new Map([[node.intersectionId, [visited.length + almostVisited.length, 1]]]),
            length: startWay.length,
            completePath: new Set([startWayId]),
            completeLength: startWay.length,
            angleSum: 0,
            loopLength: 0,
            afterFinishLength: 0,
            roundaboutEnter: null,
        }
    }

    const stack = [initial(graph.get(startWayId).start), initial(graph.get(startWayId).end)]
    const best = searchPaths(endWayId, stopsByWay, stack, { valid: zeroPath(), invalid: zeroPath() }, maxLength)

    return best.valid.path.length > 0 ? best.valid : best.invalid
}

// The route of a path that searchRoute found.
// ways: Map of id -> way, the members only.
// -> { ways: [{ way, reversed_latLngs }], latLngs, busStops, tags }
export const finalizeRoute = (found, ways, collections, tags) => {
    const routeWays = found.path.map(([wayId, forward]) => ({ way: ways.get(wayId), reversed_latLngs: !forward }))

    const latLngs = []
    for (const [i, routeWay] of routeWays.entries()) {
        const wayLatLngs = routeWay.reversed_latLngs ? [...routeWay.way.latLngs].reverse() : routeWay.way.latLngs
        latLngs.push(...(i === 0 ? wayLatLngs : wayLatLngs.slice(1)))
    }
    const onRoute = new Set(latLngs.map(latLngKey))

    const collectionById = new Map(collections.map((c) => [bestOf(c).id, c]))
    const routeStops = []

    // in the order in which the route reaches them
    for (const [id] of [...found.visitedStops].sort((a, b) => a[1] - b[1])) {
        let collection = collectionById.get(id)
        // a stop position that the route does not pass over is left out
        if (collection.stop && !onRoute.has(latLngKey(collection.stop.latLng))) collection = { ...collection, stop: null }
        if (!collection.platform && !collection.stop) continue
        routeStops.push(collection)
    }

    return { ways: routeWays, latLngs: latLngs, busStops: routeStops, tags: tags }
}

// The best path through the ways, as plain data that can be passed between
// workers: { path: [[way id, travelled forward]], visitedStops: [[stop id,
// position on the path where it is reached]] }.
// ways: Map of id -> way, the members only.
export const searchRoute = (ways, startWayId, endWayId, collections) => {
    const stopsByWay = new Map()
    for (const entry of sortStopsOnPath(collections, [...ways.values()])) {
        const entries = stopsByWay.get(entry.neighborId)
        if (entries) entries.push(entry)
        else stopsByWay.set(entry.neighborId, [entry])
    }

    const graph = buildGraph(ways)
    const bestPath = search(graph, ways, startWayId, endWayId, stopsByWay)
    return { path: bestPath.path.map((node) => [node.way.id, node.isStart]), visitedStops: [...bestPath.visitedStops] }
}

// Searches, and makes the route of what was found.
// -> { ways: [{ way, reversed_latLngs }], latLngs, busStops, tags }
export const calcRoute = (ways, startWayId, endWayId, collections, tags) =>
    finalizeRoute(searchRoute(ways, startWayId, endWayId, collections), ways, collections, tags)
