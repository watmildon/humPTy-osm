// What the address hash asks the map to show (static/js/core/mapHash.js, page code).
import assert from "node:assert/strict"
import { test } from "node:test"

import { DEFAULT_VIEW, readMapView } from "../static/js/core/mapHash.js"

test("a hash without a map view falls back to the default view", () => {
    assert.deepEqual(readMapView(""), DEFAULT_VIEW)
    assert.deepEqual(readMapView("#relation=4748655"), DEFAULT_VIEW)
    assert.deepEqual(readMapView("#map=12"), DEFAULT_VIEW)
})

test("a normal map view is read as lat, lng, zoom", () => {
    assert.deepEqual(readMapView("#map=12/52.23200/21.00680"), [52.232, 21.0068, 12])
    assert.deepEqual(readMapView("#map=6/-33.90000/151.20000"), [-33.9, 151.2, 6])
})

test("a latitude outside +-90 falls back to the default view", () => {
    assert.deepEqual(readMapView("#map=12/91.00000/21.00000"), DEFAULT_VIEW)
    assert.deepEqual(readMapView("#map=12/-90.50000/21.00000"), DEFAULT_VIEW)
    assert.deepEqual(readMapView("#map=12/1000.00000/21.00000"), DEFAULT_VIEW)
})

test("a longitude outside +-180 falls back to the default view", () => {
    assert.deepEqual(readMapView("#map=12/52.00000/181.00000"), DEFAULT_VIEW)
    assert.deepEqual(readMapView("#map=12/52.00000/-180.50000"), DEFAULT_VIEW)
})

test("the edge values are still accepted", () => {
    assert.deepEqual(readMapView("#map=3/90.00000/180.00000"), [90, 180, 3])
    assert.deepEqual(readMapView("#map=3/-90.00000/-180.00000"), [-90, -180, 3])
})
