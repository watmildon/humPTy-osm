// The address hash: the view it names, or nothing when it names none.
import assert from "node:assert/strict"
import { test } from "node:test"

import { parseMapHash } from "../static/js/core/mapHash.js"

test("parses a plain address hash", () => {
    assert.deepEqual(parseMapHash("#map=13/52.232/21.0068"), [52.232, 21.0068, 13])
})

test("parses negative coordinates", () => {
    assert.deepEqual(parseMapHash("#map=10/-33.8688/151.2093"), [-33.8688, 151.2093, 10])
    assert.deepEqual(parseMapHash("#map=5/40.7128/-74.006"), [40.7128, -74.006, 5])
})

test("rejects coordinates MapLibre cannot place", () => {
    assert.equal(parseMapHash("#map=13/999.0/21.0068"), null)
    assert.equal(parseMapHash("#map=13/52.232/999.0"), null)
    assert.equal(parseMapHash("#map=13/-90.0001/0.0"), null)
})

test("accepts the latitude and longitude extremes", () => {
    assert.deepEqual(parseMapHash("#map=13/90.0/180.0"), [90, 180, 13])
    assert.deepEqual(parseMapHash("#map=13/-90.0/-180.0"), [-90, -180, 13])
})

test("a hash without a map view parses to nothing", () => {
    assert.equal(parseMapHash(""), null)
    assert.equal(parseMapHash("#relation=123"), null)
})
