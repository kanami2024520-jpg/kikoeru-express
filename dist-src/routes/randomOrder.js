"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.randomPageIds = randomPageIds;
const MAX_CACHE_ENTRIES = 32;
const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map();
function hashSeed(str) {
    let h = 1779033703 ^ str.length;
    for (let i = 0; i < str.length; i++) {
        h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
        h = (h << 13) | (h >>> 19);
    }
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^ (h >>> 16)) >>> 0;
}
function makeRng(seed) {
    let a = seed >>> 0;
    return function rng() {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function shuffleIds(ids, seed) {
    const result = ids.slice();
    const rng = makeRng(hashSeed(String(seed)));
    for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = result[i];
        result[i] = result[j];
        result[j] = tmp;
    }
    return result;
}
function pruneCache(now) {
    for (const [key, entry] of cache) {
        if (now - entry.createdAt > CACHE_TTL_MS)
            cache.delete(key);
    }
    while (cache.size > MAX_CACHE_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined)
            break;
        cache.delete(oldest);
    }
}
async function randomPageIds({ baseQuery, seed, offset, limit, scope, }) {
    const key = `${scope}|${seed}`;
    const now = Date.now();
    let entry = cache.get(key);
    if (!entry || now - entry.createdAt > CACHE_TTL_MS) {
        const rows = await baseQuery().select('id');
        const ids = rows.map((r) => Number(r.id));
        entry = { ids: shuffleIds(ids, seed), createdAt: now };
        cache.set(key, entry);
        pruneCache(now);
    }
    else {
        cache.delete(key);
        cache.set(key, entry);
    }
    return entry.ids.slice(offset, offset + limit);
}
