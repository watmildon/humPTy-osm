// The ways on the map: draws those of the session, and turns clicks on them
// into changes.
import { waysEntry } from "./core/history.js"
import { visibleWayIds } from "./core/visibility.js"
import { fitToBounds } from "./map.js"
import { setMapHandlers, showWays } from "./mapView.js"
import { session } from "./session.js"
import { showContextMenu } from "./waysEndpoint.js"

// Shown are the members of the route and the ways connected to them.
const draw = () => {
    const ways = session.ways
    showWays(ways ? visibleWayIds(ways).map((wayId) => ways[wayId]) : [])
}

session.on("load", ({ data, merge }) => {
    draw()

    // a relation that was just opened is brought into view
    if (session.ways && !merge) fitToBounds(data.bounds)
})

session.on("clear", draw)

session.on("edit", ({ changes }) => {
    if (changes.ways.length > 0) draw()
})

setMapHandlers({
    wayClick: (wayId) => {
        const way = session.ways?.[wayId]

        // the first and the last way stay on the route
        if (!way || way.id === session.startWay?.id || way.id === session.stopWay?.id) return

        session.commit(waysEntry(way.member ? "Remove way" : "Add way", [way], !way.member))
    },
    wayContextMenu: (wayId, latLng) => {
        const way = session.ways?.[wayId]
        if (way) showContextMenu(latLng, way)
    },
})
