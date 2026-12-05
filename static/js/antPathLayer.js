// The calculated route, drawn over the ways.
import { showRoute } from "./mapView.js"
import { session } from "./session.js"

session.on("route", ({ route }) => showRoute(route ? route.latLngs : null))
