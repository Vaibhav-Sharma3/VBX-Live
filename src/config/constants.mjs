// Copyright 2026 VBX. Adapted from JTV (F-e-n-y-x/JioTV-AndroidTV-, Apache-2.0)
// and JioTV-Go (JioTV-Go/jiotv_go).

export const JIO = {
  USER_AGENT: 'okhttp/4.12.0',
  PLAYER_USER_AGENT: 'plaYtv/7.1.8 (Linux;Android 8.1.0) ExoPlayerLib/2.11.7',
  LICENSE_USER_AGENT: 'PlayTV/1.0',
  APP_NAME: 'RJIL_JioTV',
  APP_KEY: 'NzNiMDhlYzQyNjJm',
  USER_GROUP: 'tvYR7NSNn7rymo3F',
  OS: 'android',
  DEVICE_TYPE: 'phone',
  OS_VERSION: '13',
  VERSION_CODE: '422',
  X_VERSION_CODE: '4.0',
  X_PLATFORM_ANDROID: 'android',
  X_PLATFORM_MOBILE: 'android_mobile',
  HOSTS: {
    API: 'jiotvapi.media.jio.com',
    TV_MEDIA: 'tv.media.jio.com',
    CDN: 'jiotvapi.cdn.jio.com',
    DATA_CDN: 'jiotv.data.cdn.jio.com',
    CATCHUP_CDN: 'jiotv.catchup.cdn.jio.com',
    AUTH: 'auth.media.jio.com',
    PROVIDER_CONFIG: 'api-jiotv.media.jio.com',
    PROVIDER_CONTENT: 'content-jiotv.media.jio.com',
    IMAGE_BASE: 'https://img.media.jio.com/',
    CHANNEL_LOGO_BASE: 'https://jiotvimages.cdn.jio.com/dare_images/images/',
    EPG_POSTER_BASE: 'https://jiotv.catchup.cdn.jio.com/dare_images/shows/'
  }
};

export const JIO_LANGUAGES = {
  '1': 'Hindi',
  '2': 'Marathi',
  '3': 'Punjabi',
  '4': 'Urdu',
  '5': 'Bengali',
  '6': 'English',
  '7': 'Malayalam',
  '8': 'Tamil',
  '9': 'Gujarati',
  '10': 'Odia',
  '11': 'Telugu',
  '12': 'Bhojpuri',
  '13': 'Kannada',
  '14': 'Assamese',
  '15': 'Nepali',
  '16': 'French',
  '18': 'Other'
};

export const FALLBACK_CATEGORIES = {
  '5': 'Entertainment',
  '6': 'Movies',
  '7': 'Kids',
  '8': 'Sports',
  '9': 'Lifestyle',
  '10': 'Infotainment',
  '11': 'Religious',
  '12': 'News',
  '13': 'Music',
  '14': 'Regional',
  '15': 'Devotional',
  '16': 'Business News',
  '17': 'Educational',
  '18': 'Shopping',
  '19': 'Jio Darshan'
};

// Channels present only in v1.4 channel endpoint (retained from VBX Live 1.3.1)
export const V14_ONLY_ALLOWLIST = new Map([
  [413, 'Zee Cinemalu'],
  [414, 'Zee Yuva'],
  [625, 'Zee Bangla'],
  [628, 'Zee Tamil'],
  [722, 'Zee Sarthak'],
  [1691, 'Zee Classic'],
  [2256, 'Zee Thirai'],
  [3051, 'Zee Thirai HD'],
  [3476, 'Zee Bangla Sonar']
]);

// Known external fallback links for enrichment only (never replaces dynamic discovery)
export const PROVIDER_HINTS = {
  Z0177: { name: 'FanCode', url: 'https://www.fancode.com/' },
  discoveryplus: { name: 'Discovery+', url: 'https://www.discoveryplus.in/' },
  sonyliv: { name: 'SonyLIV', url: 'https://www.sonyliv.com/' },
  zee5: { name: 'ZEE5', url: 'https://www.zee5.com/' },
  lionsgateplay: { name: 'Lionsgate Play', url: 'https://lionsgateplay.com/' },
  sunnxt: { name: 'Sun NXT', url: 'https://www.sunnxt.com/' },
  hoichoi: { name: 'Hoichoi', url: 'https://www.hoichoi.tv/' },
  chaupal: { name: 'Chaupal', url: 'https://chaupal.tv/' },
  fancode: { name: 'FanCode', url: 'https://www.fancode.com/' },
  kanchhalannka: { name: 'Kanccha Lannka', url: 'https://www.kanchhalannka.com/' },
  etvwin: { name: 'ETV Win', url: 'https://www.etvwin.com/' },
  timesplay: { name: 'TimesPlay', url: 'https://www.timesplay.com/' },
  tarangplus: { name: 'Tarang Plus', url: 'https://www.tarangplus.in/' },
  jiocinema: { name: 'JioCinema / JioHotstar', url: 'https://www.jiocinema.com/' }
};

export function isPermittedJioHost(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return (
      u.protocol === 'https:' &&
      !u.port &&
      !u.username &&
      !u.password &&
      (u.hostname === 'jio.com' ||
        u.hostname.endsWith('.jio.com') ||
        u.hostname.endsWith('.jiocdn.com'))
    );
  } catch {
    return false;
  }
}
