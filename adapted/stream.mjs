// JTV • Copyright 2026 Ayush (F-e-n-y-x) and JTV contributors. Apache-2.0.
// Windows adaptation: selected routines only, imports changed and diagnostics removed. See licenses/CHANGES.txt.
import {jio} from './constants.mjs';
import {jioRequest} from './http.mjs';
import {randomUUID} from 'node:crypto';
export class GeturlAuthError extends Error {
    status;
    constructor(status){
        super(`geturl failed (HTTP ${status})`), this.status = status;
    }
}
async function geturlWithRetry(req) {
    const res = await jioRequest(req);
    if (res.status < 500 || res.status > 599) return res;
    await new Promise((r)=>setTimeout(r, 400));
    return jioRequest(req);
}
export async function getStreamData(channelId, auth, opts = {}) {
    const enc = encodeURIComponent;
    let body;
    if (opts.catchup) {
        const cu = opts.catchup;
        body = `stream_type=Catchup&channel_id=${enc(channelId)}&srno=${enc(cu.srno)}` + `&programId=${enc(cu.programId)}&begin=${cu.beginMs}&end=${cu.endMs}&showtime=${enc(cu.showtime)}`;
    } else {
        body = `stream_type=Live&channel_id=${enc(channelId)}`;
    }
    const res = await geturlWithRetry({
        method: "POST",
        url: "https://jiotvapi.media.jio.com/playback/apis/v1.1/geturl",
        headers: {
            Host: jio.HOST,
            Appkey: "NzNiMDhlYzQyNjJm",
            Devicetype: jio.DEVICE_TYPE,
            Os: jio.OS,
            Deviceid: auth.deviceId,
            Osversion: "13",
            Dm: "Google Pixel 5",
            Uniqueid: auth.deviceId,
            Usergroup: "tvYR7NSNn7rymo3F",
            Languageid: "6",
            Userid: auth.userId,
            Sid: "892898ba-f9de-4572-b6c2-e717b0ad",
            Crmid: auth.crmid,
            Isott: "false",
            Channel_id: channelId,
            Langid: "6",
            ssoToken: auth.ssoToken,
            Accesstoken: auth.authToken,
            Subscriberid: auth.crmid,
            analyticsId: auth.deviceId,
            Lbcookie: "1",
            Versioncode: "422",
            "user-agent": jio.USER_AGENT,
            "Content-Type": "application/x-www-form-urlencoded"
        },
        body
    });
    if (res.status === 403 && opts.catchup && opts.catchup.programId !== opts.catchup.srno && /Srno data is not mapped/i.test(res.text)) {
        return getStreamData(channelId, auth, {
            ...opts,
            catchup: {
                ...opts.catchup,
                programId: opts.catchup.srno
            }
        });
    }
    if (/No eligible plans/i.test(res.text) || /"code"\s*:\s*"?3012\b/.test(res.text))
        throw Object.assign(new GeturlAuthError(403),{reason:'PLAN'});
    if ([401,403,419].includes(res.status)) throw new GeturlAuthError(res.status);
    if (res.status < 200 || res.status >= 300) throw new Error('Stream lookup failed');
    return playbackOptions(JSON.parse(res.text),channelId,auth,opts);
}

// Only use formats in the successful response for this account and channel.
// No alternative playback after an entitlement refusal or a paywall.
export function playbackOptions(json,channelId,auth,opts={}){
    const text = v=>typeof v==='string'?v.trim():'';
    const hls=text(json.result), dash=text(json.mpd?.result);
    if (json.entitled===false || json.isEntitled===false || /paywall/i.test(hls+' '+dash) ||
        [401,403,3012].includes(Number(json.code)))
        throw Object.assign(new GeturlAuthError(403),{reason:'PLAN'});
    const available=[];
    if (/^https?:\/\//i.test(hls)) available.push({streamUrl:hls,isMpd:false,licenseUrl:''});
    if (/^https?:\/\//i.test(dash)) available.push({streamUrl:dash,isMpd:true,licenseUrl:text(json.mpd?.key)});
    if (opts.preferDrm)available.reverse();
    if (!available.length) throw Object.assign(new Error('Jio returned no stream for this channel. [NO-STREAM]'),{publicStatus:502});
    const licenseHeaders = {
        "User-Agent": "PlayTV/1.0",
        appName: jio.APP_NAME,
        "x-platform": jio.OS,
        os: jio.OS,
        devicetype: jio.DEVICE_TYPE,
        osVersion: "13",
        srno: randomUUID(),
        channelid: channelId,
        usergroup: "tvYR7NSNn7rymo3F",
        versionCode: "422",
        "Content-Type": "application/octet-stream",
        Accept: "*/*",
        ssoToken: auth.ssoToken,
        Accesstoken: auth.authToken,
        userId: auth.userId,
        uniqueId: auth.uniqueId,
        crmid: auth.crmid,
        deviceid: auth.deviceId
    };
    const streamHeaders = {
        "User-Agent": "plaYtv/7.1.8 (Linux;Android 8.1.0) ExoPlayerLib/2.11.7",
        ssoToken: auth.ssoToken,
        userId: auth.userId,
        uniqueId: auth.uniqueId,
        crmid: auth.crmid,
        deviceid: auth.deviceId,
        devicetype: jio.DEVICE_TYPE,
        os: "B2G",
        osversion: "2.5",
        versioncode: "353"
    };
    function variant(source){
        const item={...source,streamHeaders:{...streamHeaders},licenseHeaders:{...licenseHeaders}};
        const match=/[?&]__hdnea__=([^&#\s]+)/.exec(source.streamUrl);
        if(match)item.streamHeaders.Cookie=item.licenseHeaders.Cookie='__hdnea__='+match[1];
        return item;
    }
    const first=variant(available[0]);
    if(available[1])first.alternate=variant(available[1]);
    return first;
}
