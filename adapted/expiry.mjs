// JTV • Copyright 2026 Ayush (F-e-n-y-x) and JTV contributors. Apache-2.0.
// Windows adaptation: selected routines only, imports changed and diagnostics removed. See licenses/CHANGES.txt.

const MARKER = "__hdnea__=";
export function extractHdneaToken(url) {
    const i = url.indexOf(MARKER);
    return i >= 0 ? url.slice(i + MARKER.length).split(/[&#]/,1)[0] : "";
}
export function extractTokenExpiryEpochSec(token) {
    const m = /exp=(\d+)/.exec(token);
    return m ? Number(m[1]) : 0;
}
