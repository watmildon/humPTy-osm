import { map, openInOpenStreetMap } from "./map.js"
import { commit } from "./edits.js"
import { endpointEntry } from "./history.js"
import { findPiece } from "./wayPieces.js"
import { requestCalcBusRoute } from "./waysRoute.js"

let startMarker = null
let stopMarker = null
let popup = null

export let startWay = null
export let stopWay = null

// saved (a draft: { startWay, stopWay } way ids, and nodes) replaces the
// endpoints in fetchData; a saved way that cannot be found is replaced too.
// The pieces may be cut differently in fetchData, so an endpoint whose piece
// is gone moves to the new piece covering most of it (see wayPieces.js).
export function processRelationEndpointData(fetchData, saved = null) {
    if (fetchData) {
        if (saved) {
            clearPopup()
            const savedPiece = (id) => (id ? findPiece({ id, nodes: saved.nodes?.[id] }, fetchData.ways) : null)
            setStartMarker(savedPiece(saved.startWay) ?? fetchData.startWay)
            setStopMarker(savedPiece(saved.stopWay) ?? fetchData.stopWay)
        } else if (fetchData.fetchMerge) {
            if (startWay && !fetchData.ways[startWay.id]) {
                setStartMarker(findPiece(startWay, fetchData.ways))
                clearPopup()
            }

            if (stopWay && !fetchData.ways[stopWay.id]) {
                setStopMarker(findPiece(stopWay, fetchData.ways))
                clearPopup()
            }
        } else {
            setStartMarker(fetchData.startWay)
            setStopMarker(fetchData.stopWay)
        }
    } else {
        setStartMarker(null)
        setStopMarker(null)
        clearPopup()
    }
}

function createEndpointIcon(iconUrl) {
    const size = 24

    return L.icon({
        className: "endpoint-icon",
        iconUrl: iconUrl,
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
    })
}

function onEndpointDataChanged() {
    requestCalcBusRoute()
}

// Moves the start and the end of the route (each only when given). The route
// is not recalculated; see edits.js, which calls this for every change by the
// user.
export const setEndpoints = ({ start, stop }) => {
    if (start) placeStartMarker(start)
    if (stop) placeStopMarker(stop)
    if (start || stop) clearPopup()
}

function setStartMarker(way) {
    placeStartMarker(way)
    onEndpointDataChanged()
}

function setStopMarker(way) {
    placeStopMarker(way)
    onEndpointDataChanged()
}

function placeStartMarker(way) {
    if (startMarker) {
        startMarker.removeFrom(map)
        startMarker = null
    }

    startWay = way

    if (startWay) {
        startMarker = L.marker(way.midpoint, {
            icon: createEndpointIcon("static/img/start.webp"),
            interactive: false,
        }).addTo(map)
    }
}

function placeStopMarker(way) {
    if (stopMarker) {
        stopMarker.removeFrom(map)
        stopMarker = null
    }

    stopWay = way

    if (stopWay) {
        stopMarker = L.marker(way.midpoint, {
            icon: createEndpointIcon("static/img/finish.webp"),
            interactive: false,
        }).addTo(map)
    }
}

function clearPopup() {
    if (popup) {
        popup.removeFrom(map)
        popup = null
    }
}

export function showContextMenu(e, way) {
    clearPopup()

    popup = L.popup(e.latlng, {
        content: `
            <div class="btn-group text-center">
                <button class="btn btn-sm btn-light d-flex flex-column align-items-center" id="ep-set-start">
                    <img class="mb-1" src="static/img/start.webp" width="24" alt="Start icon">
                    <div>Set <b>START</b></div>
                </button>
                <button class="btn btn-sm btn-light d-flex flex-column align-items-center" id="ep-set-stop">
                    <img class="mb-1" src="static/img/finish.webp" width="24" alt="Finish icon">
                    <div>Set <b>END</b></div>
                </button>
                <button class="btn btn-sm btn-light d-flex flex-column align-items-center" id="ep-open-osm">
                    <img class="mb-1" src="static/img/brands/openstreetmap.webp" width="24" alt="OpenStreetMap logo">
                    <div>Inspect</div>
                </button>
            </div>`,
        closeButton: false,
        className: "popup-sm",
    }).openOn(map)

    const setStartButton = document.getElementById("ep-set-start")
    const setStopButton = document.getElementById("ep-set-stop")
    const openOsmButton = document.getElementById("ep-open-osm")

    setStartButton.onclick = () => {
        popup.close()
        commit(endpointEntry("Set start", "start", startWay, way))
    }

    setStopButton.onclick = () => {
        popup.close()
        commit(endpointEntry("Set end", "stop", stopWay, way))
    }

    openOsmButton.onclick = () => {
        const id = way.id.split("_")[0]
        openInOpenStreetMap(`way/${id}`)
        popup.close()
    }
}
