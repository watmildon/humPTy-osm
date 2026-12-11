// The edit view: what the editor says about the relation that is open (its
// tags, the age of the data, unsaved changes, the warnings about the route),
// and the buttons to leave it, start over, refresh and finish.
import { describeError } from "./api.js"
import { removeDraft } from "./core/drafts.js"
import { endpointEntry, waysEntry } from "./core/history.js"
import { describeDataAge, escapeHtml, formatSavedAt } from "./core/text.js"
import { pinPlacer } from "./core/visibility.js"
import {
    ERROR_ROUTE_CANCELLED,
    SEVERITY_HIGH,
    SEVERITY_LOW,
    SEVERITY_UNCHANGED,
    WARNING_STOPS_FAR_AWAY,
    WARNING_STOPS_NOT_REACHED,
    WARNING_WAYS_AFTER_END,
    WARNING_WAYS_BEFORE_START,
    WARNING_WAYS_NOT_USED,
    WARNING_WAYS_ONLY_IN_LOOP,
} from "./engine/codes.js"
import { refreshMapData } from "./downloadTriggers.js"
import { onDraftSaveFailure, saveCurrentDraft } from "./draftSaver.js"
import { loadRelation } from "./loadView.js"
import { showOnMap } from "./map.js"
import { showMessage } from "./messageBox.js"
import { session } from "./session.js"
import { createElementFromHTML } from "./utils.js"
import { currentView, switchView, takeSubmitWish } from "./views.js"
import { routeQueue } from "./waysRoute.js"

const editBackBtn = document.querySelector("#view-edit .btn-back")
const editStartOverBtn = document.querySelector("#view-edit .btn-start-over")
const editRefreshBtn = document.querySelector("#view-edit .btn-refresh")
const editTags = document.getElementById("edit-tags")
const editWarnings = document.getElementById("edit-warnings")
const editRouteProgress = document.getElementById("edit-route-progress")
const editDataAge = document.getElementById("edit-data-age")
const editDraftNotice = document.getElementById("edit-draft-notice")
const editSubmitBtn = document.querySelector("#view-edit .btn-next")

// --- unsaved changes ---

const showDraftNotice = (alertClass, text, { discardButton = false } = {}) => {
    editDraftNotice.innerHTML = ""
    editDraftNotice.className = `small py-1 px-2 mb-2 alert ${alertClass}`

    const message = document.createElement("div")
    if (alertClass === "alert-warning") message.className = "notice-warning"
    message.innerText = text
    editDraftNotice.appendChild(message)

    if (discardButton) {
        const button = document.createElement("button")
        button.className = "btn btn-sm btn-outline-danger mt-1"
        button.innerText = "Discard my changes"
        button.onclick = () => startOver()
        editDraftNotice.appendChild(button)
    }
}

const hideDraftNotice = () => {
    editDraftNotice.innerHTML = ""
    editDraftNotice.className = "small py-1 px-2 mb-2 d-none"
}

const showRestoredNotice = (draft, currentVersion) => {
    const when = formatSavedAt(draft.savedAt)
    const changed = draft.relationVersion != null && currentVersion != null && draft.relationVersion !== currentVersion

    if (changed)
        showDraftNotice(
            "alert-warning",
            `Restored your unsaved changes from ${when}. The relation has been changed on OpenStreetMap since then (version ${draft.relationVersion} → ${currentVersion}). Uploading replaces its ways and stops with yours, so check them against the current version first.`,
            { discardButton: true },
        )
    else showDraftNotice("alert-secondary", `Restored your unsaved changes from ${when}.`, { discardButton: true })
}

onDraftSaveFailure(() =>
    showDraftNotice(
        "alert-warning",
        "Your changes could not be saved in this browser (its storage is full or turned off), so they will be lost if this page is closed.",
    ),
)

// --- the relation ---

// A query result was taken in by the session (with a draft, when one was restored).
session.on("load", ({ data, draft }) => {
    processRelationTags(data)
    processDataAge(data)
    switchView("edit")

    if (draft) showRestoredNotice(draft, data.relationVersion)

    // the download history may have grown
    saveCurrentDraft()
})

session.on("clear", hideDraftNotice)

// How old the downloaded data is, with a warning when the server is behind
// (see describeDataAge).
const processDataAge = (data) => {
    const age = describeDataAge(data, Date.now())
    if (!age) {
        editDataAge.classList.add("d-none")
        return
    }

    editDataAge.innerText = age.text
    editDataAge.classList.remove("d-none")
    editDataAge.classList.toggle("alert", age.stale)
    editDataAge.classList.toggle("alert-warning", age.stale)
    editDataAge.classList.toggle("notice-warning", age.stale)
    editDataAge.classList.toggle("text-muted", !age.stale)
}

const processRelationTags = (data) => {
    const dummyDiv = document.createElement("div")

    if (data.nameOrRef) dummyDiv.appendChild(createElementFromHTML(`<tr><td colspan="2">${escapeHtml(data.nameOrRef)}</td></tr>`))

    const interestingTags = ["fixme", "note", "from", "via", "to", "network", "operator", "roundtrip"]

    for (const tag of interestingTags)
        if (data.tags[tag])
            dummyDiv.appendChild(
                createElementFromHTML(
                    `<tr><td class="key">${tag}</td><td class="value">${escapeHtml(data.tags[tag])}</td></tr>`,
                ),
            )

    editTags.innerHTML = dummyDiv.innerHTML
}

// --- the route ---

// Takes ways off the route, except its first and last way. what: the kind of
// ways, for the undo button ("unused").
const removeMembersList = (wayIds, what) => {
    const pieces = wayIds.filter((wayId) => wayId !== session.startWay.id && wayId !== session.stopWay.id).map((wayId) => session.ways[wayId])
    session.commit(waysEntry(pieces.length === 1 ? `Deselect ${what} way` : `Deselect ${pieces.length} ${what} ways`, pieces, false))
}

const processRouteWarnings = (data) => {
    if (currentView() === "submit") switchView("edit")

    editSubmitBtn.classList.add("d-none")

    editWarnings.innerHTML = ""
    let highestSeverityLevel = 0

    for (const warning of data.warnings) {
        const severityLevel = warning.severity
        const severityText = {
            [SEVERITY_LOW]: "LOW",
            [SEVERITY_HIGH]: "HIGH",
            [SEVERITY_UNCHANGED]: "UNCHANGED",
        }[severityLevel]

        highestSeverityLevel = Math.max(highestSeverityLevel, severityLevel)

        if (warning.code === WARNING_WAYS_NOT_USED || warning.code === WARNING_WAYS_ONLY_IN_LOOP) {
            const child = createElementFromHTML(`
            <div class="warning warning-${severityText}">
                <div class="warning-message">${escapeHtml(warning.message)}</div>
                <div class="btn-group-vertical ms-2">
                    <button class="btn primary btn-primary">Show me</button>
                    <button class="btn secondary btn-outline-danger">${warning.extra.length === 1 ? "Deselect" : "Deselect all"}</button>
                </div>
            </div>`)

            child.querySelector("button.primary").onclick = () => {
                // show me
                const wayId = warning.extra[0]
                const way = session.ways[wayId]
                showOnMap(way.midpoint, 19)
            }

            child.querySelector("button.secondary").onclick = () => {
                // deselect all
                removeMembersList(warning.extra, warning.code === WARNING_WAYS_ONLY_IN_LOOP ? "looped" : "unused")
            }

            editWarnings.appendChild(child)
        } else if (warning.code === WARNING_WAYS_AFTER_END || warning.code === WARNING_WAYS_BEFORE_START) {
            // the route likely ends (or starts) in the wrong place: extra[0] is
            // where those ways lead, which can be made the end (or the start)
            const atEnd = warning.code === WARNING_WAYS_AFTER_END
            const child = createElementFromHTML(`
            <div class="warning warning-${severityText}">
                <div class="warning-message">${escapeHtml(warning.message)}</div>
                <div class="btn-group-vertical ms-2">
                    <button class="btn primary btn-primary">Show me</button>
                    <button class="btn secondary btn-outline-primary">Set <b>${atEnd ? "END" : "START"}</b> there</button>
                </div>
            </div>`)

            child.querySelector("button.primary").onclick = () => {
                // show me
                const way = session.ways[warning.extra[0]]
                if (way) showOnMap(way.midpoint, 17)
            }

            child.querySelector("button.secondary").onclick = () => {
                const way = session.ways[warning.extra[0]]
                if (!way) return
                if (atEnd) session.commit(endpointEntry("Set end", "stop", session.stopWay, way))
                else session.commit(endpointEntry("Set start", "start", session.startWay, way))
            }

            editWarnings.appendChild(child)
        } else if ((warning.code === WARNING_STOPS_FAR_AWAY || warning.code === WARNING_STOPS_NOT_REACHED) && warning.extra.length > 0) {
            const child = createElementFromHTML(`
            <div class="warning warning-${severityText}">
                <div class="warning-message">${escapeHtml(warning.message)}</div>
                <div class="btn-group-vertical ms-2">
                    <button class="btn primary btn-primary">Show me</button>
                </div>
            </div>`)

            child.querySelector("button.primary").onclick = () => {
                // show me
                const stopId = warning.extra[0]
                const stop = session.stops.find(
                    (c) => (c.platform && c.platform.id === stopId) || (c.stop && c.stop.id === stopId),
                )

                // where its pin is
                if (stop) showOnMap(pinPlacer(session.stops)(stop), 19)
            }

            editWarnings.appendChild(child)
        } else {
            editWarnings.appendChild(
                createElementFromHTML(`
            <div class="warning warning-${severityText}">
                <div class="warning-message">${escapeHtml(warning.message)}</div>
            </div>`),
            )
        }
    }

    editSubmitBtn.classList.toggle("mt-2", data.warnings.length > 0)

    // after signing in to upload: straight on to the summary, if the route allows
    const submitWanted = takeSubmitWish()

    if (highestSeverityLevel === SEVERITY_LOW) {
        editSubmitBtn.classList.remove("d-none")
        if (submitWanted) switchView("submit")
    }
}

// A calculation that takes longer than this gets a notice with a button to
// stop it. Most take a few milliseconds; one of a tangled set of ways can
// take longer than anyone would wait.
const ROUTE_PROGRESS_DELAY = 1000 // milliseconds

let routeProgressTimer = null

const showRouteProgress = (pending) => {
    clearTimeout(routeProgressTimer)
    routeProgressTimer = null
    editRouteProgress.classList.add("d-none")
    if (pending) routeProgressTimer = setTimeout(() => editRouteProgress.classList.remove("d-none"), ROUTE_PROGRESS_DELAY)
}

editRouteProgress.querySelector("button").onclick = () => routeQueue.cancel()

// A route was calculated, or could not be, or the one there was has gone
// because something changed. Only a route of what is on the screen can be
// finished and uploaded.
session.on("route", ({ route, error, pending }) => {
    showRouteProgress(pending)

    if (error?.code === ERROR_ROUTE_CANCELLED) {
        processRouteWarnings({
            warnings: [
                {
                    severity: SEVERITY_HIGH,
                    code: "calculation_cancelled",
                    message: "Route calculation was cancelled. Change the route, or undo the last change, to calculate it again.",
                    extra: [],
                },
            ],
        })
    } else if (error) {
        console.error(error)
        processRouteWarnings({
            warnings: [{ severity: SEVERITY_HIGH, code: "calculation_failed", message: `Route calculation failed: ${describeError(error)}`, extra: [] }],
        })
    } else if (route) processRouteWarnings(route)
    else {
        if (currentView() === "submit") switchView("edit")
        editSubmitBtn.classList.add("d-none")

        // the warnings shown are about the route that has gone
        for (const button of editWarnings.querySelectorAll("button")) button.disabled = true
    }
})

// --- the buttons ---

editBackBtn.onclick = () => session.clear()

// Drops the changes and loads the relation again, as it is on OpenStreetMap
// now, with freshly downloaded map data.
const startOver = () => {
    if (session.relationId === null) return
    if (session.edited && !confirm("Discard your changes to this relation and load it as it is on OpenStreetMap?")) return

    const id = session.relationId
    removeDraft(id)
    session.clear()
    loadRelation(id, { restoreDraft: false })
}

editStartOverBtn.onclick = startOver

// The refresh button turns into a spinner while the map data downloads.
const refreshTip = editRefreshBtn.dataset.tip
const showRefreshing = (busy) => {
    editRefreshBtn.querySelector(".ph").classList.toggle("d-none", busy)
    editRefreshBtn.querySelector(".spinner-border").classList.toggle("d-none", !busy)
    editRefreshBtn.dataset.tip = busy ? "Refreshing the map data…" : refreshTip
}

// Downloads the map data again (the same cells) and keeps the changes and
// what can be undone: to pick up what was changed on OpenStreetMap in the
// meantime, as after a conflict on upload.
editRefreshBtn.onclick = () => {
    const buttons = [editBackBtn, editStartOverBtn, editRefreshBtn]
    for (const button of buttons) button.disabled = true
    showRefreshing(true)

    refreshMapData()
        .catch((error) => {
            console.error(error)
            showMessage("danger", "Refreshing the map data failed", escapeHtml(describeError(error)))
        })
        .finally(() => {
            showRefreshing(false)
            for (const button of buttons) button.disabled = false
        })
}

editSubmitBtn.onclick = () => switchView("submit")
