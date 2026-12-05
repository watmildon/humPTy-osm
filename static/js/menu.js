import { call, describeError, onEngineStatus } from "./api.js"
import { getAccessToken, login, loginAvailable } from "./auth.js"
import { busStopData, getStopMembers, processBusStopData } from "./busStopsLayer.js"
import { downloadHistoryData, processRelationDownloadTriggers } from "./downloadTriggers.js"
import { listDrafts, loadDraft, removeDraft, saveDraft } from "./drafts.js"
import { editHistory } from "./edits.js"
import { showOnMap } from "./map.js"
import { showMessage } from "./messageBox.js"
import { createElementFromHTML, escapeHtml, getBusCollectionName } from "./utils.js"
import { processRelationEndpointData, startWay, stopWay } from "./waysEndpoint.js"
import { getWaysForDraft, processRelationWaysData, removeMembersList, waysData } from "./waysLayer.js"
import { routeData } from "./waysRoute.js"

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

export let relationId = null
export let relationTags = null
let activeView = "load"

// Unsaved changes (see drafts.js). Once the user changes something, every
// change is saved as a draft until it is uploaded or discarded. There is one
// draft: changing another relation replaces it.
let edited = false
let relationNameOrRef = ""
let baseRelationVersion = null // the relation version the changes started from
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

    relationId = id
    relationIdInput.value = `${id}`
    relationIdInput.disabled = true
    loadRelationBtn.classList.add("btn-secondary")
    loadRelationBtn.classList.add("is-loading")
    loadRelationBtn.innerHTML = busAnimationElement.innerHTML

    for (const relationIdElement of relationIdElements) relationIdElement.innerText = `${relationId}`

    for (const relationUrlElement of relationUrlElements)
        relationUrlElement.href = `https://www.openstreetmap.org/relation/${relationId}`

    // A draft is restored on fresh data: the same map cells are downloaded
    // again, and the saved decisions put back.
    const draft = restoreDraft ? loadDraft(id) : null
    const request = draft?.downloadHistory
        ? { relationId: id, downloadHistory: draft.downloadHistory, downloadTargets: [], reload: true }
        : { relationId: id }

    call("query", request)
        .then((data) => {
            processFetchRelationData(data, draft)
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

// Called by the layers after each change the user makes.
export const onUserEdit = () => {
    edited = true
    saveCurrentDraft()
}

const saveCurrentDraft = () => {
    if (!edited || relationId === null || !waysData) return

    const draft = {
        relationId: relationId,
        nameOrRef: relationNameOrRef,
        relationVersion: baseRelationVersion,
        downloadHistory: downloadHistoryData,
        ...getWaysForDraft(),
        stops: getStopMembers(),
        startWay: startWay?.id ?? null,
        stopWay: stopWay?.id ?? null,
    }

    // when there is no room for the undo history, the changes go without it
    const saved = saveDraft({ ...draft, history: editHistory.save() }) || saveDraft(draft)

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

// With a draft, its changes replace the membership in data.
export const processFetchRelationData = (data, draft = null) => {
    if (draft) {
        edited = true
        baseRelationVersion = draft.relationVersion ?? null
        editHistory.load(draft.history)
    } else if (!edited) baseRelationVersion = data.relationVersion ?? null

    // loaded as on OpenStreetMap: nothing to undo (a reload or a download of
    // more map keeps the changes, and what can be undone)
    if (!draft && !data.fetchMerge) editHistory.clear()

    relationNameOrRef = data.nameOrRef ?? ""
    processRelationTags(data)
    processDataAge(data)
    switchView("edit")

    // order is important here
    processRelationEndpointData(data, draft)
    processRelationWaysData(data, draft)

    // order is not important here
    processRelationDownloadTriggers(data)
    processBusStopData(data, draft?.stops)

    if (draft) showRestoredNotice(draft, data.relationVersion)

    // the download history may have grown
    saveCurrentDraft()
}

// Edits are built on the downloaded data, so warn when the server is behind.
// With Postpass the objects themselves are current; only the list of which
// objects to download can be behind.
const processDataAge = (data) => {
    const timestamp = data.overpassTimestamp ? Date.parse(data.overpassTimestamp) : Number.NaN
    if (Number.isNaN(timestamp)) {
        editDataAge.classList.add("d-none")
        return
    }

    const minutes = Math.max(0, Math.round((Date.now() - timestamp) / 60000))
    const stale = minutes > 30
    const age = minutes < 120 ? `${minutes} min` : `${Math.round(minutes / 60)} hours`

    if (data.dataSource === "Postpass")
        editDataAge.innerText = stale
            ? `The Postpass index is ${age} old. Roads and stops added since then are missing. Everything shown is current OpenStreetMap data.`
            : `Postpass index: ${age} old, objects downloaded live from OpenStreetMap`
    else
        editDataAge.innerText = stale
            ? `The Overpass data is ${age} old. Recent map changes are missing, and uploading may undo or conflict with them.`
            : `Overpass data: ${age} old`
    editDataAge.classList.remove("d-none")
    editDataAge.classList.toggle("alert", stale)
    editDataAge.classList.toggle("alert-warning", stale)
    editDataAge.classList.toggle("notice-warning", stale)
    editDataAge.classList.toggle("text-muted", !stale)
}

export const processRelationTags = (data) => {
    relationTags = data.tags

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

export const processRouteWarnings = (data) => {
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
                const way = waysData[wayId]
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
                const stop = busStopData.find(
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

    processRelationEndpointData(null)
    processRelationWaysData(null)
    processRelationDownloadTriggers(null)
    processBusStopData(null)

    relationId = null
    edited = false
    editHistory.clear()
    baseRelationVersion = null
    draftSaveFailed = false
    hideDraftNotice()
    renderDraftsList()
}

editBackBtn.onclick = unload

// Drops the changes and loads the relation again, as it is on OpenStreetMap
// now, with freshly downloaded map data.
const startOver = () => {
    if (relationId === null) return
    if (edited && !confirm("Discard your changes to this relation and load it as it is on OpenStreetMap?")) return

    const id = relationId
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

    const refreshRelationId = relationId

    call("query", {
        relationId: relationId,
        downloadHistory: downloadHistoryData,
        downloadTargets: [],
        reload: true,
    })
        .then((data) => {
            // ignore the answer if the relation was closed in the meantime
            if (relationId === refreshRelationId) processFetchRelationData(data)
        })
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

const styleStopName = (name) => {
    return name.replace(/^(?:\d+)|(?:\d+)$/, (match) => {
        return match
            .split("")
            .map((d) => `<span class="digit digit-${d}">${d}</span>`)
            .join("")
    })
}

export const processRouteStops = (data) => {
    routeSummary.innerHTML = ""

    // the vehicle of the route, as on the map pins
    const vehicle = relationTags?.[relationTags.type]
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

// Logging in leaves the page. Any changes are already saved as a draft; come
// back to the open relation, restore them and, with toSummary, return to the
// summary to upload.
export const loginAndReturn = ({ toSummary = false } = {}) => {
    if (relationId !== null) {
        saveCurrentDraft()
        const url = new URL(window.location.href)
        url.searchParams.set("relation", relationId)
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

    submitUploadBtn.disabled = true

    call("upload_osm", {
        relationId: relationId,
        route: routeData,
        tags: relationTags,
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
            removeDraft(relationId)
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
    submitDownloadBtn.disabled = true

    call("download_osm_change", {
        relationId: relationId,
        route: routeData,
        tags: relationTags,
    })
        .then((osmChange) => {
            const a = document.createElement("a")
            a.href = URL.createObjectURL(new Blob([osmChange], { type: "text/xml; charset=utf-8" }))
            a.download = `humpty_${relationId}_${new Date().toISOString().replace(/:/g, "_")}.osc`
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
