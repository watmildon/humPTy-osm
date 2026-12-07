// Calculates the route again whenever the session changes. No DOM.
//
// Only one calculation runs at a time. A calculation can take very long, so
// one that is no longer wanted is stopped: when the session changes while it
// runs, and when the user gives up on it (cancel()). The most recent request
// waits until the running one has ended; older waiting requests are dropped.
// Each request carries the session's revision, and the session takes the
// result only if nothing has changed since (see session.js).
//
// call(method, model, { signal }) -> promise: runs an engine method (see
// api.js). Aborting the signal makes a running calculation fail.
export const createRouteQueue = ({ session, call }) => {
    let waiting = null // { revision, input }
    let running = false
    let controller = null // of the running calculation

    const run = async () => {
        if (!waiting || running) return

        const { revision, input } = waiting
        waiting = null
        running = true
        controller = new AbortController()

        try {
            session.setRoute(revision, await call("calc_route", input, { signal: controller.signal }))
        } catch (error) {
            session.setRoute(revision, null, error)
        } finally {
            running = false
            controller = null
            run()
        }
    }

    const request = () => {
        // what is being calculated is of the session before the change
        controller?.abort()

        const input = session.calcInput()

        if (!input) {
            // nothing to calculate from: there is no route, and none is coming
            waiting = null
            session.setRoute(session.revision, null)
            return
        }

        waiting = { revision: session.revision, input }
        run()
    }

    session.on("load", request)
    session.on("edit", request)
    session.on("clear", request)

    return {
        // true while a calculation is running or waiting to
        get busy() {
            return running || waiting !== null
        },

        // Stops the running calculation. The session is told that it failed
        // (ERROR_ROUTE_CANCELLED); the next change calculates again.
        cancel() {
            controller?.abort()
        },
    }
}
