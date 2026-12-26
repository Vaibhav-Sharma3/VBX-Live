import { attachOffer } from './offers.mjs';
import { randomUUID } from 'node:crypto';
import { JIO } from '../config/constants.mjs';
import { jioRequest } from '../core/http.mjs';
import { extractHdneaToken } from './expiry.mjs';

export class GeturlAuthError extends Error {
  status;
  reason;
  constructor(status, reason = '') {
    super(`geturl failed (HTTP ${status})`);
    this.status = status;
    this.reason = reason;
  }
}

function generateCompactTimestamp() {
  const d = new Date();
  const p = (n, len = 2) => String(n).padStart(len, '0');
  return (
    String(d.getUTCFullYear()).slice(-2) +
    p(d.getUTCMonth() + 1) +
    p(d.getUTCDate()) +
    p(d.getUTCHours()) +
    p(d.getUTCMinutes()) +
    p(d.getUTCSeconds())
  );
}

async function geturlWithRetry(req) {
  const res = await jioRequest(req);
  if (res.status < 500 || res.status > 599) return res;
  await new Promise((r) => setTimeout(r, 250));
  req.signal?.throwIfAborted();
  return jioRequest(req);
}

/**
 * Resolves playback URLs for Live TV, Catchup, or OTT provider/VOD content.
 */
export async function getStreamData(channelId, auth, opts = {}) {
  const enc = encodeURIComponent;
  let body;
  let headerChannelId = channelId || '';

  if (opts.ott) {
    const { streamType, providerId, subCategoryId, contentId } = opts.ott;
    const nowSec = Math.floor(Date.now() / 1000);
    const srno = generateCompactTimestamp();
    if (streamType === 'vod') {
      body =
        `stream_type=vod&begin=${nowSec}&srno=${srno}` +
        `&provider_id=${enc(providerId || '')}&sub_category_id=${enc(subCategoryId || '')}&content_id=${enc(contentId || channelId || '')}`;
      headerChannelId = '';
    } else {
      // For stream_type=provider, Jio expects only stream_type, begin, srno, channel_id
      body = `stream_type=provider&begin=${nowSec}&srno=${srno}&channel_id=${enc(channelId)}`;
    }
  } else if (opts.catchup) {
    const cu = opts.catchup;
    body =
      `stream_type=Catchup&channel_id=${enc(channelId)}&srno=${enc(cu.srno)}` +
      `&programId=${enc(cu.programId)}&begin=${cu.beginMs}&end=${cu.endMs}&showtime=${enc(cu.showtime || '000000')}`;
  } else {
    body = `stream_type=Live&channel_id=${enc(channelId)}`;
  }

  const res = await geturlWithRetry({
    signal: opts.signal, timeoutMs: 11000,
    method: 'POST',
    url: `https://${JIO.HOSTS.API}/playback/apis/v1.1/geturl?langId=6`,
    headers: {
      Host: JIO.HOSTS.API,
      Appkey: JIO.APP_KEY,
      Devicetype: JIO.DEVICE_TYPE,
      Os: JIO.OS,
      Deviceid: auth.deviceId,
      Osversion: JIO.OS_VERSION,
      Dm: 'Google Pixel 5',
      Uniqueid: auth.uniqueId || auth.deviceId,
      Usergroup: JIO.USER_GROUP,
      Languageid: '6',
      Userid: auth.userId || auth.crmid,
      Sid: '892898ba-f9de-4572-b6c2-e717b0ad',
      Crmid: auth.crmid,
      Isott: 'false',
      Channel_id: headerChannelId,
      Langid: '6',
      ssoToken: auth.ssoToken,
      Accesstoken: auth.authToken,
      Subscriberid: auth.crmid,
      analyticsId: auth.deviceId,
      Lbcookie: '1',
      Versioncode: JIO.VERSION_CODE,
      'user-agent': JIO.USER_AGENT,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body
  });

  if (
    res.status === 400 ||
    res.status === 404
  ) {
    if (opts.ott && !opts._switchedStreamType && opts.ott.providerId && (opts.ott.contentId || channelId)) {
      const altType = opts.ott.streamType === 'vod' ? 'provider' : 'vod';
      return getStreamData(channelId, auth, {
        ...opts,
        _switchedStreamType: true,
        ott: {
          ...opts.ott,
          streamType: altType,
          contentId: opts.ott.contentId || channelId
        }
      });
    }
  }
  if (
    res.status === 403 &&
    opts.catchup &&
    opts.catchup.programId !== opts.catchup.srno &&
    /Srno data is not mapped/i.test(res.text)
  ) {
    return getStreamData(channelId, auth, {
      ...opts,
      catchup: { ...opts.catchup, programId: opts.catchup.srno }
    });
  }
  if (/No eligible plans/i.test(res.text) || /"code"\s*:\s*"?3012\b/.test(res.text)) {
    throw new GeturlAuthError(403, 'PLAN');
  }
  if ([401, 403, 419].includes(res.status)) {
    throw new GeturlAuthError(res.status);
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Stream lookup failed (HTTP ${res.status})`);
  }
  return playbackOptions(JSON.parse(res.text), channelId || opts.ott?.contentId || 'ott', auth, opts);
}

/**
 * Extracts HLS and/or DASH+Widevine variants from a JioTV playback JSON response.
 */
export function playbackOptions(json, channelId, auth, opts = {}) {
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  const autoHls =
    text(json.bitrates?.auto) ||
    text(json.result) ||
    text(json.m3u8?.auto) ||
    text(json.bitrates?.high);

  const autoDash =
    text(json.mpd?.bitrates?.auto) ||
    text(json.mpd?.auto) ||
    text(json.mpd?.result) ||
    text(json.mpd?.bitrates?.high);

  // Restore the original live master preference only when explicitly selected.
  const classic = opts.classicLive === true && !opts.ott && !opts.catchup;
  const master = (v, fallback) => classic && /^https?:\/\//i.test(text(v)) ? text(v) : fallback;
  const hls = master(json.result, autoHls);
  const dash = master(json.mpd?.result, autoDash);

  // OTT SVOD items carry the license URL at top-level keyUrl; live channels use mpd.key
  const licenseKey = text(json.keyUrl) || text(json.mpd?.key);

  if (
    json.entitled === false ||
    json.isEntitled === false ||
    /paywall/i.test([hls, dash, autoHls, autoDash].join(' ')) ||
    [401, 403, 3012].includes(Number(json.code))
  ) {
    throw new GeturlAuthError(403, 'PLAN');
  }

  const available = [];
  if (/^https?:\/\//i.test(hls)) {
    available.push({ streamUrl: hls, isMpd: false, licenseUrl: '' });
  }
  if (/^https?:\/\//i.test(dash)) {
    available.push({
      streamUrl: dash,
      isMpd: true,
      licenseUrl: licenseKey,
      algoName: text(json.algoName)
    });
  }
  if (opts.preferDrm && available.length > 1) available.reverse();

  if (opts.checkDownload && !json.deepLinkUrl) {
    const result=attachOffer({licenseUrl: licenseKey, isMpd:Boolean(dash)},json);
    if(result.fileOffer || available.length) return result;
  }
  if (!available.length) {
    if (typeof json.deepLinkUrl === 'string' && /^https?:\/\//i.test(json.deepLinkUrl)) {
      return {
        externalDeepLink: true,
        deepLinkUrl: json.deepLinkUrl.trim(),
        algoName: text(json.algoName)
      };
    }
    throw Object.assign(new Error('Jio returned no stream for this title. [NO-STREAM]'), {
      publicStatus: 502
    });
  }

  const isExternalLicense = (() => {
    try {
      if (!licenseKey) return false;
      const host = new URL(licenseKey).hostname;
      return host !== 'jio.com' && !host.endsWith('.jio.com');
    } catch {
      return false;
    }
  })();

  const licenseHeaders = isExternalLicense
    ? {
        'Content-Type': 'application/octet-stream',
        Accept: '*/*',
        ...(json.nvAuthorizations ? { 'nv-authorizations': String(json.nvAuthorizations) } : {}),
        ...(!json.nvAuthorizations && json.playbackToken ? { 'nv-authorizations': String(json.playbackToken) } : {}),
        ...(json.streamKey ? { stream_key: String(json.streamKey) } : {}),
        ...(json.streamPolicy ? { stream_policy: String(json.streamPolicy) } : {})
      }
    : {
        'User-Agent': JIO.LICENSE_USER_AGENT,
        appName: JIO.APP_NAME,
        'x-platform': JIO.OS,
        os: JIO.OS,
        devicetype: JIO.DEVICE_TYPE,
        osVersion: JIO.OS_VERSION,
        srno: randomUUID(),
        channelid: String(channelId || ''),
        usergroup: JIO.USER_GROUP,
        versionCode: JIO.VERSION_CODE,
        'Content-Type': 'application/octet-stream',
        Accept: '*/*',
        ssoToken: auth.ssoToken,
        Accesstoken: auth.authToken,
        userId: auth.userId || auth.crmid,
        uniqueId: auth.uniqueId,
        crmid: auth.crmid,
        deviceid: auth.deviceId
      };

  const streamHeaders = {
    'User-Agent': JIO.PLAYER_USER_AGENT,
    ssoToken: auth.ssoToken,
    userId: auth.userId || auth.crmid,
    uniqueId: auth.uniqueId,
    crmid: auth.crmid,
    deviceid: auth.deviceId,
    devicetype: JIO.DEVICE_TYPE,
    os: 'B2G',
    osversion: '2.5',
    versioncode: '353'
  };

  function variant(source) {
    const item = {
      ...source,
      streamHeaders: { ...streamHeaders },
      licenseHeaders: { ...licenseHeaders }
    };
    const hdnea = extractHdneaToken(source.streamUrl);
    if (hdnea) {
      item.streamHeaders.Cookie = '__hdnea__=' + hdnea;
      if (!isExternalLicense) item.licenseHeaders.Cookie = '__hdnea__=' + hdnea;
    }
    return item;
  }

  const first = variant(available[0]);
  if (available[1]) first.alternate = variant(available[1]);
  return first;
}
