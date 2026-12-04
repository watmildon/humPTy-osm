// Not used by the engine at present.
//
// The original application is written in Python, and in two places its result
// depends on the order in which Python goes through a set of integers: which
// stop is paired with which platform when several fit equally well
// (connectedComponents in spatial.js), and the order of the ways in the query
// for the relations of split ways (buildOsmChange in relationBuilder.js). The
// engine uses ascending order in both. This reproduces the original's order,
// for when a result has to be compared with the original's exactly.

// Where CPython puts an integer in a set's hash table.
const place = (table, id) => {
    const size = table.length
    let perturb = id
    let i = id % size
    for (;;) {
        const probes = i + 9 <= size - 1 ? 9 : 0
        for (let j = i; j <= i + probes; j++) {
            if (table[j] === null) {
                table[j] = id
                return
            }
        }
        perturb = Math.floor(perturb / 32)
        i = (i * 5 + 1 + perturb) % size
    }
}

const emptyTable = (minUsed) => {
    let size = 8
    while (size <= minUsed) size *= 2
    return new Array(size).fill(null)
}

// The iteration order of a set to which the given non-negative integers were
// added one by one; with copied, that of a frozenset made from that set.
export const legacySetOrder = (ids, { copied = false } = {}) => {
    let table = emptyTable(0)
    let used = 0
    for (const id of new Set(ids)) {
        place(table, id)
        used += 1
        if (used * 5 >= (table.length - 1) * 3) {
            const old = table
            table = emptyTable(used > 50000 ? used * 2 : used * 4)
            for (const item of old) if (item !== null) place(table, item)
        }
    }

    if (copied && used * 5 >= 7 * 3) {
        const copy = emptyTable(used * 2)
        if (copy.length !== table.length) {
            for (const item of table) if (item !== null) place(copy, item)
            table = copy
        }
    }

    return table.filter((item) => item !== null)
}
