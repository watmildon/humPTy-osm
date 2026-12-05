// Which stop collections are on the route as it is on OpenStreetMap
// (assignMembers in static/js/engine/stops.js).
import assert from "node:assert/strict"
import { test } from "node:test"

import { assignMembers } from "../static/js/engine/stops.js"

const element = (type, id) => ({ type, id: String(id), member: null, name: "Hub", latLng: [47.6, -122.4] })
const relationWith = (...members) => ({ members: members.map(([type, ref, role]) => ({ type, ref, role })) })
const onRoute = (collections) => collections.map((c) => Boolean((c.platform ?? c.stop).member))

test("a collection is on the route when the relation has its platform", () => {
    const collections = [
        { platform: element("node", 1), stop: element("node", 2) },
        { platform: element("node", 3), stop: null },
        { platform: element("way", 4), stop: null },
    ]
    const marked = assignMembers(collections, relationWith(["node", 1, "platform"], ["way", 4, "platform"]))

    assert.deepEqual(onRoute(marked), [true, false, true])
    assert.equal(marked[0].stop.member, true, "the stop position that goes with the platform too")
    assert.equal(collections[0].platform.member, null, "the collections given are left as they were")
})

test("a stop position without a platform is on the route when the relation has it", () => {
    const collections = [
        { platform: null, stop: element("node", 5) },
        { platform: null, stop: element("node", 6) },
    ]
    assert.deepEqual(onRoute(assignMembers(collections, relationWith(["node", 6, "stop"]))), [false, true])
})

// A platform between two tracks: a collection with the stop position on each.
const island = () => {
    const platform = element("way", 10)
    return [
        { platform, stop: element("node", 11) },
        { platform, stop: element("node", 12) },
        { platform: element("node", 20), stop: null },
    ]
}

test("of two collections with the same platform, the one whose stop position the relation has too is on the route", () => {
    const marked = assignMembers(island(), relationWith(["node", 12, "stop"], ["way", 10, "platform"], ["node", 20, "platform"]))

    assert.deepEqual(onRoute(marked), [false, true, true])
    assert.equal(marked[1].stop.member, true)
    assert.equal(marked[0].stop.member, null)
})

test("the order of the members does not matter for that", () => {
    const marked = assignMembers(island(), relationWith(["way", 10, "platform"], ["node", 11, "stop"]))
    assert.deepEqual(onRoute(marked), [true, false, false])
})

test("when the relation has the platform alone, there is no telling which collection is meant", () => {
    assert.deepEqual(onRoute(assignMembers(island(), relationWith(["way", 10, "platform"]))), [false, false, false])
})

test("nor when it has the stop positions of both", () => {
    assert.deepEqual(onRoute(assignMembers(island(), relationWith(["way", 10, "platform"], ["node", 11, "stop"], ["node", 12, "stop"]))), [false, false, false])
})

test("two platforms with the same two stop positions: each goes with the stop position the relation has", () => {
    // every combination is a collection, as at a hub with two platforms and two tracks
    const [platformA, platformB] = [element("way", 10), element("way", 30)]
    const [east, west] = [element("node", 11), element("node", 12)]
    const collections = [platformA, platformB].flatMap((platform) => [east, west].map((stop) => ({ platform, stop })))

    const marked = assignMembers(collections, relationWith(["node", 12, "stop"], ["way", 10, "platform"]))

    assert.deepEqual(onRoute(marked), [false, true, false, false])
})
