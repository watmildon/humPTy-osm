import { updateBusStopsVisibility } from "./busStopsLayer.js"
import { commit } from "./edits.js"
import { waysEntry } from "./history.js"
import { fitToBounds } from "./map.js"
import { setMapHandlers, showWays } from "./mapView.js"
import { carryOverMembership, piecesForDraft, piecesFromDraft } from "./wayPieces.js"
import { showContextMenu, startWay, stopWay } from "./waysEndpoint.js"
import { requestCalcBusRoute } from "./waysRoute.js"

export let waysData = null
export let waysRBush = null

// What a draft keeps of the ways: { ways, nodes } (see wayPieces.js).
export const getWaysForDraft = () => piecesForDraft(waysData, [startWay?.id, stopWay?.id])

// A draft ({ ways, nodes } from getWaysForDraft) replaces the membership in
// fetchData, as when restoring it. A merge keeps the membership of the loaded
// ways. Either way it is carried over by position, as the pieces may be cut
// differently in fetchData.
export function processRelationWaysData(fetchData, draft = null) {
    if (fetchData) {
        if (draft || fetchData.fetchMerge) {
            const previous = draft ? piecesFromDraft(draft) : Object.values(waysData ?? {})
            waysData = fetchData.ways
            carryOverMembership(previous, waysData)
        } else {
            waysData = fetchData.ways
        }
    } else waysData = null

    onWaysDataChanged()

    if (waysData && (draft || !fetchData.fetchMerge)) {
        fitToBounds(fetchData.bounds)
    }
}

function createWaysRBush() {
    if (!waysData) return null

    const maxDistanceMeters = 250
    const maxDistance = maxDistanceMeters / 111111
    const segmentBoundingBoxes = []

    for (const way of Object.values(waysData)) {
        if (!way.member) continue

        for (let i = 0; i < way.latLngs.length - 1; i++) {
            const start = way.latLngs[i]
            const end = way.latLngs[i + 1]

            const bbox = {
                minX: Math.min(start[0], end[0]) - maxDistance,
                minY: Math.min(start[1], end[1]) - maxDistance,
                maxX: Math.max(start[0], end[0]) + maxDistance,
                maxY: Math.max(start[1], end[1]) + maxDistance,
            }

            segmentBoundingBoxes.push(bbox)
        }
    }

    const tree = rbush()
    tree.load(segmentBoundingBoxes)
    return tree
}

function refreshWays() {
    waysRBush = createWaysRBush()

    updateWaysVisibility()
    updateBusStopsVisibility()
}

function onWaysDataChanged() {
    refreshWays()
    requestCalcBusRoute()
}

// Sets the membership of ways ([[id, member]]) and redraws. The route is not
// recalculated; see edits.js, which calls this for every change by the user.
export const applyWayMembers = (changes) => {
    for (const [wayId, member] of changes) waysData[wayId].member = member

    refreshWays()
}

// Shown are the members of the route and the ways connected to them.
function updateWaysVisibility() {
    if (!waysData) {
        showWays([])
        return
    }

    const visibleWays = new Set()

    for (const way of Object.values(waysData)) {
        if (!way.member) continue

        // add the way itself ..
        visibleWays.add(way.id)

        // .. and all the ways it is connected to
        for (const connectedWayId of way.connectedTo) {
            visibleWays.add(connectedWayId)
        }
    }

    showWays([...visibleWays].map((wayId) => waysData[wayId]))
}

setMapHandlers({
    wayClick: (wayId) => {
        const way = waysData?.[wayId]
        if (!way || way.id === startWay.id || way.id === stopWay.id) return

        commit(waysEntry(way.member ? "Remove way" : "Add way", [way], !way.member))
    },
    wayContextMenu: (wayId, latLng) => {
        if (waysData?.[wayId]) showContextMenu(latLng, waysData[wayId])
    },
})

export const removeMembersList = (wayIds) => {
    const pieces = wayIds.filter((wayId) => wayId !== startWay.id && wayId !== stopWay.id).map((wayId) => waysData[wayId])
    commit(waysEntry(pieces.length === 1 ? "Deselect unused way" : `Deselect ${pieces.length} unused ways`, pieces, false))
}
