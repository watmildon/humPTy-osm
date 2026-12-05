// Calculates the route again whenever the session changes.
import { call } from "./api.js"
import { buildCalcInput } from "./engine/calcInput.js"
import { session } from "./session.js"

// Only one calculation runs at a time. While one is running, the most recent
// request waits; older waiting requests are dropped.
let scheduledInput = null
let awaitingResponse = false

const processQueue = async () => {
    if (!scheduledInput || awaitingResponse) return

    // the relation open when the calculation starts, not when it was asked for
    const requestRelationId = session.relationId
    const input = { ...scheduledInput, relationId: requestRelationId }
    scheduledInput = null
    awaitingResponse = true

    try {
        const route = await call("calc_route", input)

        // ignore the answer if the relation was closed or changed in the meantime
        if (session.relationId === requestRelationId) session.setRoute(route)
    } catch (error) {
        console.error(error)

        if (session.relationId === requestRelationId) session.setRoute(null, error)
    } finally {
        awaitingResponse = false
        processQueue()
    }
}

const requestCalcBusRoute = () => {
    const { startWay, stopWay, ways, stops } = session

    // nothing to calculate from
    if (!startWay || !stopWay || !ways || !stops) {
        session.setRoute(null)
        return
    }

    scheduledInput = buildCalcInput({
        relationId: session.relationId,
        ways: ways,
        busStops: stops,
        startWay: startWay.id,
        stopWay: stopWay.id,
        tags: session.tags,
    })
    processQueue()
}

session.on("load", requestCalcBusRoute)
session.on("edit", requestCalcBusRoute)
session.on("clear", requestCalcBusRoute)
