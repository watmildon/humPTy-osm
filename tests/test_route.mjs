// Routing, members, warnings and the osmChange document, on a tiny made-up
// map (see support/world.mjs): from loading the relation to the change file.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createEngine } from "../static/js/engine/engine.js"
import { angleBetweenWays, searchRoute, selectBest } from "../static/js/engine/route.js"
import { parseXml } from "../static/js/engine/xml.js"
import { calcInput } from "./parity/scenarios.mjs"
import { ROUTE_TAGS, makeWorld } from "./support/world.mjs"

// A street running east along nodes 1-6, 100 m or so apart, with a side street
// north from node 4 and another one south from node 3.
//
//             8
//             |
//   1 - 2 - 3 - 4 - 5 - 6
//           |
//           7
const LAT = 47.605
const LON = -122.335
const STEP = 0.0012
const at = (east, north = 0) => [LAT + north * STEP, LON + east * STEP]

const NODES = {
    1: at(0),
    2: at(1),
    3: at(2),
    4: at(3),
    5: at(4),
    6: at(5),
    7: at(2, -1),
    8: at(3, 1),
    // platforms, south of the street: on the right when travelling east
    101: at(1, -0.1),
    102: at(4, -0.1),
    103: at(5, -0.1),
}
const PLATFORM = (name) => ({ highway: "bus_stop", public_transport: "platform", name })
const STOPS = { 101: PLATFORM("First"), 102: PLATFORM("Second"), 103: PLATFORM("Third") }
const ROAD = { highway: "residential" }

const street = (overrides = {}) => ({
    nodes: NODES,
    nodeTags: STOPS,
    ways: {
        10: { nodes: [1, 2, 3], tags: ROAD },
        11: { nodes: [3, 4], tags: ROAD },
        12: { nodes: [4, 5, 6], tags: ROAD },
        13: { nodes: [3, 7], tags: ROAD },
        14: { nodes: [4, 8], tags: ROAD },
    },
    relations: {
        1: {
            tags: ROUTE_TAGS,
            members: [
                ["node", 101, "platform_entry_only"],
                ["node", 102, "platform"],
                ["node", 103, "platform_exit_only"],
                ["way", 10, ""],
                ["way", 11, ""],
                ["way", 12, ""],
            ],
        },
    },
    ...overrides,
})

const load = async (definition) => {
    const world = makeWorld(definition)
    const engine = createEngine({ transport: world.transport })
    const query = await engine.call("query", { relationId: 1 })
    return { world, engine, query }
}

const wayIds = (route) => route.ways.map((w) => w.way.id)
const memberList = (route) => route.members.map((m) => `${m.type}/${m.id}:${m.role}`)
const messages = (route) => route.warnings.map((w) => w.message)

test("loading cuts ways at intersections and finds the members", async () => {
    const { query } = await load(street())

    assert.deepEqual(Object.keys(query.ways).sort(), ["10", "11", "12", "13", "14"])
    assert.deepEqual(
        Object.values(query.ways)
            .filter((way) => way.member)
            .map((way) => way.id),
        ["10", "11", "12"],
    )
    assert.deepEqual([...query.ways["11"].connectedTo].sort(), ["10", "12", "13", "14"])
    assert.deepEqual(query.ways["10"].latLngs, [NODES[1], NODES[2], NODES[3]])
    assert.ok(Math.abs(query.ways["11"].length - 90) < 5, String(query.ways["11"].length))

    assert.equal(query.startWay.id, "10")
    assert.equal(query.stopWay.id, "12")
    assert.equal(query.fetchMerge, false)
    assert.equal(query.nameOrRef, "Bus 1")
    assert.equal(query.relationVersion, 3)
    assert.equal(query.dataSource, "Overpass")

    assert.equal(query.busStops.length, 3)
    assert.ok(query.busStops.every((c) => c.platform.member && c.stop === null))
    // everything is inside the downloaded area
    assert.deepEqual(query.downloadTriggers, {})
})

test("a route along the street", async () => {
    const { engine, query } = await load(street())
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    assert.ok(route.ways.every((w) => !w.reversed_latLngs))
    assert.deepEqual(route.latLngs, [NODES[1], NODES[2], NODES[3], NODES[4], NODES[5], NODES[6]])
    assert.deepEqual(
        route.busStops.map((c) => c.platform.name),
        ["First", "Second", "Third"],
    )
    assert.deepEqual(memberList(route), [
        "node/101:platform_entry_only",
        "node/102:platform",
        "node/103:platform_exit_only",
        "way/10:",
        "way/11:",
        "way/12:",
    ])
    // nothing to do: this is what the relation already has
    assert.deepEqual(route.warnings, [{ severity: 10, code: "unchanged", message: "The route is unchanged", extra: [] }])
})

// ---------- searching somewhere else, and stopping the search ----------

// The page searches in another worker: what goes there and comes back is copied.
const searchElsewhere = (input) => structuredClone(searchRoute(...Object.values(structuredClone(input))))

test("a search that runs elsewhere gives the same route", async () => {
    const definition = street()
    const { engine, query } = await load(definition)
    const elsewhere = createEngine({ transport: makeWorld(definition).transport, routeSearch: async (input) => searchElsewhere(input) })

    const here = await engine.call("calc_route", calcInput(1, query))
    const there = await elsewhere.call("calc_route", calcInput(1, query))

    assert.deepEqual(there, here)
})

test("a route calculation can be stopped while it searches", async () => {
    const definition = street()
    const { query } = await load(definition)
    let searching
    const started = new Promise((resolve) => (searching = resolve))
    // a search that never ends, other than by being stopped
    const routeSearch = (_input, signal) =>
        new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("stopped")))
            searching()
        })
    const engine = createEngine({ transport: makeWorld(definition).transport, routeSearch })
    const controller = new AbortController()

    const answer = engine.dispatch("calc_route", calcInput(1, query), { signal: controller.signal })
    await started
    controller.abort()

    assert.deepEqual(await answer, { ok: false, error: { status: 499, detail: "Route calculation was cancelled", code: "route_cancelled" } })
})

test("a route calculation that was stopped before it searched does not search", async () => {
    const definition = street()
    const { query } = await load(definition)
    let searches = 0
    const engine = createEngine({ transport: makeWorld(definition).transport, routeSearch: () => searches++ })
    const controller = new AbortController()
    controller.abort()

    const answer = await engine.dispatch("calc_route", calcInput(1, query), { signal: controller.signal })

    assert.equal(answer.error?.code, "route_cancelled")
    assert.equal(searches, 0)
})

test("a search that fails is reported as it is, not as stopped", async () => {
    const definition = street()
    const { query } = await load(definition)
    const engine = createEngine({
        transport: makeWorld(definition).transport,
        routeSearch: async () => {
            throw new Error("The route search could not be started")
        },
    })

    await assert.rejects(engine.call("calc_route", calcInput(1, query), { signal: new AbortController().signal }), /could not be started/)
})

test("ways drawn against the direction of travel are used in reverse", async () => {
    const definition = street()
    definition.ways[11] = { nodes: [4, 3], tags: ROAD }
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    assert.deepEqual(
        route.ways.map((w) => w.reversed_latLngs),
        [false, true, false],
    )
    assert.deepEqual(route.latLngs, [NODES[1], NODES[2], NODES[3], NODES[4], NODES[5], NODES[6]])
})

test("a one-way street against the route stops it", async () => {
    const definition = street()
    definition.ways[11] = { nodes: [4, 3], tags: { ...ROAD, oneway: "yes" } }
    const { engine, query } = await load(definition)
    assert.equal(query.ways["11"].oneway, true)
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10"])
    // blocking problems first
    assert.deepEqual(messages(route), [
        "Some ways are not used",
        "The stop point is not reached",
        "Some stops are not reached",
        "The route has less than 2 stops",
        "Some stops are far away",
    ])
    assert.deepEqual(
        route.warnings.map((w) => w.severity),
        [1, 1, 1, 1, 0],
    )
    assert.deepEqual([...route.warnings[0].extra].sort(), ["11", "12"])
    assert.deepEqual([...route.warnings[2].extra].sort(), ["102", "103"])
    assert.deepEqual([...route.warnings[4].extra].sort(), ["102", "103"])
})

test("a member way off the route is reported", async () => {
    const definition = street()
    definition.relations[1].members.splice(4, 0, ["way", 13, ""])
    const { engine, query } = await load(definition)
    assert.equal(query.stopWay.id, "12")
    const route = await engine.call("calc_route", calcInput(1, query))

    // a dead end without a turning circle cannot be part of the route
    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    assert.deepEqual(messages(route), ["Some ways are not used"])
    assert.deepEqual(route.warnings[0], { severity: 1, code: "ways_not_used", message: "Some ways are not used", extra: ["13"] })
})

// The relation's way members in another order, as when a way is added at the
// end of the list instead of in its place.
const reordered = (wayIds) => {
    const definition = street()
    const members = definition.relations[1].members.filter(([type]) => type !== "way")
    definition.relations[1].members = [...members, ...wayIds.map((id) => ["way", id, ""])]
    return definition
}

test("ways that go on past a misplaced end are said to, and not listed as unused", async () => {
    // the last way of the list is the middle one, so the route ends there
    const { engine, query } = await load(reordered([10, 12, 11]))
    assert.equal(query.stopWay.id, "11")
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11"])
    const codes = route.warnings.map((w) => w.code)
    assert.ok(!codes.includes("ways_not_used"), "Deselect all would take them off the route")
    assert.deepEqual(route.warnings[0], { severity: 1, code: "ways_after_end", message: "Some ways go on past the end", extra: ["12"] })

    // at the end it suggests, the route takes every way
    const fixed = await engine.call("calc_route", calcInput(1, query, { stopWay: "12" }))
    assert.deepEqual(wayIds(fixed), ["10", "11", "12"])
    assert.ok(!fixed.warnings.some((w) => w.code.startsWith("ways_")))
})

test("ways that lead up to a misplaced start are said to", async () => {
    const { engine, query } = await load(reordered([11, 10, 12]))
    assert.equal(query.startWay.id, "11")
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["11", "12"])
    assert.ok(!route.warnings.some((w) => w.code === "ways_not_used"))
    assert.deepEqual(route.warnings[0], { severity: 1, code: "ways_before_start", message: "Some ways come before the start", extra: ["10"] })
})

test("an unused way at a route that ends at a dead end is only unused", async () => {
    // as in "a member way off the route is reported", with the side street at the end
    const definition = street()
    definition.relations[1].members.push(["way", 14, ""])
    const { engine, query } = await load(definition)
    assert.equal(query.stopWay.id, "14")
    const route = await engine.call("calc_route", calcInput(1, query, { stopWay: "12" }))

    // the route ends where the street does: the side street, a dead end too,
    // is a wrong way, not where the route goes on
    assert.deepEqual(
        route.warnings.filter((w) => w.code.startsWith("ways_")).map((w) => [w.code, w.extra]),
        [["ways_not_used", ["14"]]],
    )
})

// A street east along nodes 1-4 that is divided between 2 and 3: 11 is the
// eastbound carriageway, 15 the westbound one, by way of node 9 to the north.
// The relation has both, as when a road is split into two and both halves stay.
const divided = (north) => ({
    nodes: { 1: at(0), 2: at(1), 3: at(2), 4: at(3), 9: at(1.5, north), 101: at(0.5, -0.1), 102: at(2.5, -0.1) },
    nodeTags: { 101: PLATFORM("First"), 102: PLATFORM("Second") },
    ways: {
        10: { nodes: [1, 2], tags: ROAD },
        11: { nodes: [2, 3], tags: { ...ROAD, oneway: "yes" } },
        15: { nodes: [3, 9, 2], tags: { ...ROAD, oneway: "yes" } },
        12: { nodes: [3, 4], tags: ROAD },
    },
    relations: {
        1: {
            tags: ROUTE_TAGS,
            members: [
                ["node", 101, "platform"],
                ["node", 102, "platform"],
                ["way", 10, ""],
                ["way", 11, ""],
                ["way", 15, ""],
                ["way", 12, ""],
            ],
        },
    },
})

test("a way that the route only takes in by going round a loop is reported, as low when the loop is short", async () => {
    const { engine, query } = await load(divided(0.5))
    const route = await engine.call("calc_route", calcInput(1, query))

    // round the divided part and along it again, to take in the other carriageway
    assert.deepEqual(wayIds(route), ["10", "11", "15", "11", "12"])
    assert.deepEqual(route.warnings[0], { severity: 0, code: "ways_only_in_loop", message: "Some ways are only used in a loop", extra: ["15"] })

    // without it, no loop
    const fixed = await engine.call("calc_route", calcInput(1, query, { deselect: new Set(["15"]) }))
    assert.deepEqual(wayIds(fixed), ["10", "11", "12"])
    assert.ok(!fixed.warnings.some((w) => w.code === "ways_only_in_loop"))
})

test("a long loop to take in a way is a high warning", async () => {
    const { engine, query } = await load(divided(3))
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.deepEqual(wayIds(route), ["10", "11", "15", "11", "12"])
    const warning = route.warnings.find((w) => w.code === "ways_only_in_loop")
    assert.equal(warning.severity, 1)
    assert.deepEqual(warning.extra, ["15"])
})

test("a stop the route does not pass is reported", async () => {
    const definition = street()
    definition.nodes[104] = at(3, 2)
    definition.nodeTags = { ...STOPS, 104: PLATFORM("Far Away") }
    definition.relations[1].members.unshift(["node", 104, "platform"])
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query))

    assert.equal(query.busStops.length, 4)
    assert.deepEqual(wayIds(route), ["10", "11", "12"])
    // it is still a member, placed at the nearest way, and flagged
    assert.ok(messages(route).includes("Some stops are far away"), messages(route).join())
    assert.deepEqual(route.warnings.find((w) => w.message === "Some stops are far away").extra, ["104"])
})

test("existing roles are kept where they fit, and new members get the standard ones", async () => {
    const definition = street()
    definition.relations[1].members = [
        ["node", 101, "platform"],
        ["node", 102, "platform_on_demand"],
        ["way", 10, "forward"],
        ["way", 11, "hail_and_ride"],
        ["way", 12, ""],
    ]
    const { engine, query } = await load(definition)
    // the user adds the third stop
    const input = calcInput(1, {
        ...query,
        busStops: query.busStops.map((c) => ({ platform: { ...c.platform, member: true }, stop: c.stop })),
    })
    const route = await engine.call("calc_route", input)

    assert.deepEqual(memberList(route), [
        "node/101:platform_entry_only",
        "node/102:platform_on_demand",
        "node/103:platform_exit_only",
        "way/10:",
        "way/11:hail_and_ride",
        "way/12:",
    ])
    assert.deepEqual(messages(route), [])
})

// The same street as one long way 20, cut by the side streets into three pieces.
const longWay = () => {
    const definition = street()
    definition.ways = {
        20: { nodes: [1, 2, 3, 4, 5, 6], tags: { ...ROAD, name: "Long & <Winding>" } },
        13: { nodes: [3, 7], tags: ROAD },
        14: { nodes: [4, 8], tags: ROAD },
        // continues east from the end of way 20
        21: { nodes: [6, 9], tags: ROAD },
    }
    definition.nodes[9] = at(6)
    definition.relations = {
        1: { tags: ROUTE_TAGS, members: [["node", 101, "platform"], ["node", 102, "platform"], ["node", 103, "platform"], ["way", 20, ""]] },
        // other relations with way 20: in both directions, and one that has nothing else
        2: { tags: { type: "route", route: "bicycle" }, members: [["way", 20, "forward"], ["way", 21, "forward"]] },
        3: { tags: { type: "route", route: "hiking" }, members: [["way", 21, ""], ["way", 20, ""], ["node", 101, ""]] },
        4: { tags: { type: "street" }, members: [["way", 20, "street"]] },
    }
    return definition
}

test("a way used whole is one member, whatever it is cut into", async () => {
    const { engine, query } = await load(longWay())
    assert.deepEqual(Object.keys(query.ways).sort(), ["13", "14", "20_1_3", "20_2_3", "20_3_3", "21"])
    // a single way gives no hint of the direction: the user picks the end
    assert.equal(query.startWay.id, "20_1_3")
    assert.equal(query.stopWay.id, "20_1_3")

    const route = await engine.call("calc_route", calcInput(1, query, { stopWay: "20_3_3" }))
    assert.deepEqual(wayIds(route), ["20_1_3", "20_2_3", "20_3_3"])
    assert.deepEqual(memberList(route), ["node/101:platform_entry_only", "node/102:platform", "node/103:platform_exit_only", "way/20:"])

    const osc = await engine.call("download_osm_change", { relationId: 1, route, tags: query.tags })
    const change = parseXml(osc, { forceList: ["way", "relation", "member"] }).osmChange
    assert.deepEqual(change.create, {})
    assert.equal(change.modify.way, undefined)
    assert.deepEqual(
        change.modify.relation.map((r) => r["@id"]),
        ["1"],
    )
})

test("using part of a way splits it, in every relation it belongs to", async () => {
    const { world, engine, query } = await load(longWay())

    // the route now ends at the first side street
    const input = calcInput(1, query, { deselect: new Set(["20_2_3", "20_3_3"]), stopWay: "20_1_3" })
    assert.deepEqual(Object.keys(input.ways).sort(), ["20_1_3", "20_2_3", "20_3_3"])
    const route = await engine.call("calc_route", input)

    assert.deepEqual(wayIds(route), ["20_1_3"])
    assert.deepEqual(
        route.extraWaysToUpdate.map((way) => way.id),
        ["20_2_3", "20_3_3"],
    )
    assert.deepEqual(memberList(route).slice(-1), ["way/20_1_3:"])

    const osc = await engine.call("download_osm_change", { relationId: 1, route, tags: query.tags })
    const change = parseXml(osc, { forceList: ["way", "relation", "member", "nd", "tag"] }).osmChange
    const refs = (way) => way.nd.map((nd) => nd["@ref"])
    const members = (relation) => relation.member.map((m) => `${m["@type"]}/${m["@ref"]}:${m["@role"]}`)

    // the first piece keeps the id, the others are new ways with the same tags
    assert.equal(change.modify.way.length, 1)
    assert.equal(change.modify.way[0]["@id"], "20")
    assert.equal(change.modify.way[0]["@version"], "2")
    assert.deepEqual(refs(change.modify.way[0]), ["1", "2", "3"])
    assert.deepEqual(
        change.create.way.map((way) => [way["@id"], refs(way), way["@version"]]),
        [
            ["-1", ["3", "4"], undefined],
            ["-2", ["4", "5", "6"], undefined],
        ],
    )
    for (const way of [...change.create.way, ...change.modify.way]) {
        assert.deepEqual(way.tag, [
            { "@k": "highway", "@v": "residential" },
            { "@k": "name", "@v": "Long & <Winding>" },
        ])
        assert.ok(!("@changeset" in way) && !("@user" in way) && !("@timestamp" in way))
    }

    const relations = new Map(change.modify.relation.map((r) => [r["@id"], r]))
    // relation 4 has no other member: it is left alone (it keeps the piece with the id)
    assert.deepEqual([...relations.keys()].sort(), ["1", "2", "3"])
    assert.deepEqual(members(relations.get("1")), ["node/101:platform_entry_only", "node/102:platform", "node/103:platform_exit_only", "way/20:"])
    // in the order of travel: towards way 21, and coming from it
    assert.deepEqual(members(relations.get("2")), ["way/20:forward", "way/-1:forward", "way/-2:forward", "way/21:forward"])
    assert.deepEqual(members(relations.get("3")), ["way/21:", "way/-2:", "way/-1:", "way/20:", "node/101:"])
    assert.equal(relations.get("2")["@version"], "3")

    // The query for those relations lists the split way.
    const parentsQuery = world.requests.map((r) => new URLSearchParams(r.body ?? "").get("data")).find((q) => q?.startsWith("[out:xml]"))
    assert.ok(parentsQuery.includes("way(20);(rel(bw);.r;)->.r;"), parentsQuery)

    // Building the change again gives the same document.
    assert.equal(await engine.call("download_osm_change", { relationId: 1, route, tags: query.tags }), osc)
})

test("a split way that changed on OpenStreetMap is a conflict", async () => {
    const definition = longWay()
    const { world, engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query, { deselect: new Set(["20_2_3", "20_3_3"]), stopWay: "20_1_3" }))

    // someone else splits the way in the meantime: way 20 is now just the first piece
    definition.ways[20].nodes = [1, 2, 3]
    engine.clearCaches()
    const result = await engine.dispatch("download_osm_change", { relationId: 1, route, tags: query.tags })
    assert.equal(result.error.status, 409)
    assert.ok(result.error.detail.includes("Way 20 was modified"), result.error.detail)
    assert.ok(world.requests.length > 0)
})

test("a split way that got a node on OpenStreetMap is a conflict, wherever the node is", async () => {
    for (const nodes of [
        [1, 2, 3, 4, 90, 5, 6], // in a piece the route does not use
        [1, 90, 2, 3, 4, 5, 6], // in the piece it uses
        [1, 2, 3, 4, 5, 6, 90], // at the end
        [1, 2, 3, 4, 5], // and one that lost a node
    ]) {
        const definition = longWay()
        definition.nodes[90] = at(3.5, 0.2)
        const { engine, query } = await load(definition)
        const route = await engine.call("calc_route", calcInput(1, query, { deselect: new Set(["20_2_3", "20_3_3"]), stopWay: "20_1_3" }))

        definition.ways[20].nodes = nodes
        definition.ways[20].version = 3
        engine.clearCaches()
        const { error } = await engine.dispatch("download_osm_change", { relationId: 1, route, tags: query.tags })

        assert.equal(error?.code, "way_conflict", nodes.join())
        assert.equal(error.status, 409)
        assert.deepEqual(error.element, { type: "way", id: 20 })
    }
})

test("a split way whose tags changed on OpenStreetMap is split with its new tags", async () => {
    const definition = longWay()
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query, { deselect: new Set(["20_2_3", "20_3_3"]), stopWay: "20_1_3" }))

    definition.ways[20].tags = { ...ROAD, name: "Renamed", maxspeed: "30" }
    definition.ways[20].version = 3
    engine.clearCaches()
    const osc = await engine.call("download_osm_change", { relationId: 1, route, tags: query.tags })
    const change = parseXml(osc, { forceList: ["way", "relation", "member", "nd", "tag"] }).osmChange

    assert.equal(change.modify.way[0]["@version"], "3")
    for (const way of [...change.modify.way, ...change.create.way])
        assert.deepEqual(way.tag, [
            { "@k": "highway", "@v": "residential" },
            { "@k": "name", "@v": "Renamed" },
            { "@k": "maxspeed", "@v": "30" },
        ])
})

test("a relation that changed on OpenStreetMap since it was loaded is a conflict", async () => {
    const definition = street()
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query))
    const change = { relationId: 1, route, tags: query.tags, relationVersion: query.relationVersion }

    // as loaded: fine
    assert.match(await engine.call("download_osm_change", change), /<relation id="1"[^>]* version="3"/)

    // someone else adds a member
    definition.relations[1].members.push(["way", 13, ""])
    definition.relations[1].version = 4
    engine.clearCaches()

    for (const method of ["download_osm_change", "upload_osm"]) {
        const { error } = await engine.dispatch(method, { ...change, accessToken: "token" })
        assert.equal(error?.code, "relation_conflict", method)
        assert.equal(error.status, 409)
        assert.deepEqual(error.element, { type: "relation", id: 1 })
        assert.ok(error.detail.includes("Relation 1 was modified") && error.detail.includes("version 3, now 4"), error.detail)
        assert.ok(!error.detail.includes("Refresh map data"), error.detail)
    }

    // without a version to compare with, the relation is taken as it is now
    assert.match(await engine.call("download_osm_change", { relationId: 1, route, tags: query.tags }), /<relation id="1"[^>]* version="4"/)
})

test("incomplete pieces of a split way are refused", async () => {
    const { engine, query } = await load(longWay())
    const route = await engine.call("calc_route", calcInput(1, query, { deselect: new Set(["20_2_3", "20_3_3"]), stopWay: "20_1_3" }))
    route.extraWaysToUpdate = route.extraWaysToUpdate.slice(0, 1)
    const result = await engine.dispatch("download_osm_change", { relationId: 1, route, tags: query.tags })
    assert.equal(result.error.status, 400)
    assert.ok(result.error.detail.startsWith("Split ways are not complete"), result.error.detail)
})

test("a roundtrip starts and ends at the same stop", async () => {
    // a square block: 1 - 2 - 3 - 4 - back to 1, one-way
    const corners = { 1: at(0), 2: at(1), 3: at(1, 1), 4: at(0, 1), 101: at(0.5, -0.1), 102: at(1.1, 0.5) }
    const oneway = { ...ROAD, oneway: "yes" }
    const { engine, query } = await load({
        nodes: corners,
        nodeTags: { 101: PLATFORM("South"), 102: PLATFORM("East") },
        ways: {
            10: { nodes: [1, 2], tags: oneway },
            11: { nodes: [2, 3], tags: oneway },
            12: { nodes: [3, 4], tags: oneway },
            13: { nodes: [4, 1], tags: oneway },
        },
        relations: {
            1: {
                tags: { ...ROUTE_TAGS, roundtrip: "yes" },
                members: [["node", 101, "platform"], ["node", 102, "platform"], ["way", 10, ""], ["way", 11, ""], ["way", 12, ""], ["way", 13, ""]],
            },
        },
    })
    const route = await engine.call("calc_route", { ...calcInput(1, query), stopWay: "13" })

    assert.deepEqual(wayIds(route), ["10", "11", "12", "13"])
    assert.deepEqual(route.latLngs[0], route.latLngs.at(-1))
    // the last stop is also listed first, and no stop is entry or exit only
    assert.deepEqual(memberList(route).slice(0, 3), ["node/102:platform", "node/101:platform", "node/102:platform"])
    assert.ok(!messages(route).includes("The route is not a valid roundtrip"))
})

test("a turning circle lets the route turn around", async () => {
    // out along the street to a turning circle at node 3, and back
    const { engine, query } = await load({
        nodes: { 1: at(0), 2: at(1), 3: at(2), 101: at(1.5, -0.1), 102: at(0.5, 0.1) },
        nodeTags: { 3: { highway: "turning_circle" }, 101: PLATFORM("Out"), 102: PLATFORM("Back") },
        ways: { 10: { nodes: [1, 2], tags: ROAD }, 11: { nodes: [2, 3], tags: ROAD } },
        relations: { 1: { tags: ROUTE_TAGS, members: [["node", 101, "platform"], ["node", 102, "platform"], ["way", 10, ""], ["way", 11, ""]] } },
    })
    assert.equal(query.ways["11"].turn_in_place_end, true)
    const route = await engine.call("calc_route", { ...calcInput(1, query), startWay: "10", stopWay: "10" })

    // way 11 is driven to its end and back, and listed once
    assert.deepEqual(wayIds(route), ["10", "11", "10"])
    assert.deepEqual(
        route.ways.map((w) => w.reversed_latLngs),
        [false, false, true],
    )
    assert.deepEqual(memberList(route).slice(-3), ["way/10:", "way/11:", "way/10:"])
    // each platform is passed on its own side of the street
    assert.deepEqual(
        route.busStops.map((c) => c.platform.name),
        ["Out", "Back"],
    )
})

test("choosing between two paths", () => {
    const path = (overrides) => ({ path: [1], visitedStops: new Map(), stopsCount: 0, almostStopsCount: 0, length: 100, completeLength: 100, angleSum: 0, ...overrides })
    const base = path({})

    // covering more of the ways wins, whatever else
    const moreComplete = path({ completeLength: 150, length: 400, angleSum: 300 })
    assert.equal(selectBest(base, moreComplete), moreComplete)
    assert.equal(selectBest(moreComplete, base), moreComplete)

    // then more stops on the side of travel, then more stops at all
    const moreStops = path({ stopsCount: 1 })
    assert.equal(selectBest(base, moreStops), moreStops)
    const almost = path({ almostStopsCount: 1 })
    assert.equal(selectBest(base, almost), almost)
    assert.equal(selectBest(almost, moreStops), moreStops)

    // then the shorter path, then the straighter one; the first one on a tie
    const shorter = path({ length: 90 })
    assert.equal(selectBest(base, shorter), shorter)
    const straighter = path({ angleSum: -5 })
    assert.equal(selectBest(base, straighter), straighter)
    assert.equal(selectBest(base, path({})), base)
    assert.equal(selectBest(base, path({ length: 100.05 })), base)

    // passing a stop on the correct side is worth a detour, but not any detour
    const wrongSide = path({ almostStopsCount: 1 })
    assert.equal(selectBest(wrongSide, path({ stopsCount: 1, length: 900 })).stopsCount, 1)
    assert.equal(selectBest(wrongSide, path({ stopsCount: 1, length: 1200 })), wrongSide)
})

test("the angle between two connected ways", () => {
    const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.5, `${actual} != ${expected}`)
    close(angleBetweenWays([at(0), at(1)], [at(1), at(2)]), 180) // straight on
    close(angleBetweenWays([at(0), at(1)], [at(1), at(1, 1)]), 90) // a turn
    close(angleBetweenWays([at(0), at(1)], [at(2), at(1)]), 180) // straight on, the other way drawn in reverse
    assert.throws(() => angleBetweenWays([at(0), at(1)], [at(5), at(6)]))
})

test("every warning says which one it is, apart from the English text", async () => {
    // as in "a one-way street against the route stops it"
    const definition = street()
    definition.ways[11] = { nodes: [4, 3], tags: { ...ROAD, oneway: "yes" } }
    const blocked = await load(definition)
    const route = await blocked.engine.call("calc_route", calcInput(1, blocked.query))

    assert.deepEqual(
        route.warnings.map((w) => w.code),
        ["ways_not_used", "end_not_reached", "stops_not_reached", "too_few_stops", "stops_far_away"],
    )

    // the relation as it is on OpenStreetMap
    const { engine, query } = await load(street())
    const unchanged = await engine.call("calc_route", calcInput(1, query))
    assert.deepEqual(
        unchanged.warnings.map((w) => w.code),
        ["unchanged"],
    )

    for (const warning of [...route.warnings, ...unchanged.warnings]) assert.deepEqual(Object.keys(warning).sort(), ["code", "extra", "message", "severity"])
})

test("a conflict says which error it is, and does not name the page's buttons", async () => {
    const definition = longWay()
    const { engine, query } = await load(definition)
    const route = await engine.call("calc_route", calcInput(1, query, { deselect: new Set(["20_2_3", "20_3_3"]), stopWay: "20_1_3" }))

    definition.ways[20].nodes = [1, 2, 3]
    engine.clearCaches()
    const { error } = await engine.dispatch("download_osm_change", { relationId: 1, route, tags: query.tags })

    assert.equal(error.code, "way_conflict")
    assert.equal(error.status, 409)
    assert.ok(!error.detail.includes("Refresh map data"), error.detail)
})
