// Places stops along ways: which way each stop is next to, how far from it,
// and on which side.
import { EARTH_RADIUS, haversineDistance, radiansPair, sameLatLng } from "./geo.js"
import { bestOf } from "./stops.js"
import { HaversineIndex } from "./spatial.js"

// Is the test point to the right of the line from start to end? null when it is on an end.
const isRightHandSide = (start, end, test) => {
    if (sameLatLng(start, test) || sameLatLng(end, test)) return null
    const v1 = [end[0] - start[0], end[1] - start[1]]
    const v2 = [test[0] - end[0], test[1] - end[1]]
    return v1[0] * v2[1] - v1[1] * v2[0] > 0
}

// Points from start towards stop (not included), at most threshold meters apart. In radians.
const interpolate = (startRad, stopRad, threshold) => {
    const distance = haversineDistance(startRad, stopRad, true)
    const size = Math.trunc(distance / threshold) + 1
    if (size === 1) return [startRad]
    const deltaLat = (stopRad[0] - startRad[0]) / size
    const deltaLon = (stopRad[1] - startRad[1]) / size
    return Array.from({ length: size }, (_, i) => [startRad[0] + deltaLat * i, startRad[1] + deltaLon * i])
}

// For each stop collection: the closest of the given ways.
// -> [{ collection, sortIndex, neighborId, distanceFromNeighbor, rightHandSide }],
// in the order of the ways and along each way.
export const sortStopsOnPath = (collections, ways) => {
    if (collections.length === 0) return []

    const interpolateThreshold = 60 // meters
    const coordinates = []
    const owners = [] // for each coordinate: [index in the way's latLngs, way]

    for (const way of ways) {
        const latLngsRad = way.latLngs.map(radiansPair)
        for (const [i, current] of latLngsRad.entries()) {
            const next = latLngsRad[i + 1] ?? current
            for (const latLngRad of interpolate(current, next, interpolateThreshold)) {
                coordinates.push(latLngRad)
                owners.push([i, way])
            }
        }
    }

    if (coordinates.length === 0) return []

    const tree = new HaversineIndex(coordinates)
    const result = []

    for (const collection of collections) {
        const collectionRad = radiansPair(bestOf(collection).latLng)
        const [distance, index] = tree.nearest(collectionRad)
        const neighborRad = coordinates[index]
        const [latLngsIndex, way] = owners[index]

        let rightHandSide = null
        if (latLngsIndex > 0) rightHandSide = isRightHandSide(radiansPair(way.latLngs[latLngsIndex - 1]), neighborRad, collectionRad)
        else if (latLngsIndex + 1 < way.latLngs.length)
            rightHandSide = isRightHandSide(neighborRad, radiansPair(way.latLngs[latLngsIndex + 1]), collectionRad)

        result.push({
            collection: collection,
            sortIndex: index,
            neighborId: way.id,
            distanceFromNeighbor: distance * EARTH_RADIUS,
            rightHandSide: rightHandSide,
        })
    }

    // at the same place: a lone stop position before a lone platform
    const kind = ({ collection }) => (collection.stop && !collection.platform ? 0 : collection.platform && !collection.stop ? 2 : 1)
    return result.sort((a, b) => a.sortIndex - b.sortIndex || kind(a) - kind(b))
}
