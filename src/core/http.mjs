import https from 'node:https';
import zlib from 'node:zlib';

export const DEFAULT_TIMEOUT_MS = 18_000;
const MAX_BODY_BYTES = 12 * 1024 * 1024; // 12 MB cap for large catalog pages

const jioHttpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 24,
  maxFreeSockets: 8
});

export function closeHttpAgents() {
  try {
    jioHttpsAgent.destroy();
  } catch {}
}

/**
 * Redacts sensitive tokens, phone numbers, or cookies from error/log text.
 */
export function redactSecrets(text) {
  if (!text) return '';
  return String(text)
    .replace(/(ssoToken|authToken|accessToken|refreshToken|__hdnea__|hdnea|otp|mobile|crmid|uniqueId|Cookie)["'\s:=]+[^\s"'&,;}{]+/gi, '$1=[REDACTED]')
    .replace(/\b(?:\+?91)?[6-9]\d{9}\b/g, '[PHONE]');
}

/**
 * Performs an HTTPS request to Jio services with gzip decompression and bounded body size.
 */
export function jioRequest(opts) {
  const u = new URL(opts.url);
  if (u.protocol !== 'https:') {
    return Promise.reject(new Error('Only HTTPS requests are permitted'));
  }
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const headers = {
    'Accept-Encoding': 'gzip, deflate',
    ...(opts.headers || {})
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    let deadline;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      reject(err);
    };
    const timedOut = () =>
      new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s (${u.hostname}${u.pathname})`);

    const req = https.request(
      {
        hostname: u.hostname,
        port: 443,
        path: u.pathname + u.search,
        method: opts.method || 'GET',
        headers,
        signal: opts.signal, agent: jioHttpsAgent
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) {
            req.destroy(new Error('Response exceeded maximum allowed size'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', fail);
        res.on('aborted', () => fail(new Error(`Response aborted (${u.hostname}${u.pathname})`)));
        res.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(deadline);
          let buf = Buffer.concat(chunks);
          const enc = String(res.headers['content-encoding'] || '').toLowerCase();
          try {
            if (enc.includes('gzip') && buf.length > 0) {
              buf = zlib.gunzipSync(buf);
            } else if (enc.includes('deflate') && buf.length > 0) {
              buf = zlib.inflateSync(buf);
            }
          } catch {
            // Fall back to raw buffer if server mislabeled encoding
          }
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: buf.toString('utf8')
          });
        });
      }
    );

    req.on('error', fail);
    req.setTimeout(timeoutMs, () => req.destroy(timedOut()));
    deadline = setTimeout(() => {
      const err = timedOut();
      req.destroy(err);
      fail(err);
    }, timeoutMs);

    if (opts.body) req.write(opts.body);
    req.end();
  });
}

/**
 * Performs a JSON request with retry for transient 5xx or network hiccups.
 */
export async function jioJson(opts, retries = 1) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await jioRequest(opts);
      if (res.status >= 500 && res.status <= 599 && attempt < retries) {
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
        continue;
      }
      let json = null;
      try {
        json = res.text ? JSON.parse(res.text) : null;
      } catch {
        json = null;
      }
      return { status: res.status, headers: res.headers, text: res.text, json };
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
        continue;
      }
    }
  }
  throw lastErr;
}
