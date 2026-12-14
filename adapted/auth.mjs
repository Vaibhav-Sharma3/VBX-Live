// JTV • Copyright 2026 Ayush (F-e-n-y-x) and JTV contributors. Apache-2.0.
// Windows adaptation: selected routines only, imports changed and diagnostics removed. See licenses/CHANGES.txt.
import {jio} from './constants.mjs';
import {jioRequest} from './http.mjs';
import {randomUUID} from 'node:crypto';
function encodeMobile(mobile) {
    const formatted = mobile.startsWith("+91") ? mobile : `+91${mobile}`;
    return Buffer.from(formatted, "utf8").toString("base64");
}
export async function sendOtp(mobile) {
    const res = await jioRequest({
        method: "POST",
        url: "https://jiotvapi.media.jio.com/userservice/apis/v1/loginotp/send",
        headers: {
            "user-agent": jio.USER_AGENT,
            os: jio.OS,
            host: jio.HOST,
            devicetype: jio.DEVICE_TYPE,
            appname: jio.APP_NAME,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            number: encodeMobile(mobile)
        })
    });
    if (res.status !== 204 && (res.status < 200 || res.status >= 300)) {
        throw new Error(`Failed to send OTP (HTTP ${res.status})`);
    }
}
export async function verifyOtp(mobile, otp) {
    const body = {
        number: encodeMobile(mobile),
        otp,
        deviceInfo: {
            consumptionDeviceName: "unknown sdk_google_atv_x86",
            info: {
                type: "android",
                platform: {
                    name: "generic_x86"
                },
                androidId: randomUUID()
            }
        }
    };
    const res = await jioRequest({
        method: "POST",
        url: "https://jiotvapi.media.jio.com/userservice/apis/v1/loginotp/verify",
        headers: {
            "user-agent": jio.USER_AGENT,
            os: jio.OS,
            devicetype: jio.DEVICE_TYPE,
            appname: jio.APP_NAME,
            "Content-Type": "application/json"
        },
        body: JSON.stringify(body)
    });
    if (res.status < 200 || res.status >= 300) throw new Error(`OTP verify failed (HTTP ${res.status})`);
    const json = JSON.parse(res.text);
    if (!json.ssoToken) throw new Error(json.message ?? "OTP verification did not return a token");
    const user = json.sessionAttributes?.user ?? {};
    return {
        ssoToken: json.ssoToken ?? "",
        authToken: json.authToken ?? "",
        refreshToken: json.refreshToken ?? "",
        crmid: user.subscriberId ?? "",
        uniqueId: user.unique ?? "",
        deviceId: json.deviceId ?? "",
        userId: user.uid ?? ""
    };
}
