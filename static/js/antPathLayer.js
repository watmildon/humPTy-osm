// The calculated route, drawn over the ways.
import { showRoute } from "./mapView.js"

export function clearAntPath() {
    showRoute(null)
}

export function processRouteAntPath(route) {
    showRoute(route.latLngs)
}
