// The editing session: the relation that is open, the map data loaded for it,
// what the user changed, and the route calculated from that. One object holds
// all of it. The page's modules read it and listen for its events; none of
// them keeps a part of it. No DOM.
//
// Events (session.on(event, listener)):
//
//   load     a result of the engine's query was taken in
//            { data, draft, merge, endpointsMoved }
//              data: the result; draft: the draft restored with it, or null;
//              merge: the user's choices were kept (more map, or a refresh),
//              as opposed to a relation loaded as it is on OpenStreetMap or
//              from a draft; endpointsMoved: the start or the end changed
//   clear    the relation was closed
//   edit     a change by the user was applied, undone or redone
//            { changes }   as returned by resolveEntry (history.js)
//   route    the calculated route changed
//            { route, error }   route is null when there is none; error is
//            set when the calculation failed
//   history  what can be undone or redone changed
import { createHistory, isEmptyEntry, resolveEntry } from "./history.js"
import { setStopMembers, stopMemberKeys } from "./stops.js"
import { carryOverMembership, findPiece, piecesForDraft, piecesFromDraft } from "./wayPieces.js"

export const createSession = () => {
    const listeners = new Map()

    const emit = (event, detail = {}) => {
        for (const listener of [...(listeners.get(event) ?? [])]) listener(detail)
    }

    // the relation
    let relationId = null
    let tags = null
    let nameOrRef = ""
    let baseVersion = null // the relation version the changes started from
    let edited = false

    // the map data, with the user's choices: `member` on ways and stops
    let ways = null // { id: way }
    let stops = null // [collection], see stops.js
    let startWay = null
    let stopWay = null

    // which map cells were downloaded, and which to download when a way is added
    let downloadHistory = null
    let downloadTriggers = null

    // the route calculated from the above
    let route = null

    const history = createHistory({ onChange: () => emit("history") })

    const apply = (entry, direction) => {
        if (!ways || !stops) return null

        const changes = resolveEntry(entry, direction, { ways, stops, startWay, stopWay })

        if (changes.start) startWay = changes.start
        if (changes.stop) stopWay = changes.stop

        for (const [index, member] of changes.stops) {
            const collection = stops[index]
            if (collection.platform) collection.platform.member = member
            if (collection.stop) collection.stop.member = member
        }

        for (const [id, member] of changes.ways) ways[id].member = member

        edited = true
        emit("edit", { changes })
        return changes
    }

    return {
        // Returns a function that removes the listener again.
        on(event, listener) {
            if (!listeners.has(event)) listeners.set(event, new Set())
            listeners.get(event).add(listener)
            return () => listeners.get(event).delete(listener)
        },

        get relationId() {
            return relationId
        },
        get tags() {
            return tags
        },
        get nameOrRef() {
            return nameOrRef
        },
        get baseVersion() {
            return baseVersion
        },
        get edited() {
            return edited
        },
        get ways() {
            return ways
        },
        get stops() {
            return stops
        },
        get startWay() {
            return startWay
        },
        get stopWay() {
            return stopWay
        },
        get downloadHistory() {
            return downloadHistory
        },
        get downloadTriggers() {
            return downloadTriggers
        },
        get route() {
            return route
        },

        // The relation that is being loaded. Its data follows with load().
        open(id) {
            relationId = id
        },

        // Takes in a result of the engine's query.
        //
        // With a draft (see drafts.js), the user's choices saved in it replace
        // those in data. Without one, a result that adds to what is loaded
        // (data.fetchMerge: more map, or the same map downloaded again) keeps
        // the choices made so far, and any other result is the relation as it
        // is on OpenStreetMap. Choices are carried over by position, as the
        // ways may be cut into other pieces than before (see wayPieces.js).
        load(data, draft = null) {
            const merge = Boolean(data.fetchMerge) && !draft

            if (draft) {
                edited = true
                baseVersion = draft.relationVersion ?? null
                history.load(draft.history)
            } else if (!edited) baseVersion = data.relationVersion ?? null

            // loaded as on OpenStreetMap: nothing to undo
            if (!draft && !merge) history.clear()

            nameOrRef = data.nameOrRef ?? ""
            tags = data.tags

            // The start and the end of the route. One whose piece is gone
            // moves to the new piece covering most of it.
            let endpointsMoved = true
            if (draft) {
                const savedPiece = (id) => (id ? findPiece({ id, nodes: draft.nodes?.[id] }, data.ways) : null)
                startWay = savedPiece(draft.startWay) ?? data.startWay
                stopWay = savedPiece(draft.stopWay) ?? data.stopWay
            } else if (merge) {
                const carried = (way) => (way ? (data.ways[way.id] ?? findPiece(way, data.ways)) : way)
                const before = [startWay?.id, stopWay?.id]
                startWay = carried(startWay)
                stopWay = carried(stopWay)
                endpointsMoved = before[0] !== startWay?.id || before[1] !== stopWay?.id
            } else {
                startWay = data.startWay
                stopWay = data.stopWay
            }

            // the ways
            if (draft || merge) {
                const previous = draft ? piecesFromDraft(draft) : Object.values(ways ?? {})
                ways = data.ways
                carryOverMembership(previous, ways)
            } else ways = data.ways

            // the stops
            if (draft || merge) {
                const members = draft ? draft.stops : stopMemberKeys(stops)
                stops = data.busStops
                setStopMembers(stops, members)
            } else stops = data.busStops

            downloadHistory = data.downloadHistory
            downloadTriggers = data.downloadTriggers

            emit("load", { data, draft, merge, endpointsMoved })
        },

        // Closes the relation.
        clear() {
            relationId = null
            tags = null
            nameOrRef = ""
            baseVersion = null
            edited = false
            ways = null
            stops = null
            startWay = null
            stopWay = null
            downloadHistory = null
            downloadTriggers = null
            route = null
            history.clear()

            emit("clear")
        },

        // A new change by the user (an entry from history.js). Returns what
        // changed (see resolveEntry), or null when nothing was done.
        commit(entry) {
            if (isEmptyEntry(entry)) return null
            history.push(entry)
            return apply(entry, "redo")
        },

        undo() {
            const entry = history.undo()
            return entry ? apply(entry, "undo") : null
        },

        redo() {
            const entry = history.redo()
            return entry ? apply(entry, "redo") : null
        },

        // What can be undone and redone: the labels of the changes, or null.
        get undoLabel() {
            return history.undoLabel
        },
        get redoLabel() {
            return history.redoLabel
        },

        // The result of a route calculation: the route, nothing, or an error.
        setRoute(newRoute, error = null) {
            route = newRoute
            emit("route", { route, error })
        },

        // What a draft keeps: the user's choices, not the map data. null when
        // there is nothing to keep. history: what can be undone, which a
        // draft can also do without.
        toDraft() {
            if (!edited || relationId === null || !ways) return null

            return {
                draft: {
                    relationId: relationId,
                    nameOrRef: nameOrRef,
                    relationVersion: baseVersion,
                    downloadHistory: downloadHistory,
                    ...piecesForDraft(ways, [startWay?.id, stopWay?.id]),
                    stops: stopMemberKeys(stops),
                    startWay: startWay?.id ?? null,
                    stopWay: stopWay?.id ?? null,
                },
                history: history.save(),
            }
        },
    }
}
