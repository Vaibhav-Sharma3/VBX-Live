// JTV • Copyright 2026 Ayush (F-e-n-y-x) and JTV contributors. Apache-2.0.
// Windows adaptation: selected routines only, imports changed and diagnostics removed. See licenses/CHANGES.txt.
import https from 'node:https';
export const JIO_REQUEST_TIMEOUT_MS = 15_000;
export function jioRequest(opts) {
    const u = new URL(opts.url);
    const timeoutMs = opts.timeoutMs ?? JIO_REQUEST_TIMEOUT_MS;
    return new Promise((resolve, reject)=>{
        let deadline;
        const fail = (err)=>{
            clearTimeout(deadline);
            reject(err);
        };
        const timedOut = ()=>new Error(`Jio request timed out after ${Math.round(timeoutMs / 1000)}s (${u.hostname}${u.pathname})`);
        const req = https.request({
            hostname: u.hostname,
            port: 443,
            path: u.pathname + u.search,
            method: opts.method,
            headers: opts.headers
        }, (res)=>{
            const chunks = [];
            let bytes = 0;
            res.on("data", (c)=>{
                bytes += c.length;
                if (bytes > 2097152) req.destroy(new Error("Response too large"));
                else chunks.push(c);
            });
            res.on("error", fail);
            res.on("aborted", ()=>fail(new Error(`Jio response aborted (${u.hostname}${u.pathname})`)));
            res.on("end", ()=>{
                clearTimeout(deadline);
                resolve({
                    status: res.statusCode ?? 0,
                    text: Buffer.concat(chunks).toString("utf8")
                });
            });
        });
        req.on("error", fail);
        req.setTimeout(timeoutMs, ()=>req.destroy(timedOut()));
        deadline = setTimeout(()=>{
            const err = timedOut();
            req.destroy(err);
            fail(err);
        }, timeoutMs);
        if (opts.body) req.write(opts.body);
        req.end();
    });
}
