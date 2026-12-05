// The panel over the map: loading a relation, the editor's notices and
// warnings, the summary, and uploading. The state it shows is in the session.
import { call, describeError, onEngineStatus } from "./api.js"
import { getAccessToken, login, loginAvailable } from "./auth.js"
import { listDrafts, loadDraft, removeDraft, saveDraft } from "./core/drafts.js"
import { waysEntry } from "./core/history.js"
import { describeDataAge, escapeHtml, getBusCollectionName, styleStopName } from "./core/text.js"
import { refreshMapData } from "./downloadTriggers.js"
import { showOnMap } from "./map.js"
import { showMessage } from "./messageBox.js"
import { session } from "./session.js"
import { createElementFromHTML } from "./utils.js"

const busAnimationElement = document.getElementById("bus-animation")
const loadRelationForm = document.getElementById("load-relation-form")
const loadRelationBtn = loadRelationForm.querySelector("button[type=submit]")
const relationIdInput = loadRelationForm.querySelector("input[name=relation-id]")
const relationIdElements = document.querySelectorAll(".view .relation-id")
const relationUrlElements = document.querySelectorAll(".view .relation-url")
const editBackBtn = document.querySelector("#view-edit .btn-back")
const editStartOverBtn = document.querySelector("#view-edit .btn-start-over")
const editRefreshBtn = document.querySelector("#view-edit .btn-refresh")
const editTags = document.getElementById("edit-tags")
const editWarnings = document.getElementById("edit-warnings")
const editDataAge = document.getElementById("edit-data-age")
const editDraftNotice = document.getElementById("edit-draft-notice")
const draftsElement = document.getElementById("drafts")
const draftsList = document.getElementById("drafts-list")
const engineStatus = document.getElementById("engine-status")
const editSubmitBtn = document.querySelector("#view-edit .btn-next")
const sumitBackBtn = document.querySelector("#view-submit .btn-back")
const routeSummary = document.getElementById("route-summary")
const submitUploadBtn = document.querySelector("#view-submit .btn-upload")
const submitDownloadBtn = document.querySelector("#view-submit .btn-download")

let activeView = "load"

// Unsaved changes (see drafts.js). Once the user changes something, every
// change is saved as a draft until it is uploaded or discarded. There is one
// draft: changing another relation replaces it.
let draftSaveFailed = false

// After logging in to upload, go straight back to the summary.
let resumeSubmit = false

const switchView = (name) => {
    const className = `view-${name}`

    for (const view of document.querySelectorAll(".view")) {
        if (view.id === className) view.classList.remove("d-none")
        else view.classList.add("d-none")
    }

    activeView = name
}

relationIdInput.focus()

relationIdInput.addEventListener("input", (e) => {
    const match = relationIdInput.value.match(/\d+/)
    e.target.value = match !== null ? match[0] : ""
})

loadRelationForm.addEventListener("submit", (e) => {
    e.preventDefault()
    loadRelation(Number.parseInt(relationIdInput.value), { restoreDraft: true })
})

// Loads the relation; with restoreDraft, unsaved changes to it are restored.
const loadRelation = (id, { restoreDraft }) => {
    if (loadRelationBtn.classList.contains("is-loading")) return

    const otherDraft = listDrafts().find((draft) => draft.relationId !== id)
    if (
        otherDraft &&
        !confirm(
            `You have unsaved changes to relation ${otherDraft.relationId}${otherDraft.nameOrRef ? ` (${otherDraft.nameOrRef})` : ""}. They will be discarded as soon as you change this one. Continue?`,
        )
    )
        return

    session.open(id)
    relationIdInput.value = `${id}`
    relationIdInput.disabled = true
    loadRelationBtn.classList.add("btn-secondary")
    loadRelationBtn.classList.add("is-loading")
    loadRelationBtn.innerHTML = busAnimationElement.innerHTML

    for (const relationIdElement of relationIdElements) relationIdElement.innerText = `${id}`

    for (const relationUrlElement of relationUrlElements)
        relationUrlElement.href = `https://www.openstreetmap.org/relation/${id}`

    // A draft is restored on fresh data: the same map cells are downloaded
    // again, and the saved decisions put back.
    const draft = restoreDraft ? loadDraft(id) : null
    const request = draft?.downloadHistory
        ? { relationId: id, downloadHistory: draft.downloadHistory, downloadTargets: [], reload: true }
        : { relationId: id }

    call("query", request)
        .then((data) => {
            session.load(data, draft)
        })
        .catch((error) => {
            console.error(error)
            resumeSubmit = false
            showMessage("danger", "Relation load failed", escapeHtml(describeError(error)))
        })
        .finally(() => {
            relationIdInput.disabled = false
            loadRelationBtn.classList.remove("btn-secondary")
            loadRelationBtn.classList.remove("is-loading")
            loadRelationBtn.innerHTML = "Load"
        })
}

const formatSavedAt = (savedAt) =>
    new Date(savedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })

// Every change the user makes is saved straight away.
session.on("edit", () => saveCurrentDraft())

const saveCurrentDraft = () => {
    const content = session.toDraft()
    if (!content) return

    // when there is no room for the undo history, the changes go without it
    const saved = saveDraft({ ...content.draft, history: content.history }) || saveDraft(content.draft)

    if (!saved && !draftSaveFailed)
        showDraftNotice(
            "alert-warning",
            "Your changes could not be saved in this browser (its storage is full or turned off), so they will be lost if this page is closed.",
        )
    draftSaveFailed = !saved
}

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

// Lists the drafts on the load view, so changes can be found again after a
// crash or a power cut without remembering the relation ID.
const renderDraftsList = () => {
    const drafts = listDrafts()
    draftsList.innerHTML = ""
    draftsElement.classList.toggle("d-none", drafts.length === 0)

    for (const draft of drafts) {
        const item = document.createElement("div")
        item.className = "list-group-item d-flex align-items-center p-0"

        const open = document.createElement("button")
        open.className = "btn btn-link btn-sm text-start text-decoration-none flex-grow-1 px-2 py-1"
        open.title = "Continue editing"
        const name = document.createElement("div")
        name.innerText = draft.nameOrRef ? `#${draft.relationId} · ${draft.nameOrRef}` : `#${draft.relationId}`
        const savedAt = document.createElement("div")
        savedAt.className = "text-muted"
        savedAt.innerText = `saved ${formatSavedAt(draft.savedAt)}`
        open.append(name, savedAt)
        open.onclick = () => loadRelation(draft.relationId, { restoreDraft: true })

        const discard = document.createElement("button")
        discard.className = "btn btn-sm btn-link text-danger text-decoration-none px-2"
        discard.title = "Discard these changes"
        discard.innerHTML = '<span class="ph ph-x" aria-hidden="true"></span>'
        discard.onclick = () => {
            if (!confirm(`Discard your unsaved changes to relation ${draft.relationId}?`)) return
            removeDraft(draft.relationId)
            renderDraftsList()
        }

        item.append(open, discard)
        draftsList.appendChild(item)
    }
}

renderDraftsList()

// The engine starts in a moment; this mostly shows when it could not.
onEngineStatus((status) => {
    const text = {
        starting: "Starting…",
        ready: "",
        failed: `Could not start: ${status.detail}`,
    }[status.stage]

    engineStatus.innerText = text
    engineStatus.classList.toggle("d-none", text === "")
    engineStatus.classList.toggle("text-danger", status.stage === "failed")
})

// A query result was taken in by the session (with a draft, when one was restored).
session.on("load", ({ data, draft }) => {
    processRelationTags(data)
    processDataAge(data)
    switchView("edit")

    if (draft) showRestoredNotice(draft, data.relationVersion)

    // the download history may have grown
    saveCurrentDraft()
})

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

// Takes ways off the route, except its first and last way.
const removeMembersList = (wayIds) => {
    const pieces = wayIds.filter((wayId) => wayId !== session.startWay.id && wayId !== session.stopWay.id).map((wayId) => session.ways[wayId])
    session.commit(waysEntry(pieces.length === 1 ? "Deselect unused way" : `Deselect ${pieces.length} unused ways`, pieces, false))
}

const processRouteWarnings = (data) => {
    if (activeView === "submit") switchView("edit")

    editSubmitBtn.classList.add("d-none")

    editWarnings.innerHTML = ""
    let highestSeverityLevel = 0

    for (const warning of data.warnings) {
        const severityLevel = warning.severity
        const severityText = {
            0: "LOW",
            1: "HIGH",
            10: "UNCHANGED",
        }[severityLevel]

        highestSeverityLevel = Math.max(highestSeverityLevel, severityLevel)

        if (warning.message === "Some ways are not used") {
            const child = createElementFromHTML(`
            <div class="warning warning-${severityText}">
                <div class="warning-message">${escapeHtml(warning.message)}</div>
                <div class="btn-group-vertical ms-2">
                    <button class="btn primary btn-primary">Show me</button>
                    <button class="btn secondary btn-outline-danger">Deselect all</button>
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
                removeMembersList(warning.extra)
            }

            editWarnings.appendChild(child)
        } else if (warning.message === "Some stops are far away" || warning.message === "Some stops are not reached") {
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

                if (stop)
                    if (stop.platform) showOnMap(stop.platform.latLng, 19)
                    else showOnMap(stop.stop.latLng, 19)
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

    if (highestSeverityLevel === 0) {
        editSubmitBtn.classList.remove("d-none")
        if (resumeSubmit) switchView("submit")
    }

    resumeSubmit = false
}

const unload = () => {
    switchView("load")

    session.clear()

    draftSaveFailed = false
    hideDraftNotice()
    renderDraftsList()
}

editBackBtn.onclick = unload

// Drops the changes and loads the relation again, as it is on OpenStreetMap
// now, with freshly downloaded map data.
const startOver = () => {
    if (session.relationId === null) return
    if (session.edited && !confirm("Discard your changes to this relation and load it as it is on OpenStreetMap?")) return

    const id = session.relationId
    removeDraft(id)
    unload()
    loadRelation(id, { restoreDraft: false })
}

editStartOverBtn.onclick = startOver

// Downloads the map data again (the same cells) and keeps the changes and
// what can be undone: to pick up what was changed on OpenStreetMap in the
// meantime, as after a conflict on upload.
editRefreshBtn.onclick = () => {
    const buttons = [editBackBtn, editStartOverBtn, editRefreshBtn]
    for (const button of buttons) button.disabled = true

    const defaultInnerText = editRefreshBtn.innerText
    editRefreshBtn.innerText = "Refreshing..."

    refreshMapData()
        .catch((error) => {
            console.error(error)
            showMessage("danger", "Refreshing the map data failed", escapeHtml(describeError(error)))
        })
        .finally(() => {
            editRefreshBtn.innerText = defaultInnerText
            for (const button of buttons) button.disabled = false
        })
}

editSubmitBtn.onclick = () => {
    switchView("submit")
}

const processRouteStops = (data) => {
    routeSummary.innerHTML = ""

    // the vehicle of the route, as on the map pins
    const vehicle = session.tags?.[session.tags.type]
    const stopKind = ["trolleybus", "tram"].includes(vehicle) ? vehicle : "bus"

    for (const collection of data.busStops) {
        const isPlatform = collection.platform != null
        const isStop = collection.stop != null

        routeSummary.appendChild(
            createElementFromHTML(`
        <div class="route-summary-item">
            <div class="stop-icon"><span class="ph ph-stop ph-stop-${stopKind}"></span><span class="ph ph-checkmark"></span></div>
            <div class="stop-name">${styleStopName(getBusCollectionName(collection))}</div>
            <div class="stop-info">
                ${
                    isPlatform
                        ? `<a class="stop-info-platform link-underline link-underline-opacity-0 link-underline-opacity-100-hover"
                    title="This stop has a platform"
                    href="https://www.openstreetmap.org/${encodeURIComponent(collection.platform.type)}/${encodeURIComponent(collection.platform.id)}"
                    target="_blank">P</a>`
                        : ""
                }<!--
                -->${
                    isStop
                        ? `<a class="stop-info-stop link-underline link-underline-opacity-0 link-underline-opacity-100-hover"
                    title="This stop has a stopping position"
                    href="https://www.openstreetmap.org/${encodeURIComponent(collection.stop.type)}/${encodeURIComponent(collection.stop.id)}"
                    target="_blank">S</a>`
                        : ""
                }
            </div>
        </div>`),
        )
    }

    const allItems = Array.from(routeSummary.querySelectorAll(".route-summary-item"))

    for (const [outerIndex, outerItem] of allItems.entries()) {
        outerItem.onclick = (e) => {
            e.stopPropagation()

            if (e.target.tagName === "A") return

            for (const [index, item] of allItems.entries()) {
                item.classList.toggle("route-summary-item-checked", index <= outerIndex)
            }
        }
    }
}

sumitBackBtn.onclick = () => {
    switchView("edit")
}

// A route was calculated, or could not be, or the one there was has gone
// because something changed. Only a route of what is on the screen can be
// finished and uploaded.
session.on("route", ({ route, error }) => {
    if (error) {
        console.error(error)
        processRouteWarnings({
            warnings: [{ severity: 1, message: `Route calculation failed: ${describeError(error)}`, extra: [] }],
        })
    } else if (route) {
        processRouteWarnings(route)
        processRouteStops(route)
    } else {
        if (activeView === "submit") switchView("edit")
        editSubmitBtn.classList.add("d-none")

        // the warnings shown are about the route that has gone
        for (const button of editWarnings.querySelectorAll("button")) button.disabled = true
    }
})

// Logging in leaves the page. Any changes are already saved as a draft; come
// back to the open relation, restore them and, with toSummary, return to the
// summary to upload.
export const loginAndReturn = ({ toSummary = false } = {}) => {
    if (session.relationId !== null) {
        saveCurrentDraft()
        const url = new URL(window.location.href)
        url.searchParams.set("relation", session.relationId)
        url.searchParams.set("load", "1")
        if (toSummary) url.searchParams.set("upload", "1")
        window.history.replaceState(null, "", url)
    }
    login()
}

// Uploading needs an OpenStreetMap login; everything else works without one.
export const updateUploadButton = () => {
    const label = submitUploadBtn.querySelector(".upload-label")
    if (getAccessToken()) {
        label.innerText = "Upload to OSM"
        submitUploadBtn.disabled = false
    } else if (loginAvailable()) {
        label.innerText = "Sign in to upload"
        submitUploadBtn.disabled = false
    } else {
        label.innerText = "Upload unavailable (sign-in is not configured)"
        submitUploadBtn.disabled = true
    }
}

updateUploadButton()

submitUploadBtn.onclick = () => {
    if (!getAccessToken()) {
        loginAndReturn({ toSummary: true })
        return
    }

    // no route of what is on the screen: nothing to upload
    if (!session.route) return

    submitUploadBtn.disabled = true

    const uploadRelationId = session.relationId

    call("upload_osm", {
        relationId: uploadRelationId,
        route: session.route,
        tags: session.tags,
        accessToken: getAccessToken(),
    })
        .then((data) => {
            if (!data.ok) {
                showMessage("danger", `Upload failed - ${data.error_code}`, escapeHtml(data.error_message))
                return
            }

            const changesetId = Number(data.changeset_id)
            showMessage(
                "success",
                "Upload successful",
                `The changeset <a href="https://www.openstreetmap.org/changeset/${changesetId}" target="_blank">${changesetId}</a> has been uploaded.<br><br><i>Something broke? Use <a href="https://revert.monicz.dev/?changesets=${changesetId}" target="_blank">this tool</a> to revert it.</i>`,
            )
            removeDraft(uploadRelationId)
            unload()
        })
        .catch((error) => {
            console.error(error)
            showMessage("danger", "Upload failed", escapeHtml(describeError(error)))
        })
        .finally(() => {
            submitUploadBtn.disabled = false
        })
}

submitDownloadBtn.onclick = () => {
    if (!session.route) return

    submitDownloadBtn.disabled = true

    const downloadRelationId = session.relationId

    call("download_osm_change", {
        relationId: downloadRelationId,
        route: session.route,
        tags: session.tags,
    })
        .then((osmChange) => {
            const a = document.createElement("a")
            a.href = URL.createObjectURL(new Blob([osmChange], { type: "text/xml; charset=utf-8" }))
            a.download = `humpty_${downloadRelationId}_${new Date().toISOString().replace(/:/g, "_")}.osc`
            a.click()
            URL.revokeObjectURL(a.href)
        })
        .catch((error) => {
            console.error(error)
            showMessage("danger", "Download failed", escapeHtml(describeError(error)))
        })
        .finally(() => {
            submitDownloadBtn.disabled = false
        })
}

// support ?relation=123 and &load=1 in query string
const urlParams = new URLSearchParams(window.location.search)
const urlRelation = (urlParams.get("relation") ?? "").match(/\d+/)
if (urlRelation !== null) relationIdInput.value = urlRelation[0]

// &upload=1 is set before logging in to upload; it applies to this page load only
if (urlParams.has("upload")) {
    const url = new URL(window.location.href)
    url.searchParams.delete("upload")
    window.history.replaceState(null, "", url)
}

if (urlParams.get("load") === "1" && relationIdInput.value) {
    resumeSubmit = urlParams.get("upload") === "1"
    loadRelationBtn.click()
}
