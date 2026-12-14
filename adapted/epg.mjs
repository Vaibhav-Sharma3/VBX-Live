// JTV • Copyright 2026 Ayush (F-e-n-y-x) and JTV contributors. Apache-2.0.
// Windows adaptation: selected routines only, imports changed and diagnostics removed. See licenses/CHANGES.txt.
import {jio} from './constants.mjs';

const POSTER_BASE = "https://jiotv.catchup.cdn.jio.com/dare_images/shows/";
const DEFAULT_OFFSETS = [
    -2,
    -1,
    0,
    1
];
const FULL_CATCHUP_OFFSETS = [
    -7,
    -6,
    -5,
    -4,
    -3,
    -2,
    -1,
    0,
    1
];
const TTL_MS = 30 * 60 * 1000;
const cache = new Map();
export async function fetchOffset(channelId, offset) {
    try {
        const url = `https://jiotvapi.cdn.jio.com/apis/v1.3/getepg/get?offset=${offset}&channel_id=${encodeURIComponent(channelId)}&langId=6`;
        const res = await fetch(url, {
            headers: {
                "User-Agent": jio.USER_AGENT,
                appname: jio.APP_NAME,
                os: jio.OS,
                devicetype: jio.DEVICE_TYPE
            },
            redirect: "error",
            signal: AbortSignal.timeout(10_000)
        });
        if (!res.ok) return [];
        const json = await res.json();
        return (json.epg ?? []).map((o)=>({
                title: o.showname ?? "",
                description: o.description ?? "",
                startMs: Number(o.startEpoch ?? 0),
                stopMs: Number(o.endEpoch ?? 0),
                srno: o.srno != null ? String(o.srno) : undefined,
                showId: o.showId ?? undefined,
                showtime: o.showtime ?? undefined,
                catchup: !!o.isCatchupAvailable,
                poster: typeof o.episodePoster === "string" && o.episodePoster ? POSTER_BASE + o.episodePoster : undefined,
                episodeNum: Number(o.episode_num) > 0 ? Number(o.episode_num) : undefined,
                rating: typeof o.pcr === "string" && o.pcr.trim() ? o.pcr.trim() : undefined
            })).filter((p)=>p.title && p.startMs > 0 && p.stopMs > 0);
    } catch  {
        return [];
    }
}
export async function getNativeEpg(channelId, opts = {}) {
    const cacheKey = `${channelId}:${opts.fullCatchup ? "full" : "def"}`;
    const c = cache.get(cacheKey);
    if (c && Date.now() - c.at < TTL_MS) return c.programs;
    const offsets = opts.fullCatchup ? FULL_CATCHUP_OFFSETS : DEFAULT_OFFSETS;
    const parts = await Promise.all(offsets.map((o)=>fetchOffset(channelId, o)));
    const now = Date.now();
    const past = opts.fullCatchup ? now - 8 * 24 * 3600_000 : now - 52 * 3600_000;
    const future = now + 36 * 3600_000;
    const seen = new Set();
    const programs = parts.flat().filter((p)=>p.stopMs > past && p.startMs < future).filter((p)=>{
        const k = `${p.startMs}|${p.title}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    }).sort((a, b)=>a.startMs - b.startMs);
    if (cache.size > 80) cache.delete(cache.keys().next().value);
    cache.set(cacheKey, {
        at: Date.now(),
        programs
    });
    return programs;
}
