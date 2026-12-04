import { call } from "./api.js"
import { hideDownloadBar, showDownloadBar } from "./map.js"
import { processFetchRelationData, relationId } from "./menu.js"

export let downloadHistoryData = null
export let downloadTriggersData = null
let scheduledCells = []
let downloadingCells = []

// Requests to the worker cannot be cancelled; instead, each one remembers the
// generation it was started in, and its answer is ignored if that has passed.
let generation = 0

const minRetryInterval = 1000
const maxRetryInterval = 30000
let retryInterval = minRetryInterval

export function processRelationDownloadTriggers(fetchData) {
    if (fetchData) {
        downloadHistoryData = fetchData.downloadHistory
        downloadTriggersData = fetchData.downloadTriggers

        if (!fetchData.fetchMerge) {
            generation++

            scheduledCells = []
            downloadingCells = []
        }
    } else {
        generation++

        downloadHistoryData = null
        downloadTriggersData = null
        scheduledCells = []
        downloadingCells = []
    }
}

export const downloadTrigger = (id) => {
    if (downloadTriggersData?.[id]) {
        const newScheduledCells = downloadTriggersData[id].filter((cell) => !downloadingCells.includes(cell))
        if (newScheduledCells.length > 0) {
            scheduledCells = scheduledCells.concat(newScheduledCells)
            processDownloadTriggers()
        }
    }
}

export const processDownloadTriggers = async (_retrying = false) => {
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
        relationId: relationId,
        downloadHistory: downloadHistoryData,
        downloadTargets: downloadingCells,
    })
        .then((data) => {
            if (requestGeneration !== generation) {
                hideDownloadBar()
                return
            }

            retryInterval = minRetryInterval
            processFetchRelationData(data)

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
