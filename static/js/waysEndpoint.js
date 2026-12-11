// The start and the end of the route on the map, and the menu on a way that
// moves them.
import { endpointEntry } from "./core/history.js"
import { openInOpenStreetMap, openPopup } from "./map.js"
import { pinSource, showEndpoints } from "./mapView.js"
import { session } from "./session.js"

let closePopup = null

const draw = () => showEndpoints(session.startWay?.midpoint, session.stopWay?.midpoint)

session.on("load", ({ endpointsMoved }) => {
    if (endpointsMoved) clearPopup()
    draw()
})

session.on("clear", () => {
    clearPopup()
    draw()
})

session.on("edit", ({ changes }) => {
    if (!changes.start && !changes.stop) return
    clearPopup()
    draw()
})

function clearPopup() {
    closePopup?.()
    closePopup = null
}

export function showContextMenu(latLng, way) {
    clearPopup()

    // The map's own copies of the pins, already loaded, so they show at once.
    closePopup = openPopup(
        latLng,
        `
            <div class="btn-group text-center">
                <button class="btn btn-sm btn-light d-flex flex-column align-items-center" id="ep-set-start">
                    <img class="mb-1" src="${pinSource("start")}" width="24" height="24" alt="">
                    <div>Set <b>START</b></div>
                </button>
                <button class="btn btn-sm btn-light d-flex flex-column align-items-center" id="ep-set-stop">
                    <img class="mb-1" src="${pinSource("finish")}" width="24" height="24" alt="">
                    <div>Set <b>END</b></div>
                </button>
                <button class="btn btn-sm btn-light d-flex flex-column align-items-center" id="ep-open-osm">
                    <img class="mb-1" src="static/img/brands/openstreetmap.svg" width="24" height="24" alt="OpenStreetMap logo">
                    <div>Inspect</div>
                </button>
            </div>`,
        { className: "popup-sm" },
    )

    const setStartButton = document.getElementById("ep-set-start")
    const setStopButton = document.getElementById("ep-set-stop")
    const openOsmButton = document.getElementById("ep-open-osm")

    setStartButton.onclick = () => {
        clearPopup()
        session.commit(endpointEntry("Set start", "start", session.startWay, way))
    }

    setStopButton.onclick = () => {
        clearPopup()
        session.commit(endpointEntry("Set end", "stop", session.stopWay, way))
    }

    openOsmButton.onclick = () => {
        const id = way.id.split("_")[0]
        openInOpenStreetMap(`way/${id}`)
        clearPopup()
    }
}
