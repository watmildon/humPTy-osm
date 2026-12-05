// Stop collections and their place on the route (static/js/core/stops.js,
// page code).
import assert from "node:assert/strict"
import { test } from "node:test"

import { isStopMember, setStopMembers, stopElement, stopKey, stopKeys, stopMemberKeys } from "../static/js/core/stops.js"

const platform = (id, member, type = "node") => ({ type, id, member })
const position = (id, member) => ({ type: "node", id, member })

test("a collection is known by its platform, or by its stop position when there is none", () => {
    const pair = { platform: platform(1, true, "way"), stop: position(2, true) }
    const lonePlatform = { platform: platform(3, false), stop: null }
    const lonePosition = { platform: null, stop: position(4, true) }
    const empty = { platform: null, stop: null }

    assert.equal(stopElement(pair), pair.platform)
    assert.equal(stopElement(lonePosition), lonePosition.stop)
    assert.equal(stopElement(empty), null)

    assert.deepEqual([pair, lonePlatform, lonePosition, empty].map(stopKey), ["way,1", "node,3", "node,4", null])
    assert.deepEqual([pair, lonePlatform, lonePosition, empty].map(isStopMember), [true, false, true, false])
})

test("the type is part of the key: a node and a way can share a number", () => {
    const stops = [
        { platform: platform(5, true, "node"), stop: null },
        { platform: platform(5, false, "way"), stop: null },
    ]
    assert.deepEqual(stopMemberKeys(stops), ["node,5"])
})

test("the member keys are those of the collections on the route, in order", () => {
    const stops = [
        { platform: platform(1, true), stop: position(2, true) },
        { platform: platform(3, false), stop: null },
        { platform: null, stop: position(4, true) },
        { platform: null, stop: null },
    ]
    assert.deepEqual(stops.map(stopKeys), [["node,1", "node,2"], ["node,3"], ["node,4"], []])
    assert.deepEqual(stopMemberKeys(stops), ["node,1", "node,4"])
    assert.deepEqual(stopMemberKeys(null), [], "nothing loaded")
})

test("setting the members marks platform and stop position alike, and clears the rest", () => {
    const stops = [
        { platform: platform(1, false), stop: position(2, false) },
        { platform: platform(3, true), stop: position(6, true) },
        { platform: null, stop: position(4, true) },
        { platform: null, stop: null },
    ]

    setStopMembers(stops, ["node,1"])

    assert.deepEqual(stops, [
        { platform: platform(1, true), stop: position(2, true) },
        { platform: platform(3, false), stop: position(6, false) },
        { platform: null, stop: position(4, false) },
        { platform: null, stop: null },
    ])
})

test("a pair is matched by its platform or by its stop position", () => {
    const stops = [{ platform: platform(1, false), stop: position(2, false) }]

    setStopMembers(stops, ["node,2"])
    assert.equal(isStopMember(stops[0]), true)
    assert.equal(stops[0].platform.member, true)

    setStopMembers(stops, ["node,1"])
    assert.equal(isStopMember(stops[0]), true)

    setStopMembers(stops, ["node,7"])
    assert.equal(isStopMember(stops[0]), false)
    assert.equal(stops[0].stop.member, false)
})

test("a stop position on the route stays on it when a download finds its platform", () => {
    // at the edge of the downloaded map: the stop position stands alone
    const loaded = [{ platform: null, stop: position(4, true) }]
    const keys = stopMemberKeys(loaded)

    // more map: the engine pairs it with the platform across the road
    const again = [{ platform: platform(9, false, "way"), stop: position(4, false) }]
    setStopMembers(again, keys)

    assert.equal(isStopMember(again[0]), true)
    assert.equal(stopKey(again[0]), "way,9", "though it is now known by the platform")
})

test("a pair on the route is followed by its platform when the stop position goes to another", () => {
    const loaded = [{ platform: platform(1, true), stop: position(2, true) }]
    const keys = stopMemberKeys(loaded)

    const again = [
        { platform: platform(1, false), stop: null },
        { platform: platform(8, false), stop: position(2, false) },
        { platform: platform(3, false), stop: null },
    ]
    setStopMembers(again, keys)

    assert.deepEqual(again.map(isStopMember), [true, false, false])
})

test("of two platforms served from one stop position, only the one on the route is remembered", () => {
    // each platform is a collection, with the same stop position
    const loaded = [
        { platform: platform(1, true), stop: position(5, true) },
        { platform: platform(2, false), stop: position(5, false) },
    ]
    const keys = stopMemberKeys(loaded)
    assert.deepEqual(keys, ["node,1"])

    const again = [
        { platform: platform(1, false), stop: position(5, false) },
        { platform: platform(2, false), stop: position(5, false) },
    ]
    setStopMembers(again, keys)

    assert.deepEqual(again.map(isStopMember), [true, false])
    assert.deepEqual(again.map((c) => c.stop.member), [true, false])
})

test("keys from an older draft, one for each stop, still match", () => {
    // a draft saved before both keys were kept: the platform's key only
    const again = [
        { platform: platform(1, false), stop: position(2, false) },
        { platform: null, stop: position(4, false) },
    ]
    setStopMembers(again, ["node,1", "node,4"])

    assert.deepEqual(again.map(isStopMember), [true, true])
})

test("the keys taken from one list restore the same members on another", () => {
    const loaded = [
        { platform: platform(1, true), stop: null },
        { platform: platform(2, false), stop: null },
        { platform: null, stop: position(3, true) },
    ]
    // downloaded again: everything as on OpenStreetMap, in another order, with one more stop
    const again = [
        { platform: null, stop: position(3, false) },
        { platform: platform(9, true), stop: null },
        { platform: platform(2, true), stop: null },
        { platform: platform(1, false), stop: null },
    ]

    setStopMembers(again, stopMemberKeys(loaded))

    assert.deepEqual(stopMemberKeys(again), ["node,3", "node,1"])
})
