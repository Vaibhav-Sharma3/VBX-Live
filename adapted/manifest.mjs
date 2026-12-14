// JTV • Copyright 2026 Ayush (F-e-n-y-x) and JTV contributors. Apache-2.0.
// Windows adaptation: selected routines only, imports changed and diagnostics removed. See licenses/CHANGES.txt.

function capVariants(lines, maxHeight) {
    const heightOf = (tag)=>{
        const m = /RESOLUTION=\d+x(\d+)/i.exec(tag);
        return m ? Number(m[1]) : 0;
    };
    let anyKept = false;
    for(let i = 0; i < lines.length; i++){
        if (lines[i].trim().startsWith("#EXT-X-STREAM-INF")) {
            const h = heightOf(lines[i]);
            if (!h || h <= maxHeight) {
                anyKept = true;
                break;
            }
        }
    }
    let smallest = Infinity;
    if (!anyKept) {
        for (const l of lines)if (l.trim().startsWith("#EXT-X-STREAM-INF")) smallest = Math.min(smallest, heightOf(l) || Infinity);
    }
    const out = [];
    for(let i = 0; i < lines.length; i++){
        const t = lines[i].trim();
        if (t.startsWith("#EXT-X-STREAM-INF")) {
            const h = heightOf(lines[i]);
            const keep = anyKept ? !h || h <= maxHeight : h === smallest;
            const uri = i + 1 < lines.length ? lines[i + 1] : "";
            if (keep) {
                out.push(lines[i]);
                if (uri) out.push(uri);
            }
            i++;
            continue;
        }
        if (t.startsWith("#EXT-X-I-FRAME-STREAM-INF")) {
            const h = heightOf(lines[i]);
            if (h && h > maxHeight) continue;
            out.push(lines[i]);
            continue;
        }
        out.push(lines[i]);
    }
    return out;
}
export function rewriteManifest(body, contentType, requestedUrl, segPrefix, maxHeight) {
    const ct = contentType.toLowerCase();
    const isMpd = ct.includes("dash+xml") || body.trimStart().startsWith("<");
    const isHls = ct.includes("mpegurl") || body.trimStart().startsWith("#EXTM3U");
    const baseDir = new URL(".", requestedUrl).href.replaceAll('&','&amp;');
    const proxyPrefix = segPrefix;
    if (isMpd) {
        const root=body.split(/<Period\b/i,1)[0];
        const hasRoot=/<BaseURL\b/i.test(root);
        const abs=(v)=>new URL(v.trim().replaceAll('&amp;','&'),requestedUrl).href.replaceAll('&','&amp;');
        if(hasRoot) return root.replace(/<BaseURL\b([^>]*)>([^<]+)<\/BaseURL>/gi,(_,attrs,v)=>'<BaseURL'+attrs+'>'+abs(v)+'</BaseURL>')+body.slice(root.length);
        return body.replace(/(<MPD\b[^>]*>)/i, tag=>tag+'<BaseURL>'+baseDir+'</BaseURL>');
    }
    if (isHls) {
        const abs = (u)=>{
            try {
                return new URL(u, requestedUrl).toString();
            } catch  {
                return u;
            }
        };
        const wrap = (u)=>/^data:/i.test(u)?u:proxyPrefix + encodeURIComponent(abs(u));
        const lines = maxHeight && maxHeight > 0 ? capVariants(body.split("\n"), maxHeight) : body.split("\n");
        return lines.map((line)=>{
            const t = line.trim();
            if (t === "") return line;
            if (t.startsWith("#")) {
                return line.replace(/URI="([^"]+)"/g, (_m, u)=>`URI="${wrap(u)}"`);
            }
            return wrap(t);
        }).join("\n");
    }
    return null;
}
