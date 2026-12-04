import { call, describeError } from "./api.js"
import { clearAntPath, processRouteAntPath } from "./antPathLayer.js"
import { busStopData } from "./busStopsLayer.js"
import { processRouteStops, processRouteWarnings, relationId, relationTags } from "./menu.js"
import { startWay, stopWay } from "./waysEndpoint.js"
import { waysData } from "./waysLayer.js"

export let routeData = null

export function requestCalcBusRoute() {
    if (!startWay || !stopWay || !waysData || !busStopData) {
        clearAntPath()
        return
    }

    const memberWayIdPrefixes = new Set()
    const ways = {}
    const busStops = []

    for (const way of Object.values(waysData)) {
        if (!way.member) continue

        ways[way.id] = way

        const prefixIndex = way.id.indexOf("_")
        if (prefixIndex > 0) {
            memberWayIdPrefixes.add(way.id.substring(0, prefixIndex))
        }
    }

    for (const way of Object.values(waysData)) {
        if (way.member) continue

        const prefixIndex = way.id.indexOf("_")
        if (prefixIndex > 0 && memberWayIdPrefixes.has(way.id.substring(0, prefixIndex))) {
            ways[way.id] = way
        }
    }

    if (startWay && !ways[startWay.id]) {
        console.warn(`Start way ${startWay.id} not found in ways`, ways)
        ways[startWay.id] = waysData[startWay.id]
    }
    if (stopWay && !ways[stopWay.id]) {
        console.warn(`Stop way ${stopWay.id} not found in ways`, ways)
        ways[stopWay.id] = waysData[stopWay.id]
    }

    for (const busStopCollection of busStopData) {
        if (busStopCollection.platform?.member || busStopCollection.stop?.member) {
            busStops.push(busStopCollection)
        }
    }

    calcBusRoute(startWay.id, stopWay.id, ways, busStops, relationTags)
}

// Only one calculation runs at a time. While one is running, the most recent
// request waits; older waiting requests are dropped.
let calcBusRouteScheduledArgs = null
let awaitingResponse = false

const processQueue = async () => {
    if (!calcBusRouteScheduledArgs || awaitingResponse) return

    const [startWay, stopWay, ways, busStops, tags] = calcBusRouteScheduledArgs
    const requestRelationId = relationId
    calcBusRouteScheduledArgs = null
    awaitingResponse = true

    try {
        const data = await call("calc_route", {
            relationId: requestRelationId,
            startWay: startWay,
            stopWay: stopWay,
            ways: ways,
            busStops: busStops,
            tags: tags,
        })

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

const calcBusRoute = (...args) => {
    calcBusRouteScheduledArgs = args
    processQueue()
}

function processRouteData(route) {
    routeData = route
}
