// A map= address with a coordinate off the globe (static/js/core/mapHash.js).
import assert from "node:assert/strict"
import { test } from "node:test"

import { DEFAULT_VIEW, readMapHash } from "../static/js/core/mapHash.js"

test("a map= address with a place on the globe is used", () => {
    assert.deepEqual(readMapHash("#map=12/52.2297/21.0122"), { lat: 52.2297, lng: 21.0122, zoom: 12 })
    assert.deepEqual(readMapHash("#map=3/-33.8688/151.2093"), { lat: -33.8688, lng: 151.2093, zoom: 3 })
    assert.deepEqual(readMapHash("#map=19/90.0000/180.0000"), { lat: 90, lng: 180, zoom: 19 })
    assert.deepEqual(readMapHash("#map=0/-90.0000/-180.0000"), { lat: -90, lng: -180, zoom: 0 })
})

test("an address without a map= place asks for the default view", () => {
    assert.deepEqual(readMapHash(""), null)
    assert.deepEqual(readMapHash("#map=12"), null)
    assert.deepEqual(readMapHash("#something-else"), null)
})

test("a latitude past the pole or a longitude past the date line is not used", () => {
    // Each of these used to reach MapLibre and stop the page.
    assert.deepEqual(readMapHash("#map=12/95.0000/21.0122"), null)
    assert.deepEqual(readMapHash("#map=12/-91.0000/21.0122"), null)
    assert.deepEqual(readMapHash("#map=12/52.2297/180.5000"), null)
    assert.deepEqual(readMapHash("#map=12/52.2297/-200.0000"), null)
    assert.deepEqual(readMapHash("#map=99/52.2297/21.0122"), null)
})

test("the default view is a place on the globe", () => {
    assert.ok(Math.abs(DEFAULT_VIEW.lat) <= 90)
    assert.ok(Math.abs(DEFAULT_VIEW.lng) <= 180)
})
