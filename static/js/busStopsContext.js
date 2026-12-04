import { openInOpenStreetMap, openPopup } from "./map.js"

let popup = null

export function clearBusStopsPopup() {
    if (popup) {
        popup.remove()
        popup = null
    }
}

export function showContextMenu(latLng, stop) {
    clearBusStopsPopup()

    popup = openPopup(
        latLng,
        `
            <div class="btn-group text-center">
                <button class="btn btn-sm btn-light d-flex flex-column align-items-center" id="bs-open-osm">
                    <img class="mb-1" src="static/img/brands/openstreetmap.webp" width="24" alt="OpenStreetMap logo">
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
