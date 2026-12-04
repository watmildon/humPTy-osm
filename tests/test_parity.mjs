// Real routes, with recorded network traffic, compared step by step with
// stored results: tests/out/reference.json (this engine, at a known-good
// state).
//
// The recordings are not in the repository (they are OpenStreetMap data, and
// large). Without them these tests are skipped. See tests/parity/run.mjs.
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { createEngine } from "../static/js/engine/engine.js"
import { RELATIONS, ROOT, firstDifference, haveFixtures, loadFixture, normalize, replayTransport, runRelation } from "./parity/scenarios.mjs"

const references = ["reference.json"].map((name) => join(ROOT, "tests/out", name)).filter(existsSync)
const skip = !haveFixtures() ? "no recorded fixtures in tests/fixtures" : references.length === 0 ? "no reference results in tests/out" : false

// the math library may differ in the last digit from one platform to the next
const FLOAT_TOLERANCE = 1e-9

for (const [relationId, description] of RELATIONS) {
    test(`relation ${relationId} (${description})`, { skip }, async () => {
        const engine = createEngine({ transport: replayTransport(loadFixture(relationId)) })
        const { results } = await runRelation(engine, relationId)
        assert.ok(!("error" in results.query), JSON.stringify(results.query))

        for (const path of references) {
            const expected = JSON.parse(readFileSync(path, "utf8"))[relationId]
            assert.deepEqual(Object.keys(results).sort(), Object.keys(expected).sort())
            for (const name of Object.keys(expected)) {
                const difference = firstDifference(normalize(name, results[name]), normalize(name, expected[name]), name, FLOAT_TOLERANCE)
                assert.equal(difference, null, `${name} differs from ${path}`)
            }
        }
    })
}
