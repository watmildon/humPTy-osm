// Runs the Python code inside the real Pyodide runtime (under Node) and checks
// that it produces the same results as it does under CPython. Floats are
// compared with a small tolerance: the WebAssembly math library differs from
// the native one in the last digit.
//
//   npm test
//
// Needs tests/fixtures (python tests/parity/run_port.py record) and
// tests/out/port.json (python tests/parity/run_port.py replay tests/out/port.json).

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { loadPyodide } from "pyodide"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")

const listPython = (dir) =>
    readdirSync(dir).flatMap((name) => {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) return name === "__pycache__" ? [] : listPython(path)
        return name.endsWith(".py") ? [path] : []
    })

const pyDir = join(root, "py")
const onDisk = listPython(pyDir)
    .map((p) => relative(pyDir, p).replaceAll("\\", "/"))
    .sort()
const manifest = JSON.parse(readFileSync(join(pyDir, "manifest.json"), "utf8"))
if (JSON.stringify(manifest) !== JSON.stringify(onDisk)) {
    console.error("py/manifest.json does not match the files in py/. Expected:\n" + JSON.stringify(onDisk, null, 2))
    process.exit(1)
}
console.log(`manifest ok (${manifest.length} files)`)

const expectedPath = join(root, "tests/out/port.json")
if (!existsSync(expectedPath) || !existsSync(join(root, "tests/fixtures"))) {
    console.error("Missing tests/fixtures or tests/out/port.json; see the header of this file.")
    process.exit(1)
}

const started = performance.now()
const pyodide = await loadPyodide({ stdout: () => {}, stderr: (line) => console.error(line) })
console.log(`pyodide ${pyodide.version} loaded in ${Math.round(performance.now() - started)} ms`)

const mount = (target, source) => {
    pyodide.FS.mkdirTree(dirname(target))
    pyodide.FS.writeFile(target, readFileSync(source))
}
for (const file of manifest) mount(`/app/py/${file}`, join(pyDir, file))
for (const file of ["scenarios.py", "run_port.py", "compare.py"]) mount(`/app/tests/parity/${file}`, join(root, "tests/parity", file))
for (const file of readdirSync(join(root, "tests/fixtures")))
    mount(`/app/tests/fixtures/${file}`, join(root, "tests/fixtures", file))
mount("/app/tests/out/port.json", expectedPath)

const outcome = JSON.parse(await pyodide.runPythonAsync(`
import json, sys, time
sys.path.insert(0, '/app/py')
sys.path.insert(0, '/app/tests/parity')

import net
assert net.IN_BROWSER

import run_port, scenarios
from compare import first_difference
from purelib.ttl_cache import clear_all_caches

expected = json.load(open('/app/tests/out/port.json', encoding='utf-8'))
norm = scenarios.normalize
failures = 0
report = []
for relation_id, description in scenarios.RELATIONS:
    run_port.install_transport('replay', scenarios.load_fixture(relation_id))
    clear_all_caches()
    start = time.monotonic()
    got = await run_port.run_relation(relation_id)
    elapsed = time.monotonic() - start
    want = expected[str(relation_id)]
    bad = [
        diff
        for name in sorted(set(got) | set(want))
        if (diff := first_difference(norm(name, got.get(name)), norm(name, want.get(name)), name, float_tolerance=1e-9))
    ]
    failures += len(bad)
    status = 'ok  ' if not bad else 'DIFF'
    report.append(f'{status} {relation_id} {description:28} {len(got)} steps in {elapsed:5.2f}s {bad or str()}')
json.dumps({'failures': failures, 'report': report})
`))
for (const line of outcome.report) console.log(line)
const failures = outcome.failures

if (failures) {
    console.error(`${failures} step(s) differ from the CPython results`)
    process.exit(1)
}
console.log("all results match CPython")
