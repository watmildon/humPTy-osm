// The calculated route, drawn over the ways.
import { showRoute } from "./mapView.js"
import { session } from "./session.js"

// While a new route is being calculated the old line stays, so that it does
// not flicker with every change.
session.on("route", ({ route, pending }) => {
    if (route) showRoute(route.latLngs)
    else if (!pending) showRoute(null)
})
