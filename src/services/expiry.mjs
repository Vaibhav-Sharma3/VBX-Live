const MARKER = '__hdnea__=';

export function extractHdneaToken(url) {
  const s = String(url || '');
  let i = s.indexOf(MARKER);
  if (i >= 0) return s.slice(i + MARKER.length).split(/[&#]/, 1)[0];
  i = s.indexOf('hdnea=');
  if (i >= 0) return s.slice(i + 6).split(/[&#]/, 1)[0];
  return '';
}

export function extractTokenExpiryEpochSec(token) {
  const m = /exp=(\d+)/.exec(String(token || ''));
  return m ? Number(m[1]) : 0;
}
