// JTV • Copyright 2026 Ayush (F-e-n-y-x) and JTV contributors. Apache-2.0.
// Windows adaptation: selected routines only, imports changed and diagnostics removed. See licenses/CHANGES.txt.
import {jio} from './constants.mjs';

export const V14_ONLY_ALLOWLIST = new Map([
    [
        413,
        "Zee Cinemalu"
    ],
    [
        414,
        "Zee Yuva"
    ],
    [
        625,
        "Zee Bangla"
    ],
    [
        628,
        "Zee Tamil"
    ],
    [
        722,
        "Zee Sarthak"
    ],
    [
        1691,
        "Zee Classic"
    ],
    [
        2256,
        "Zee Thirai"
    ],
    [
        3051,
        "Zee Thirai HD"
    ],
    [
        3476,
        "Zee Bangla Sonar"
    ]
]);
const V31_URL = "https://jiotvapi.cdn.jio.com/apis/v3.1/getMobileChannelList/get/?langId=6&os=android&devicetype=phone&usertype=JIO&version=422";
const V14_URL = "https://jiotvapi.cdn.jio.com/apis/v1.4/getMobileChannelList/get/?langId=6&devicetype=phone&os=android&usertype=JIO&version=422";
export function mergeChannelLists(v31, v14) {
    const out = new Map(v31);
    for (const [id, c] of v14){
        if (!out.has(id) && V14_ONLY_ALLOWLIST.has(id)) out.set(id, c);
    }
    return out;
}
const JIO_LANG = {
    "1": "Hindi",
    "2": "Marathi",
    "3": "Punjabi",
    "4": "Urdu",
    "5": "Bengali",
    "6": "English",
    "7": "Malayalam",
    "8": "Tamil",
    "9": "Gujarati",
    "10": "Odia",
    "11": "Telugu",
    "12": "Bhojpuri",
    "13": "Kannada",
    "14": "Assamese",
    "15": "Nepali",
    "16": "French"
};
const CHANNEL_TTL_MS = 24 * 60 * 60 * 1000;
let cache = null;
export const FALLBACK_CATEGORIES = {
    "5": "Entertainment",
    "6": "Movies",
    "7": "Kids",
    "8": "Sports",
    "9": "Lifestyle",
    "10": "Infotainment",
    "11": "Religious",
    "12": "News",
    "13": "Music",
    "14": "Regional",
    "15": "Devotional",
    "16": "Business News",
    "17": "Educational",
    "18": "Shopping",
    "19": "Jio Darshan"
};
async function fetchDictionary() {
    try {
        const res = await fetch("https://jiotvapi.cdn.jio.com/apis/v1.3/dictionary/dictionary?langId=6", {
            headers: {
                "User-Agent": jio.USER_AGENT
            },
            redirect: "error",
            signal: AbortSignal.timeout(10_000)
        });
        if (!res.ok) return FALLBACK_CATEGORIES;
        const map = (await res.json())?.channelCategoryMapping;
        return map && Object.keys(map).length > 0 ? map : FALLBACK_CATEGORIES;
    } catch  {
        return FALLBACK_CATEGORIES;
    }
}
async function fetchChannelPage(url, categoryMap, out) {
    try {
        const res = await fetch(url, {
            headers: {
                "User-Agent": jio.USER_AGENT
            },
            redirect: "error",
            signal: AbortSignal.timeout(10_000)
        });
        if (!res.ok) return;
        const json = await res.json();
        const result = json.result ?? [];
        for (const c of result){
            const id = Number(c.channel_id);
            if (!id) continue;
            const stb = Number(c.stbChannelNumber);
            if (out.has(id)) continue;
            const isDrm = c.isDrm === true || String(c.isDrm) === "true" || c.streamType === "mpd";
            const isCatchup = c.isCatchupAvailable === true || String(c.isCatchupAvailable) === "true";
            out.set(id, {
                id: String(id),
                name: c.channel_name || "Unknown",
                logoUrl: `https://jiotvimages.cdn.jio.com/dare_images/images/${c.logoUrl ?? ""}`,
                group: categoryMap[String(c.channelCategoryId)] ?? "Other",
                language: JIO_LANG[String(c.channelLanguageId)] ?? "Other",
                isDrm,
                isCatchup,
                channelNumber: id,
                ...Number.isInteger(stb) && stb > 0 ? {
                    stbNumber: stb
                } : {},
                ...c.is_premium === undefined ? {} : {
                    isPremium: c.is_premium === true || String(c.is_premium) === "true"
                },
                ...typeof c.plan_type === "string" && c.plan_type ? {
                    planType: c.plan_type
                } : {}
            });
        }
    } catch  {}
}
export async function getChannels(force = false) {
    if (!force && cache && Date.now() - cache.at < CHANNEL_TTL_MS) return cache.channels;
    const categoryMap = await fetchDictionary();
    const v31 = new Map();
    const v14 = new Map();
    await Promise.all([
        fetchChannelPage(V31_URL, categoryMap, v31),
        fetchChannelPage(V14_URL, categoryMap, v14)
    ]);
    const merged = mergeChannelLists(v31, v14);
    if (merged.size === 0) {
        if (cache) return cache.channels;
        return [];
    }
    const channels = [
        ...merged.values()
    ].sort((a, b)=>a.channelNumber - b.channelNumber);
    cache = {
        at: Date.now(),
        channels
    };
    return channels;
}
