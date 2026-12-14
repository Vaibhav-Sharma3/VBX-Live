// JTV • Copyright 2026 Ayush (F-e-n-y-x) and JTV contributors. Apache-2.0.
// Windows adaptation: selected routines only, imports changed and diagnostics removed. See licenses/CHANGES.txt.
import {jio} from './constants.mjs';
import {jioRequest} from './http.mjs';

export async function refreshTokens(auth) {
    if (!auth.ssoToken || !auth.refreshToken) {
        throw Object.assign(new Error("Sign-in required"), {expired:true});
    }
    const res = await jioRequest({
        method: "POST",
        url: "https://auth.media.jio.com/tokenservice/apis/v1/refreshtoken?langId=6",
        headers: {
            ssotoken: auth.ssoToken,
            accesstoken: auth.authToken,
            appName: jio.APP_NAME,
            os: jio.OS,
            devicetype: jio.DEVICE_TYPE,
            deviceId: auth.deviceId,
            uniqueId: auth.uniqueId,
            versionCode: "422",
            "user-agent": jio.USER_AGENT,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            appName: jio.APP_NAME,
            deviceId: auth.deviceId,
            refreshToken: auth.refreshToken,
            uniqueId: auth.uniqueId
        })
    });
    if (res.status < 200 || res.status >= 300) {
        const expired = [401,403,419].includes(res.status) ||
          (res.status===400 && /invalid_grant|invalid[_ ](?:refresh[_ ])?token|token[_ ]expired/i.test(res.text));
        throw Object.assign(new Error("Session refresh failed"), {expired});
    }
    const json = res.text ? JSON.parse(res.text) : {};
    const newAuth = json.authToken ?? "";
    const newSso = json.ssoToken ?? "";
    const newRefresh = json.refreshToken ?? "";
    if (!newAuth && !newSso) throw new Error("Refresh returned no new tokens");
    return {
        ...auth,
        authToken: newAuth || auth.authToken,
        ssoToken: newSso || auth.ssoToken,
        refreshToken: newRefresh || auth.refreshToken
    };
}
