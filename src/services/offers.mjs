// Only dedicated offline assets are eligible. Never derive a file from a playback manifest.
export function fileOffer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw.download && typeof raw.download === 'object' ? raw.download : raw;
  const flags = [raw.isDownloadable,raw.is_downloadable,o.isDownloadable,o===raw?undefined:o.allowed,o.windowsAllowed,raw.windowsDownloadable];
  const denied = flags.some(x=>x===false || x===0 || x==='false') ||
    raw.isEntitled===false || raw.entitled===false || raw.streamingOnly===true || o.streamingOnly===true ||
    o.requiresLicense===true || o.drmProtected===true || o.isDrm===true || o.encrypted===true ||
    Boolean(o.licenseUrl || o.keyUrl || o.drm || o.keyId || o.licenseRequired || o.expiresAt && !o.urlExpiresAt);
  const platforms = o.platforms || raw.downloadPlatforms;
  if (denied || (platforms && !/\b(windows|desktop|all)\b/i.test(String(platforms)))) return {denied:true};
  const permitted = flags.slice(0,4).some(x=>x===true) || raw.windowsDownloadable===true;
  const files = Array.isArray(o.downloadQualities) ? o.downloadQualities :
    Array.isArray(o.qualities) && o!==raw ? o.qualities : [o];
  const qualities = [];
  for (const file of files) {
    if (!file || file.isDownloadable===false || file.windowsAllowed===false || file.allowed===false || file.drmProtected || file.licenseRequired || file.keyUrl || file.isDrm || file.drm || file.licenseUrl || file.encrypted || file.requiresLicense) continue;
    const href = file.downloadUrl || file.download_url || (file!==raw && file.url);
    if (!href) continue;
    let u;
    try { u = new URL(href); } catch {continue;}
    if (u.protocol!=='https:' || u.username || u.password || u.port ||
        !/(^|\.)(jio\.com|jiotv\.com|discoveryplus\.in|sonyliv\.com|zee5\.com|fancode\.com|lionsgateplay\.com|sunnxt\.com|hoichoi\.tv|chaupal\.tv|etvwin\.com)$/i.test(u.hostname)) continue;
    if (/\.(?:m3u8|mpd|ts|m4s)(?:$|\/)/i.test(u.pathname)) continue;
    const ext = String(file.fileExt || file.ext || u.pathname.match(/\.(mp4|webm|mkv)$/i)?.[1] || 'mp4').toLowerCase();
    if (!['mp4','webm','mkv'].includes(ext)) continue;
    const id = String(file.id && file!==raw && file!==o ? file.id : file.quality || 'best');
    const label = String(file.quality || (file!==raw && file.label) || (id==='best'?'Original file':id));
    const sizeBytes = Number(file.sizeBytes || file.fileSize || 0);
    if(!qualities.some(q=>q.url===u.href))qualities.push({id:qualities.some(q=>q.id===id)?id+'-'+qualities.length:id,label,url:u.href,ext,sizeBytes:Number.isSafeInteger(sizeBytes)&&sizeBytes>0?sizeBytes:0});
  }
  return permitted || qualities.length ? {permitted,qualities} : null;
}

// Keep transient links out of catalogue rows, search results and JSON responses.
export function attachOffer(target,raw) {
  const offer=fileOffer(raw);
  if(offer) Object.defineProperty(target,'fileOffer',{value:offer,enumerable:false});
  return target;
}
