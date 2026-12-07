// Calculates the route again whenever the session changes (see core/routeQueue.js).
import { call } from "./api.js"
import { createRouteQueue } from "./core/routeQueue.js"
import { session } from "./session.js"

export const routeQueue = createRouteQueue({ session, call })
