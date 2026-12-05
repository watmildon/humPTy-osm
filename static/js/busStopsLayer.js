import { clearBusStopsPopup, showContextMenu } from "./busStopsContext.js"
import { setMapHandlers, showStops } from "./mapView.js"
import { relationTags } from "./menu.js"
import { commit } from "./edits.js"
import { stopEntry } from "./core/history.js"
import { setStopMembers, stopElement, stopMemberKeys } from "./core/stops.js"
import { visibleStops } from "./core/visibility.js"
import { waysRBush } from "./waysLayer.js"
import { requestCalcBusRoute } from "./waysRoute.js"

export let busStopData = null

// The member stops, as keys (see core/stops.js).
export const getStopMembers = () => stopMemberKeys(busStopData)

// savedMembers (from getStopMembers) replaces the membership in fetchData, as
// when restoring a draft. A merge keeps the membership of the loaded stops.
export function processBusStopData(fetchData, savedMembers = null) {
    if (fetchData) {
        if (savedMembers || fetchData.fetchMerge) {
            const members = savedMembers ?? getStopMembers()

            busStopData = fetchData.busStops
            setStopMembers(busStopData, members)
        } else {
            busStopData = fetchData.busStops
        }
    } else busStopData = null

    onBusStopDataChanged()
}

function onBusStopDataChanged() {
    clearBusStopsPopup()
    updateBusStopsVisibility()
    requestCalcBusRoute()
}

// Shown are the member stops, and the others near a member way.
export function updateBusStopsVisibility() {
    const isNearRoute = (latLng) =>
        waysRBush.search({ minX: latLng[0], minY: latLng[1], maxX: latLng[0], maxY: latLng[1] }).length > 0

    const shown = busStopData && waysRBush ? visibleStops(busStopData, isNearRoute) : []

    // the pins show the vehicle of the route: route=bus, trolleybus or tram
    showStops(shown, relationTags?.[relationTags.type])
}

setMapHandlers({
    stopClick: (i) => {
        const stop = busStopData?.[i] ? stopElement(busStopData[i]) : null
        if (stop) setMemberState(i, !stop.member)
    },
    stopContextMenu: (i, latLng) => {
        const stop = busStopData?.[i] ? stopElement(busStopData[i]) : null
        if (stop) showContextMenu(latLng, stop)
    },
})

// Sets the membership of stops ([[index in busStopData, member]]). Nothing is
// redrawn or recalculated; see edits.js, which calls this for every change by
// the user.
export const applyStopMembers = (changes) => {
    for (const [i, member] of changes) {
        const entry = busStopData[i]
        if (entry.platform) entry.platform.member = member
        if (entry.stop) entry.stop.member = member
    }

    if (changes.length > 0) clearBusStopsPopup()
}

const setMemberState = (i, member) => {
    const name = busStopData[i].platform?.name || busStopData[i].stop?.name
    commit(stopEntry(`${member ? "Add" : "Remove"} stop${name ? ` ${name}` : ""}`, busStopData[i], member))
}
