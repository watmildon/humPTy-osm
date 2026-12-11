import { openInOpenStreetMap, openPopup } from "./map.js"

let closePopup = null

export function clearBusStopsPopup() {
    closePopup?.()
    closePopup = null
}

export function showContextMenu(latLng, stop) {
    clearBusStopsPopup()

    closePopup = openPopup(
        latLng,
        `
            <div class="btn-group text-center">
                <button class="btn btn-sm btn-light d-flex flex-column align-items-center" id="bs-open-osm">
                    <img class="mb-1" src="static/img/brands/openstreetmap.svg" width="24" height="24" alt="OpenStreetMap logo">
                    <div>Inspect</div>
                </button>
            </div>`,
        { className: "popup-sm" },
    )

    const openOsmButton = document.getElementById("bs-open-osm")

    openOsmButton.onclick = () => {
        const id = stop.id.split("_")[0]
        openInOpenStreetMap(`${stop.type}/${id}`)
        clearBusStopsPopup()
    }
}
