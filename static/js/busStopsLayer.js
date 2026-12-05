// The stops on the map: draws those of the session, and turns clicks on them
// into changes.
import { clearBusStopsPopup, showContextMenu } from "./busStopsContext.js"
import { stopEntry } from "./core/history.js"
import { stopElement } from "./core/stops.js"
import { memberSegmentBoxes, visibleStops } from "./core/visibility.js"
import { setMapHandlers, showStops } from "./mapView.js"
import { session } from "./session.js"

// A spatial index of the surroundings of the route (see visibility.js), for
// showing the stops near it. It follows the ways on the route.
let surroundings = null

const indexSurroundings = () => {
    if (!session.ways) {
        surroundings = null
        return
    }

    surroundings = rbush()
    surroundings.load(memberSegmentBoxes(session.ways))
}

// Shown are the member stops, and the others near a member way.
const draw = () => {
    const isNearRoute = (latLng) =>
        surroundings.search({ minX: latLng[0], minY: latLng[1], maxX: latLng[0], maxY: latLng[1] }).length > 0

    const shown = session.stops && surroundings ? visibleStops(session.stops, isNearRoute) : []

    // the pins show the vehicle of the route: route=bus, trolleybus or tram
    showStops(shown, session.tags?.[session.tags.type])
}

const redrawAll = () => {
    clearBusStopsPopup()
    indexSurroundings()
    draw()
}

session.on("load", redrawAll)
session.on("clear", redrawAll)

session.on("edit", ({ changes }) => {
    if (changes.stops.length > 0) clearBusStopsPopup()
    if (changes.ways.length > 0) indexSurroundings()
    if (changes.ways.length > 0 || changes.stops.length > 0) draw()
})

const stopAt = (index) => (session.stops?.[index] ? stopElement(session.stops[index]) : null)

setMapHandlers({
    stopClick: (index) => {
        const stop = stopAt(index)
        if (!stop) return

        const collection = session.stops[index]
        const member = !stop.member
        const name = collection.platform?.name || collection.stop?.name
        session.commit(stopEntry(`${member ? "Add" : "Remove"} stop${name ? ` ${name}` : ""}`, collection, member))
    },
    stopContextMenu: (index, latLng) => {
        const stop = stopAt(index)
        if (stop) showContextMenu(latLng, stop)
    },
})
