// The map view from the page's address (static/js/core/mapHash.js, page code).
import assert from "node:assert/strict"
import { test } from "node:test"

import { readMapHash } from "../static/js/core/mapHash.js"

test("an address without a map view asks for none", () => {
    assert.equal(readMapHash(""), null)
    assert.equal(readMapHash("#relation=4748655"), null)
    assert.equal(readMapHash("#map=oops"), null)
})

test("a map view is latitude, longitude and zoom, in that order", () => {
    assert.deepEqual(readMapHash("#map=12/52.232/21.0068"), [52.232, 21.0068, 12])
    assert.deepEqual(readMapHash("#map=0/-33.9/-70.5"), [-33.9, -70.5, 0])
    assert.deepEqual(readMapHash("map=6/52.232/21.0068"), [52.232, 21.0068, 6])
})

test("the edges of the world are in range", () => {
    assert.deepEqual(readMapHash("#map=6/90.0/180.0"), [90, 180, 6])
    assert.deepEqual(readMapHash("#map=6/-90.0/-180.0"), [-90, -180, 6])
})

test("a latitude or longitude MapLibre cannot use is not a view", () => {
    for (const lat of ["90.1", "91.0", "100.0", "-90.1", "-100.0", "999999999.0"])
        assert.equal(readMapHash(`#map=6/${lat}/21.0068`), null, `latitude ${lat}`)

    for (const lng of ["180.1", "200.0", "-180.1", "-200.0"])
        assert.equal(readMapHash(`#map=6/52.232/${lng}`), null, `longitude ${lng}`)
})
