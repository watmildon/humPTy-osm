// Downloads more map around the ways the user adds to the route.
import { call } from "./api.js"
import { hideDownloadBar, showDownloadBar } from "./map.js"
import { session } from "./session.js"

let scheduledCells = []
let downloadingCells = []

// Requests to the worker cannot be cancelled; instead, each one remembers the
// generation it was started in, and its answer is ignored if that has passed.
let generation = 0

const minRetryInterval = 1000
const maxRetryInterval = 30000
let retryInterval = minRetryInterval

const forgetDownloads = () => {
    generation++

    scheduledCells = []
    downloadingCells = []
}

// a relation loaded as it is on OpenStreetMap starts afresh
session.on("load", ({ data }) => {
    if (!data.fetchMerge) forgetDownloads()
})

session.on("clear", forgetDownloads)

// the surroundings of added ways may have to be downloaded
session.on("edit", ({ changes }) => {
    for (const [id, member] of changes.ways) if (member) downloadTrigger(id)
})

const downloadTrigger = (id) => {
    const triggers = session.downloadTriggers
    if (triggers?.[id]) {
        const newScheduledCells = triggers[id].filter((cell) => !downloadingCells.includes(cell))
        if (newScheduledCells.length > 0) {
            scheduledCells = scheduledCells.concat(newScheduledCells)
            processDownloadTriggers()
        }
    }
}

const processDownloadTriggers = async (_retrying = false) => {
    if (_retrying) {
        if (downloadingCells.length === 0) return
    } else {
        if (downloadingCells.length > 0 || scheduledCells.length === 0) return

        downloadingCells = scheduledCells
        scheduledCells = []
    }

    showDownloadBar()

    const requestGeneration = generation

    call("query", {
        relationId: session.relationId,
        downloadHistory: session.downloadHistory,
        downloadTargets: downloadingCells,
    })
        .then((data) => {
            if (requestGeneration !== generation) {
                hideDownloadBar()
                return
            }

            retryInterval = minRetryInterval
            session.load(data)

            downloadingCells = []

            if (scheduledCells.length > 0) processDownloadTriggers()
            else hideDownloadBar()
        })
        .catch((error) => {
            if (requestGeneration !== generation) {
                hideDownloadBar()
                return
            }

            // back off: the usual cause is a rate-limited or overloaded Overpass server
            console.error(error)
            setTimeout(() => {
                processDownloadTriggers(true)
            }, retryInterval)
            retryInterval = Math.min(retryInterval * 2, maxRetryInterval)
        })
}
