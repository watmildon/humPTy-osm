// Every change the user makes to the route goes through here: it is put on the
// undo stack (history.js), applied to the layers, and saved in the draft.
import { applyStopMembers, busStopData, updateBusStopsVisibility } from "./busStopsLayer.js"
import { downloadTrigger } from "./downloadTriggers.js"
import { createHistory, isEmptyEntry, resolveEntry } from "./history.js"
import { map } from "./map.js"
import { onUserEdit } from "./menu.js"
import { setEndpoints, startWay, stopWay } from "./waysEndpoint.js"
import { applyWayMembers, waysData } from "./waysLayer.js"
import { requestCalcBusRoute } from "./waysRoute.js"

const editView = document.getElementById("view-edit")
const undoBtn = editView.querySelector(".btn-undo")
const redoBtn = editView.querySelector(".btn-redo")

const isMac = /Mac|iPhone|iPad/.test(navigator.platform)

const updateButtons = () => {
    undoBtn.disabled = editHistory.undoLabel === null
    redoBtn.disabled = editHistory.redoLabel === null
    undoBtn.title = editHistory.undoLabel === null ? "Nothing to undo" : `Undo: ${editHistory.undoLabel} (${isMac ? "⌘Z" : "Ctrl+Z"})`
    redoBtn.title = editHistory.redoLabel === null ? "Nothing to redo" : `Redo: ${editHistory.redoLabel} (${isMac ? "⇧⌘Z" : "Ctrl+Y"})`
}

export const editHistory = createHistory({ onChange: () => updateButtons() })
updateButtons()

// Moves the map to a change when none of it is in view.
const showChange = (points) => {
    if (points.length === 0) return
    const view = map.getBounds()
    if (points.some((point) => view.contains(point))) return
    map.fitBounds(L.latLngBounds(points), { maxZoom: map.getZoom(), padding: [60, 60] })
}

const apply = (entry, direction, { show }) => {
    if (!waysData || !busStopData) return

    const changes = resolveEntry(entry, direction, { ways: waysData, stops: busStopData, startWay, stopWay })

    setEndpoints(changes)
    applyStopMembers(changes.stops)
    if (changes.ways.length > 0) applyWayMembers(changes.ways)
    else if (changes.stops.length > 0) updateBusStopsVisibility()
    requestCalcBusRoute()

    onUserEdit()

    // the surroundings of added ways may have to be downloaded
    for (const [id, member] of changes.ways) if (member) downloadTrigger(id)

    if (show) showChange(changes.points)
}

// A new change by the user (an entry from history.js).
export const commit = (entry) => {
    if (isEmptyEntry(entry)) return
    editHistory.push(entry)
    apply(entry, "redo", { show: false })
}

export const undo = () => {
    const entry = editHistory.undo()
    if (entry) apply(entry, "undo", { show: true })
}

export const redo = () => {
    const entry = editHistory.redo()
    if (entry) apply(entry, "redo", { show: true })
}

undoBtn.onclick = undo
redoBtn.onclick = redo

document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return
    if (editView.classList.contains("d-none") || document.querySelector(".modal.show")) return
    if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]")) return

    const key = e.key.toLowerCase()
    if (key === "z" && !e.shiftKey) undo()
    else if ((key === "z" && e.shiftKey) || (key === "y" && !e.shiftKey)) redo()
    else return

    e.preventDefault()
})
