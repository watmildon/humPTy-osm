// Which of the loaded ways and stops are shown on the map. No DOM.
import { stopElement } from "./stops.js"
import { getBusCollectionName } from "./text.js"

// A stop that is not on the route is shown when it is this close to a way
// that is.
export const STOP_NEAR_WAY_METERS = 250

// The ids of the ways to show: those on the route, and the ways connected to
// them (the candidates for the next click). ways: { id: way }.
export const visibleWayIds = (ways) => {
    const visible = new Set()

    for (const way of Object.values(ways)) {
        if (!way.member) continue

        // the way itself ..
        visible.add(way.id)

        // .. and all the ways it is connected to
        for (const connectedWayId of way.connectedTo) visible.add(connectedWayId)
    }

    return [...visible]
}

// A box around every segment of every way on the route, grown by the distance
// above, for a spatial index: a point inside one of them is "near the route".
// The boxes are { minX, minY, maxX, maxY } with X the latitude and Y the
// longitude, in degrees.
export const memberSegmentBoxes = (ways, maxDistanceMeters = STOP_NEAR_WAY_METERS) => {
    const maxDistance = maxDistanceMeters / 111111
    const boxes = []

    for (const way of Object.values(ways)) {
        if (!way.member) continue

        for (let i = 0; i < way.latLngs.length - 1; i++) {
            const start = way.latLngs[i]
            const end = way.latLngs[i + 1]

            boxes.push({
                minX: Math.min(start[0], end[0]) - maxDistance,
                minY: Math.min(start[1], end[1]) - maxDistance,
                maxX: Math.max(start[0], end[0]) + maxDistance,
                maxY: Math.max(start[1], end[1]) + maxDistance,
            })
        }
    }

    return boxes
}

// The stops to show: those on the route, and the others near it.
// isNearRoute(latLng) answers for one position (see memberSegmentBoxes).
// -> [{ index in stops, latLng, member, name (HTML) }]
export const visibleStops = (stops, isNearRoute) => {
    const shown = []

    for (const [index, collection] of stops.entries()) {
        const stop = stopElement(collection)
        if (!stop) continue
        if (!stop.member && !isNearRoute(stop.latLng)) continue

        shown.push({ index, latLng: stop.latLng, member: stop.member, name: getBusCollectionName(collection) })
    }

    return shown
}
