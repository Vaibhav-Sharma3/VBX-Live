import { randomUUID } from 'node:crypto';
import { JIO } from '../config/constants.mjs';
import { jioJson } from '../core/http.mjs';

function encodeMobile(mobile) {
  const clean = String(mobile).trim();
  const formatted = clean.startsWith('+91') ? clean : `+91${clean}`;
  return Buffer.from(formatted, 'utf8').toString('base64');
}

/**
 * Decodes JWT payload expiration epoch (seconds) without logging or exposing tokens.
 */
export function getJwtExpirySec(jwt) {
  try {
    if (!jwt || typeof jwt !== 'string') return 0;
    const parts = jwt.split('.');
    if (parts.length < 2) return 0;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return Number(payload.exp || 0);
  } catch {
    return 0;
  }
}

/**
 * Builds standard authenticated JioTV API headers for a signed-in account.
 */
export function buildAuthHeaders(auth, extra = {}) {
  const headers = {
    'user-agent': JIO.USER_AGENT,
    accept: 'application/json',
    devicetype: JIO.DEVICE_TYPE,
    os: JIO.OS,
    osversion: JIO.OS_VERSION,
    versioncode: JIO.VERSION_CODE,
    appname: JIO.APP_NAME,
    appkey: JIO.APP_KEY,
    lbcookie: '1',
    usertype: 'JIO',
    usergroup: JIO.USER_GROUP,
    languageid: '6',
    isott: 'false',
    ...extra
  };
  if (auth?.authToken) headers.accesstoken = auth.authToken;
  if (auth?.ssoToken) headers.ssotoken = auth.ssoToken;
  if (auth?.crmid) {
    headers.crmid = auth.crmid;
    headers.subscriberid = auth.crmid;
    headers.userid = auth.userId || auth.crmid;
  }
  if (auth?.uniqueId) headers.uniqueid = auth.uniqueId;
  if (auth?.deviceId) headers.deviceid = auth.deviceId;
  return headers;
}

export async function sendOtp(mobile) {
  const res = await jioJson({
    method: 'POST',
    url: `https://${JIO.HOSTS.API}/userservice/apis/v1/loginotp/send`,
    headers: {
      'user-agent': JIO.USER_AGENT,
      os: JIO.OS,
      host: JIO.HOSTS.API,
      devicetype: JIO.DEVICE_TYPE,
      appname: JIO.APP_NAME,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ number: encodeMobile(mobile) })
  });
  if (res.status !== 204 && (res.status < 200 || res.status >= 300)) {
    const msg = res.json?.message || res.json?.errors?.[0]?.message || `Failed to send OTP (HTTP ${res.status})`;
    throw Object.assign(new Error(msg), { status: res.status });
  }
}

export async function verifyOtp(mobile, otp, existingDeviceId = '') {
  const deviceId = existingDeviceId || randomUUID();
  const body = {
    number: encodeMobile(mobile),
    otp: String(otp).trim(),
    deviceInfo: {
      consumptionDeviceName: 'SM-G930F',
      info: {
        type: 'android',
        platform: { name: 'SM-G930F' },
        androidId: deviceId
      }
    }
  };
  const res = await jioJson({
    method: 'POST',
    url: `https://${JIO.HOSTS.API}/userservice/apis/v1/loginotp/verify`,
    headers: {
      'user-agent': JIO.USER_AGENT,
      os: JIO.OS,
      devicetype: JIO.DEVICE_TYPE,
      appname: JIO.APP_NAME,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
  if (res.status < 200 || res.status >= 300) {
    const msg = res.json?.message || `OTP verification failed (HTTP ${res.status})`;
    throw Object.assign(new Error(msg), { status: res.status });
  }
  const json = res.json || {};
  if (!json.ssoToken || !json.authToken) {
    throw new Error(json.message || 'OTP verification did not return session tokens');
  }
  const user = json.sessionAttributes?.user ?? {};
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    ssoToken: String(json.ssoToken || ''),
    authToken: String(json.authToken || ''),
    refreshToken: String(json.refreshToken || ''),
    crmid: String(user.subscriberId || ''),
    uniqueId: String(user.unique || ''),
    deviceId: String(json.deviceId || deviceId),
    userId: String(user.uid || user.subscriberId || ''),
    displayName: String(user.commonName || ''),
    lastAuthRefreshSec: nowSec,
    lastSsoRefreshSec: nowSec
  };
}

export async function refreshAccessToken(auth) {
  if (!auth?.refreshToken || !auth?.authToken) {
    throw Object.assign(new Error('Sign-in required'), { expired: true });
  }
  const res = await jioJson({
    method: 'POST',
    url: `https://${JIO.HOSTS.AUTH}/tokenservice/apis/v1/refreshtoken?langId=6`,
    headers: {
      ssotoken: auth.ssoToken || '',
      accesstoken: auth.authToken,
      appName: JIO.APP_NAME,
      os: JIO.OS,
      devicetype: JIO.DEVICE_TYPE,
      deviceId: auth.deviceId || '',
      uniqueId: auth.uniqueId || '',
      versionCode: JIO.VERSION_CODE,
      'user-agent': JIO.USER_AGENT,
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({
      appName: JIO.APP_NAME,
      deviceId: auth.deviceId || '',
      refreshToken: auth.refreshToken,
      uniqueId: auth.uniqueId || ''
    })
  });
  if (res.status < 200 || res.status >= 300) {
    const expired =
      [401, 403, 419].includes(res.status) ||
      (res.status === 400 && /invalid_grant|invalid[_ ](?:refresh[_ ])?token|token[_ ]expired/i.test(res.text));
    throw Object.assign(new Error(`Access token refresh failed (HTTP ${res.status})`), { expired });
  }
  const json = res.json || {};
  const newAuth = json.authToken || '';
  const newSso = json.ssoToken || '';
  const newRefresh = json.refreshToken || '';
  if (!newAuth && !newSso) {
    throw new Error('Refresh returned no new tokens');
  }
  return {
    ...auth,
    authToken: newAuth || auth.authToken,
    ssoToken: newSso || auth.ssoToken,
    refreshToken: newRefresh || auth.refreshToken,
    lastAuthRefreshSec: Math.floor(Date.now() / 1000)
  };
}

export async function refreshSsoToken(auth) {
  if (!auth?.ssoToken || !auth?.uniqueId) {
    return auth;
  }
  const res = await jioJson({
    method: 'GET',
    url: `https://${JIO.HOSTS.TV_MEDIA}/apis/v2.0/loginotp/refresh?langId=6`,
    headers: {
      devicetype: JIO.DEVICE_TYPE,
      versionCode: JIO.VERSION_CODE,
      os: JIO.OS,
      host: JIO.HOSTS.TV_MEDIA,
      'user-agent': JIO.USER_AGENT,
      ssoToken: auth.ssoToken,
      uniqueid: auth.uniqueId,
      deviceid: auth.deviceId || ''
    }
  });
  if (res.status < 200 || res.status >= 300) {
    const expired = [401, 403, 419].includes(res.status);
    throw Object.assign(new Error(`SSO token refresh failed (HTTP ${res.status})`), { expired });
  }
  const json = res.json || {};
  if (!json.ssoToken) return auth;
  return {
    ...auth,
    ssoToken: json.ssoToken,
    lastSsoRefreshSec: Math.floor(Date.now() / 1000)
  };
}

/**
 * Refreshes access and/or SSO tokens if expired or forced.
 */
export async function refreshTokens(auth, force = false) {
  if (!auth?.ssoToken) {
    throw Object.assign(new Error('Sign-in required'), { expired: true });
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const authExp = getJwtExpirySec(auth.authToken);
  const ssoExp = getJwtExpirySec(auth.ssoToken);

  const needAuth = force || (authExp > 0 ? nowSec >= authExp - 600 : nowSec - (auth.lastAuthRefreshSec || 0) > 3600);
  const needSso = force || (ssoExp > 0 ? nowSec >= ssoExp - 1800 : nowSec - (auth.lastSsoRefreshSec || 0) > 18000);

  let updated = { ...auth };
  if (needAuth || !force) {
    // Always refresh access token when forced or near expiry; if neither JWT had exp, still refresh if forced
    if (needAuth) {
      updated = await refreshAccessToken(updated);
    }
  }
  if (needSso) {
    try {
      updated = await refreshSsoToken(updated);
    } catch (err) {
      if (err.expired) throw err;
    }
  }
  if (force && !needAuth && !needSso) {
    updated = await refreshAccessToken(updated);
  }
  return updated;
}

export async function serverLogout(auth) {
  if (!auth?.refreshToken) return;
  try {
    await jioJson({
      method: 'POST',
      url: `https://${JIO.HOSTS.AUTH}/tokenservice/apis/v1/logout?langId=6`,
      headers: {
        devicetype: JIO.DEVICE_TYPE,
        versioncode: JIO.VERSION_CODE,
        os: JIO.OS,
        'Content-Type': 'application/json; charset=utf-8',
        accesstoken: auth.authToken || '',
        uniqueid: auth.uniqueId || ''
      },
      body: JSON.stringify({
        appName: JIO.APP_NAME,
        deviceId: auth.deviceId || '',
        refreshToken: auth.refreshToken
      })
    }, 0);
  } catch {
    // Best-effort server logout
  }
}
