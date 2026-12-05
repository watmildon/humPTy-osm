// Which ways and stops are shown on the map (static/js/core/visibility.js,
// page code).
import assert from "node:assert/strict"
import { test } from "node:test"

import { STOP_NEAR_WAY_METERS, memberSegmentBoxes, visibleStops, visibleWayIds } from "../static/js/core/visibility.js"

const way = (id, member, connectedTo = [], latLngs = []) => ({ id, member, connectedTo, latLngs })
const waysOf = (...list) => Object.fromEntries(list.map((w) => [w.id, w]))

test("shown are the ways on the route and the ways connected to them", () => {
    const ways = waysOf(way("1", true, ["2"]), way("2", false, ["1", "3"]), way("3", false, ["2", "4"]), way("4", false, ["3"]))

    assert.deepEqual(visibleWayIds(ways).sort(), ["1", "2"])
})

test("each way is listed once, and nothing is shown when no way is on the route", () => {
    const ways = waysOf(way("1", true, ["2", "3"]), way("2", true, ["1", "3"]), way("3", false, ["1", "2"]))
    assert.deepEqual(visibleWayIds(ways).sort(), ["1", "2", "3"])

    assert.deepEqual(visibleWayIds(waysOf(way("1", false, ["2"]), way("2", false, ["1"]))), [])
})

test("the surroundings of the route: one box per segment of a way on it", () => {
    const ways = waysOf(
        way("1", true, [], [
            [47.0, -122.0],
            [47.001, -122.002],
            [47.003, -122.002],
        ]),
        way("2", false, [], [
            [48.0, -121.0],
            [48.1, -121.1],
        ]),
    )
    const boxes = memberSegmentBoxes(ways)
    const margin = STOP_NEAR_WAY_METERS / 111111

    assert.equal(boxes.length, 2, "two segments of way 1, none of way 2")
    // X is the latitude, Y the longitude; the corners are sorted
    assert.deepEqual(boxes[0], { minX: 47.0 - margin, minY: -122.002 - margin, maxX: 47.001 + margin, maxY: -122.0 + margin })
    assert.deepEqual(boxes[1], { minX: 47.001 - margin, minY: -122.002 - margin, maxX: 47.003 + margin, maxY: -122.002 + margin })
})

test("the margin can be set", () => {
    const ways = waysOf(way("1", true, [], [
        [10, 20],
        [10, 20],
    ]))
    const [box] = memberSegmentBoxes(ways, 111111)
    assert.deepEqual(box, { minX: 9, minY: 19, maxX: 11, maxY: 21 })
})

const collection = (name, member, latLng, { stopOnly = false } = {}) => {
    const element = { type: "node", id: name.length, name, member, latLng }
    return stopOnly ? { platform: null, stop: element } : { platform: element, stop: null }
}

test("shown are the stops on the route, and the others near it", () => {
    const stops = [
        collection("On the route, far", true, [1, 1]),
        collection("Off the route, near", false, [2, 2]),
        collection("Off the route, far", false, [3, 3]),
        collection("Stop position, near", false, [2, 2], { stopOnly: true }),
        { platform: null, stop: null },
    ]
    const asked = []
    const isNearRoute = (latLng) => {
        asked.push(latLng)
        return latLng[0] === 2
    }

    assert.deepEqual(visibleStops(stops, isNearRoute), [
        { index: 0, latLng: [1, 1], member: true, name: "On the route, far" },
        { index: 1, latLng: [2, 2], member: false, name: "Off the route, near" },
        { index: 3, latLng: [2, 2], member: false, name: "Stop position, near" },
    ])
    assert.deepEqual(asked, [[2, 2], [3, 3], [2, 2]], "a stop on the route is shown without asking")
})

test("a pair is placed and judged by its platform", () => {
    const stops = [
        {
            platform: { type: "way", id: 1, name: "Main St", member: false, latLng: [5, 5] },
            stop: { type: "node", id: 2, name: "Main Street & 1st", member: false, latLng: [9, 9] },
        },
    ]

    assert.deepEqual(visibleStops(stops, (latLng) => latLng[0] === 5), [{ index: 0, latLng: [5, 5], member: false, name: "Main Street &amp; 1st" }])
    assert.deepEqual(visibleStops(stops, (latLng) => latLng[0] === 9), [])
})
