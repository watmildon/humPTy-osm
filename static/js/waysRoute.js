import { call, describeError } from "./api.js"
import { clearAntPath, processRouteAntPath } from "./antPathLayer.js"
import { busStopData } from "./busStopsLayer.js"
import { buildCalcInput } from "./engine/calcInput.js"
import { processRouteStops, processRouteWarnings, relationId, relationTags } from "./menu.js"
import { startWay, stopWay } from "./waysEndpoint.js"
import { waysData } from "./waysLayer.js"

export let routeData = null

export function requestCalcBusRoute() {
    if (!startWay || !stopWay || !waysData || !busStopData) {
        clearAntPath()
        return
    }

    calcBusRoute(
        buildCalcInput({
            relationId: relationId,
            ways: waysData,
            busStops: busStopData,
            startWay: startWay.id,
            stopWay: stopWay.id,
            tags: relationTags,
        }),
    )
}

// Only one calculation runs at a time. While one is running, the most recent
// request waits; older waiting requests are dropped.
let scheduledInput = null
let awaitingResponse = false

const processQueue = async () => {
    if (!scheduledInput || awaitingResponse) return

    // the relation open when the calculation starts, not when it was asked for
    const requestRelationId = relationId
    const input = { ...scheduledInput, relationId: requestRelationId }
    scheduledInput = null
    awaitingResponse = true

    try {
        const data = await call("calc_route", input)

        // ignore the answer if the relation was closed or changed in the meantime
        if (relationId === requestRelationId) {
            processRouteData(data)
            processRouteAntPath(data)
            processRouteWarnings(data)
            processRouteStops(data)
        }
    } catch (error) {
        console.error(error)

        if (relationId === requestRelationId) {
            processRouteData(null)
            clearAntPath()
            processRouteWarnings({
                warnings: [{ severity: 1, message: `Route calculation failed: ${describeError(error)}`, extra: [] }],
            })
        }
    } finally {
        awaitingResponse = false
        processQueue()
    }
}

const calcBusRoute = (input) => {
    scheduledInput = input
    processQueue()
}

function processRouteData(route) {
    routeData = route
}
