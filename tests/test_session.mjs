// The editing session (static/js/core/session.js, page code): taking in query
// results, the user's changes, drafts, and the events the page listens to.
import assert from "node:assert/strict"
import { test } from "node:test"

import { endpointEntry, stopEntry, waysEntry } from "../static/js/core/history.js"
import { createSession } from "../static/js/core/session.js"

const latLngOf = (node) => [47.6 + node * 0.001, -122.4]
const piece = (id, nodes, member = false) => ({ id, nodes, latLngs: nodes.map(latLngOf), midpoint: latLngOf(nodes[0]), member, connectedTo: [] })
const platform = (id, member) => ({ platform: { type: "node", id, member, latLng: latLngOf(id), name: `Stop ${id}` }, stop: null })

// A result of the engine's query. Ways 1 to 3 and stops 101 and 102 are on
// the route as it is on OpenStreetMap; way 4 and stop 103 are not. Way 3 has
// a short first segment (nodes 3 to 4) and a long second one (4 to 6).
const result = ({ pieces, stops, start = "1", stop = "3", ...more } = {}) => {
    pieces ??= [piece("1", [1, 2], true), piece("2", [2, 3], true), piece("3", [3, 4, 6], true), piece("4", [6, 7])]
    const ways = Object.fromEntries(pieces.map((p) => [p.id, p]))
    return {
        ways,
        busStops: stops ?? [platform(101, true), platform(102, true), platform(103, false)],
        startWay: ways[start],
        stopWay: ways[stop],
        tags: { type: "route", route: "bus" },
        nameOrRef: "Line 5",
        relationVersion: 7,
        downloadHistory: { session: "a", history: [[1]] },
        downloadTriggers: { 4: ["cell"] },
        bounds: {},
        ...more,
    }
}

const opened = (data = result()) => {
    const session = createSession()
    const events = []
    for (const event of ["load", "clear", "edit", "route", "history"]) session.on(event, (detail) => events.push([event, detail]))
    session.open(5)
    session.load(data)
    return { session, events, names: () => events.map(([event]) => event) }
}

const choices = (session) => ({
    ways: Object.fromEntries(Object.values(session.ways).map((w) => [w.id, w.member])),
    stops: session.stops.map((c) => c.platform.member),
    start: session.startWay?.id,
    stop: session.stopWay?.id,
})

test("a new session is empty", () => {
    const session = createSession()
    assert.equal(session.relationId, null)
    assert.equal(session.ways, null)
    assert.equal(session.stops, null)
    assert.equal(session.route, null)
    assert.equal(session.edited, false)
    assert.equal(session.undoLabel, null)
    assert.equal(session.toDraft(), null)
})

test("loading a relation takes in the result as it is on OpenStreetMap", () => {
    const data = result()
    const { session, events } = opened(data)

    assert.equal(session.relationId, 5)
    assert.equal(session.ways, data.ways)
    assert.equal(session.stops, data.busStops)
    assert.equal(session.startWay, data.ways["1"])
    assert.equal(session.stopWay, data.ways["3"])
    assert.deepEqual(session.tags, { type: "route", route: "bus" })
    assert.equal(session.nameOrRef, "Line 5")
    assert.equal(session.baseVersion, 7)
    assert.deepEqual(session.downloadHistory, { session: "a", history: [[1]] })
    assert.deepEqual(session.downloadTriggers, { 4: ["cell"] })
    assert.equal(session.edited, false)

    const [event, detail] = events.at(-1)
    assert.equal(event, "load")
    assert.equal(detail.data, data)
    assert.deepEqual({ draft: detail.draft, merge: detail.merge, endpointsMoved: detail.endpointsMoved }, { draft: null, merge: false, endpointsMoved: true })
})

test("a change is applied, can be undone and redone, and is announced", () => {
    const { session, events, names } = opened()
    events.length = 0

    const changes = session.commit(waysEntry("Add way", [session.ways["4"]], true))

    assert.deepEqual(changes.ways, [["4", true]])
    assert.equal(session.ways["4"].member, true)
    assert.equal(session.edited, true)
    assert.equal(session.undoLabel, "Add way")
    assert.deepEqual(names(), ["history", "edit"])
    assert.equal(events[1][1].changes, changes)

    assert.deepEqual(session.undo().ways, [["4", false]])
    assert.equal(session.ways["4"].member, false)
    assert.equal(session.undoLabel, null)
    assert.equal(session.redoLabel, "Add way")

    assert.deepEqual(session.redo().ways, [["4", true]])
    assert.equal(session.ways["4"].member, true)

    assert.equal(session.redo(), null, "nothing more to redo")
})

test("stops and the ends of the route change the same way", () => {
    const { session } = opened()

    session.commit(stopEntry("Add stop", session.stops[2], true))
    session.commit(stopEntry("Remove stop", session.stops[0], false))
    session.commit(endpointEntry("Set end", "stop", session.stopWay, session.ways["2"]))

    assert.deepEqual(choices(session), { ways: { 1: true, 2: true, 3: true, 4: false }, stops: [false, true, true], start: "1", stop: "2" })

    session.undo()
    session.undo()
    assert.deepEqual(choices(session), { ways: { 1: true, 2: true, 3: true, 4: false }, stops: [true, true, true], start: "1", stop: "3" })
})

test("a change that changes nothing is not recorded", () => {
    const { session, events } = opened()
    events.length = 0

    assert.equal(session.commit(waysEntry("Add way", [session.ways["1"]], true)), null, "way 1 is on the route already")
    assert.equal(session.edited, false)
    assert.equal(session.undoLabel, null)
    assert.deepEqual(events, [])
})

test("more map keeps the user's choices, also where the ways are cut differently", () => {
    const { session, events } = opened()
    session.commit(waysEntry("Add way", [session.ways["4"]], true))
    session.commit(waysEntry("Remove way", [session.ways["2"]], false))
    session.commit(stopEntry("Add stop", session.stops[2], true))
    session.commit(stopEntry("Remove stop", session.stops[1], false))
    events.length = 0

    // Everything comes back as on OpenStreetMap. Way 3 is now cut at node 4,
    // way 6 is new, and there is one more stop, listed first.
    const more = result({
        pieces: [piece("1", [1, 2], true), piece("2", [2, 3], true), piece("3_1_2", [3, 4], true), piece("3_2_2", [4, 6], true), piece("4", [6, 7]), piece("6", [4, 9])],
        stops: [platform(104, false), platform(101, true), platform(102, true), platform(103, false)],
        start: "1",
        stop: "3_2_2",
        fetchMerge: true,
        relationVersion: 8,
        downloadHistory: { session: "a", history: [[1], [2]] },
    })
    session.load(more)

    assert.deepEqual(Object.fromEntries(Object.values(session.ways).map((w) => [w.id, w.member])), {
        1: true,
        2: false,
        "3_1_2": true,
        "3_2_2": true,
        4: true,
        6: false,
    })
    assert.deepEqual(session.stops.map((c) => [c.platform.id, c.platform.member]), [[104, false], [101, true], [102, false], [103, true]])

    // the start is the new object for the same way; the end moved to the
    // piece covering most of the old one
    assert.equal(session.startWay, more.ways["1"])
    assert.equal(session.stopWay.id, "3_2_2")

    assert.equal(session.baseVersion, 7, "the changes still started from version 7")
    assert.equal(session.undoLabel, "Remove stop", "what can be undone is kept")
    assert.deepEqual(session.downloadHistory.history, [[1], [2]])

    const [event, detail] = events.at(-1)
    assert.equal(event, "load")
    assert.equal(detail.merge, true)
    assert.equal(detail.endpointsMoved, true)

    // and undoing still finds the ways, by position
    session.undo()
    session.undo()
    session.undo()
    assert.equal(session.ways["2"].member, true)
})

test("more map leaves the ends alone when their ways are unchanged", () => {
    const { session, events } = opened()
    events.length = 0

    session.load(result({ fetchMerge: true }))

    assert.equal(events.at(-1)[1].endpointsMoved, false)
    assert.equal(session.startWay.id, "1")
    assert.equal(session.stopWay.id, "3")
})

test("before any change, a refresh also takes the new relation version", () => {
    const { session } = opened()
    session.load(result({ fetchMerge: true, relationVersion: 8 }))
    assert.equal(session.baseVersion, 8)
})

test("loading the relation again as on OpenStreetMap drops the changes and what could be undone", () => {
    const { session } = opened()
    session.commit(waysEntry("Add way", [session.ways["4"]], true))

    session.load(result({ relationVersion: 9 }))

    assert.equal(session.ways["4"].member, false)
    assert.equal(session.undoLabel, null)
    assert.equal(session.baseVersion, 7, "edited is only reset by clear()")
})

test("a draft holds the choices, and restores them on fresh data", () => {
    const { session } = opened()
    assert.equal(session.toDraft(), null, "nothing to keep before a change")

    session.commit(waysEntry("Remove way", [session.ways["2"]], false))
    session.commit(stopEntry("Add stop", session.stops[2], true))
    session.commit(endpointEntry("Set end", "stop", session.stopWay, session.ways["2"]))

    const { draft, history } = session.toDraft()
    assert.deepEqual(
        { ...draft, nodes: undefined },
        {
            relationId: 5,
            nameOrRef: "Line 5",
            relationVersion: 7,
            downloadHistory: { session: "a", history: [[1]] },
            ways: { 1: true, 2: false, 3: true, 4: false },
            nodes: undefined,
            stops: ["node,101", "node,102", "node,103"],
            startWay: "1",
            stopWay: "2",
        },
    )
    assert.deepEqual(Object.keys(draft.nodes).sort(), ["1", "2", "3"], "nodes of the ways in use, to find them again")
    assert.deepEqual(history.undo.map((entry) => entry.label), ["Remove way", "Add stop", "Set end"])

    // a new page: the relation is downloaded again (as a merge of the same
    // map cells) and the draft is put back on it
    const restored = createSession()
    const events = []
    restored.on("load", (detail) => events.push(detail))
    restored.open(5)
    restored.load(result({ fetchMerge: true, relationVersion: 8 }), JSON.parse(JSON.stringify({ ...draft, history })))

    assert.deepEqual(choices(restored), choices(session))
    assert.equal(restored.edited, true)
    assert.equal(restored.baseVersion, 7, "the version the draft started from, not the current one")
    assert.equal(restored.undoLabel, "Set end")
    assert.deepEqual({ merge: events[0].merge, endpointsMoved: events[0].endpointsMoved, hasDraft: events[0].draft !== null }, { merge: false, endpointsMoved: true, hasDraft: true })

    restored.undo()
    assert.equal(restored.stopWay.id, "3")
})

test("a draft whose end way is gone falls back to the end on OpenStreetMap", () => {
    const { session } = opened()
    session.commit(endpointEntry("Set end", "stop", session.stopWay, session.ways["2"]))
    const { draft } = session.toDraft()

    const restored = createSession()
    restored.open(5)
    // way 2 no longer exists
    restored.load(result({ pieces: [piece("1", [1, 2], true), piece("3", [3, 4, 6], true), piece("4", [6, 7])], fetchMerge: true }), draft)

    assert.equal(restored.stopWay.id, "3")
    assert.equal(restored.startWay.id, "1")
})

test("the calculated route is kept and announced, also when there is none", () => {
    const { session, events } = opened()
    events.length = 0
    const route = { latLngs: [], warnings: [] }

    session.setRoute(route)
    assert.equal(session.route, route)

    const error = new Error("timed out")
    session.setRoute(null, error)
    assert.equal(session.route, null)

    assert.deepEqual(events, [
        ["route", { route, error: null }],
        ["route", { route: null, error }],
    ])
})

test("closing the relation empties the session", () => {
    const { session, events, names } = opened()
    session.commit(waysEntry("Add way", [session.ways["4"]], true))
    session.setRoute({ latLngs: [] })
    events.length = 0

    session.clear()

    assert.deepEqual(
        [session.relationId, session.tags, session.ways, session.stops, session.startWay, session.stopWay, session.route, session.downloadHistory, session.downloadTriggers, session.baseVersion],
        [null, null, null, null, null, null, null, null, null, null],
    )
    assert.equal(session.edited, false)
    assert.equal(session.undoLabel, null)
    assert.equal(session.toDraft(), null)
    assert.deepEqual(names(), ["history", "clear"])

    // a change that arrives late does nothing
    assert.equal(session.undo(), null)
})

test("a listener can be removed again", () => {
    const session = createSession()
    let calls = 0
    const remove = session.on("route", () => calls++)

    session.setRoute(null)
    remove()
    session.setRoute(null)

    assert.equal(calls, 1)
})
