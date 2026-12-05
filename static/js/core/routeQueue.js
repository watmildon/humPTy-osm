// Calculates the route again whenever the session changes. No DOM.
//
// Only one calculation runs at a time. While one is running, the most recent
// request waits; older waiting requests are dropped. Each request carries the
// session's revision, and the session takes the result only if nothing has
// changed since (see session.js).
//
// call(method, model) -> promise: runs an engine method (see api.js).
export const createRouteQueue = ({ session, call }) => {
    let waiting = null // { revision, input }
    let running = false

    const run = async () => {
        if (!waiting || running) return

        const { revision, input } = waiting
        waiting = null
        running = true

        try {
            session.setRoute(revision, await call("calc_route", input))
        } catch (error) {
            session.setRoute(revision, null, error)
        } finally {
            running = false
            run()
        }
    }

    const request = () => {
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
    }
}
