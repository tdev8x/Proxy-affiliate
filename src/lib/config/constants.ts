export const COOKIE_VISITOR_ID = "aff_vid" as const;
export const COOKIE_VISITOR_MAX_AGE_S = 400 * 24 * 60 * 60;
export const COOKIE_ADMIN_SESSION = "aff_sess" as const;
export const COOKIE_ADMIN_MAX_AGE_S = 60 * 60 * 8;
export const COOKIE_ADMIN_LAST_EMAIL = "aff_last_email" as const;
export const COOKIE_ADMIN_LAST_EMAIL_MAX_AGE_S = 30 * 24 * 60 * 60;

export const HEADER_CF_CONNECTING_IP = "cf-connecting-ip" as const;
export const HEADER_CF_IPCOUNTRY = "cf-ipcountry" as const;
export const HEADER_X_FORWARDED_FOR = "x-forwarded-for" as const;
export const HEADER_USER_AGENT = "user-agent" as const;
export const HEADER_ACCEPT_LANGUAGE = "accept-language" as const;
export const HEADER_SEC_FETCH_MODE = "sec-fetch-mode" as const;

export const REDIS_KEY_PREFIX_SETTING = "settings:" as const;
export const REDIS_KEY_PREFIX_RATE_IP_MIN = "rl:ip:min:" as const;
export const REDIS_KEY_PREFIX_RATE_IP_DAY = "rl:ip:day:" as const;
export const REDIS_KEY_PREFIX_RATE_LOGIN_MIN = "rl:login:min:" as const;

export const REDIS_KEY_PREFIX_CLAIM_REJECT_MIN = "rl:claim:reject:min:" as const;

export const REDIS_KEY_PREFIX_REJECT_COUNTER = "rl:rej:" as const;

export const CLAIM_REJECT_LOG_LIMIT_PER_MIN = 20 as const;

export const CLAIM_REJECT_LOG_LIMIT_GLOBAL_PER_MIN = 100 as const;
export const CLAIM_REJECT_GLOBAL_KEY_PART = "global" as const;

export const REDIS_KEY_PREFIX_CLAIM_OK = "tokc:" as const;
export const CLAIM_REPLAY_WINDOW_S = 60 as const;

export const RATE_LIMIT_UNKNOWN_KEY_PART = "unknown" as const;
export const REDIS_KEY_PREFIX_TOKEN = "tok:" as const;
export const REDIS_KEY_VERSION_COUNTER = "cfgver:counter" as const;

export const INTERSTITIAL_PATH_PREFIX = "/r/" as const;
export const INTERSTITIAL_STATUS_THROTTLED = 429 as const;
export const INTERSTITIAL_STATUS_UNAVAILABLE = 503 as const;
export const INTERSTITIAL_CACHE_CONTROL = "no-store" as const;

export const INTERSTITIAL_HEADER_SET_COOKIE = "set-cookie" as const;

export const CLAIM_THANKYOU_PATH = "/api/claim" as const;
