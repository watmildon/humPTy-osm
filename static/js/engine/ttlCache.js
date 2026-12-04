// Minimal TTL cache for async functions. Values are cached once they resolve;
// the key is built by the caller.
export class TtlCache {
    constructor({ maxsize, ttl, now = () => performance.now() / 1000 }) {
        this.maxsize = maxsize
        this.ttl = ttl
        this.now = now
        this.entries = new Map()
    }

    async get(key, compute) {
        const now = this.now()
        const hit = this.entries.get(key)
        if (hit !== undefined && hit.expires > now) return hit.value

        const value = await compute()

        for (const [k, entry] of this.entries) if (entry.expires <= now) this.entries.delete(k)
        while (this.entries.size >= this.maxsize) this.entries.delete(this.entries.keys().next().value)
        this.entries.set(key, { expires: this.now() + this.ttl, value })
        return value
    }

    clear() {
        this.entries.clear()
    }
}
