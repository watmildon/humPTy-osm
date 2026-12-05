// Stop collections and their place on the route (static/js/core/stops.js,
// page code).
import assert from "node:assert/strict"
import { test } from "node:test"

import { isStopMember, setStopMembers, stopElement, stopKey, stopMemberKeys } from "../static/js/core/stops.js"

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

test("a pair is matched by its platform, not by its stop position", () => {
    const stops = [{ platform: platform(1, false), stop: position(2, false) }]

    setStopMembers(stops, ["node,2"])
    assert.equal(isStopMember(stops[0]), false)

    setStopMembers(stops, ["node,1"])
    assert.equal(isStopMember(stops[0]), true)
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
