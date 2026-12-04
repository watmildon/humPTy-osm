import { clearBusStopsPopup, showContextMenu } from "./busStopsContext.js"
import { setMapHandlers, showStops } from "./mapView.js"
import { relationTags } from "./menu.js"
import { commit } from "./edits.js"
import { stopEntry } from "./history.js"
import { getBusCollectionName } from "./utils.js"
import { waysRBush } from "./waysLayer.js"
import { requestCalcBusRoute } from "./waysRoute.js"

export let busStopData = null

// The member stops, as "type,id" of the platform (or of the stop when there
// is no platform).
export const getStopMembers = () => {
    const members = []

    for (const entry of busStopData ?? []) {
        if (entry.platform) {
            if (entry.platform.member) {
                members.push(`${entry.platform.type},${entry.platform.id}`)
            }
        } else if (entry.stop) {
            if (entry.stop.member) {
                members.push(`${entry.stop.type},${entry.stop.id}`)
            }
        }
    }

    return members
}

// savedMembers (from getStopMembers) replaces the membership in fetchData, as
// when restoring a draft. A merge keeps the membership of the loaded stops.
export function processBusStopData(fetchData, savedMembers = null) {
    if (fetchData) {
        if (savedMembers || fetchData.fetchMerge) {
            const memberSet = new Set(savedMembers ?? getStopMembers())

            busStopData = fetchData.busStops

            for (const entry of busStopData) {
                if (entry.platform) {
                    const member = memberSet.has(`${entry.platform.type},${entry.platform.id}`)

                    entry.platform.member = member

                    if (entry.stop) entry.stop.member = member
                } else if (entry.stop) {
                    const member = memberSet.has(`${entry.stop.type},${entry.stop.id}`)

                    if (entry.platform) entry.platform.member = member

                    entry.stop.member = member
                }
            }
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
    const shown = []

    if (busStopData && waysRBush)
        for (const [i, busStopCollection] of busStopData.entries()) {
            const stop = busStopCollection.platform ?? busStopCollection.stop
            if (!stop) continue

            if (!stop.member) {
                const nearby = waysRBush.search({
                    minX: stop.latLng[0],
                    minY: stop.latLng[1],
                    maxX: stop.latLng[0],
                    maxY: stop.latLng[1],
                })

                if (nearby.length === 0) continue
            }

            shown.push({ index: i, latLng: stop.latLng, member: stop.member, name: getBusCollectionName(busStopCollection) })
        }

    // the pins show the vehicle of the route: route=bus, trolleybus or tram
    showStops(shown, relationTags?.[relationTags.type])
}

setMapHandlers({
    stopClick: (i) => {
        const stop = busStopData?.[i]?.platform ?? busStopData?.[i]?.stop
        if (stop) setMemberState(i, !stop.member)
    },
    stopContextMenu: (i, latLng) => {
        const stop = busStopData?.[i]?.platform ?? busStopData?.[i]?.stop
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
