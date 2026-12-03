import { decode as decodeBolt11 } from "light-bolt11-decoder";
import * as NostrTools from "nostr-tools";

// Relays the app always uses: zap requests name them, zap receipts are read
// from them, and profiles are looked up on them. Relays set on a button
// (data-relays / data-relay-urls) are used in addition to these.
export const DEFAULT_RELAYS = [
  "wss://relay.ditto.pub",
  "wss://nos.lol",
  "wss://relay.sbc.om",
];

const normalizeRelayUrl = (url) =>
  typeof url === "string" ? url.trim().replace(/\/+$/, "") : "";

// Returns the given relays followed by the default relays, without duplicates.
export const mergeRelays = (relays) => {
  const seen = new Set();
  const merged = [];
  for (const url of [...(Array.isArray(relays) ? relays : []), ...DEFAULT_RELAYS]) {
    const normalized = normalizeRelayUrl(url);
    const key = normalized.toLowerCase();
    if (!normalized || seen.has(key)) continue;
    seen.add(key);
    merged.push(normalized);
  }
  return merged;
};

// Aggregate application settings
export const APP_CONFIG = {
  DEFAULT_RELAYS,
  LIBRARIES: {
    decodeBolt11,
    NostrTools,
  },
  DEFAULT_OPTIONS: {
    theme: "light",
    colorMode: true,
  },
  BATCH_SIZE: 5,
  REQ_CONFIG: {
    INITIAL_LOAD_COUNT: 15,
    ADDITIONAL_LOAD_COUNT: 20,
  },
  LOAD_TIMEOUT: 10000, // Timeout (ms)
  BUFFER_INTERVAL: 500, // Buffer interval (ms)
  BUFFER_MIN_INTERVAL: 100, // Minimum buffer interval (ms)
  INFINITE_SCROLL: {
    ROOT_MARGIN: '400px', // Scroll detection root margin
    THRESHOLD: 0.1, // Scroll detection threshold
    DEBOUNCE_TIME: 500, // Debounce time (ms)
    RETRY_DELAY: 500 // Retry delay (ms)
  },
  ZAP_CONFIG: {
    DEFAULT_LIMIT: 1,
    DEFAULT_COLOR_MODE: true, // Default: enable color mode
    ERRORS: {
      DIALOG_NOT_FOUND: "Zap dialog not found",
      BUTTON_NOT_FOUND: "Fetch button not found",
      DECODE_FAILED: "Failed to decode identifier",
    },
  },
  ZAP_AMOUNT_CONFIG: {
    DEFAULT_COLOR_MODE: true,
    THRESHOLDS: [
      { value: 10000, className: "zap-amount-10k" },
      { value: 5000, className: "zap-amount-5k" },
      { value: 2000, className: "zap-amount-2k" },
      { value: 1000, className: "zap-amount-1k" },
      { value: 500, className: "zap-amount-500" },
      { value: 200, className: "zap-amount-200" },
      { value: 100, className: "zap-amount-100" },
    ],
    DEFAULT_CLASS: "default-color",
    DISABLED_CLASS: "",
  },
  DIALOG_CONFIG: {
    DEFAULT_TITLE: "To ",
    NO_ZAPS_MESSAGE: "No Zaps yet!<br>Send the first Zap!",
    DEFAULT_NO_ZAPS_DELAY: 1500,
    ZAP_LIST: {
      INITIAL_BATCH: 30,
      REMAINING_BATCH: 30,
      PROFILE_BATCH: 30,
      MIN_HEIGHT: '100px',
    }
  },
  REQUEST_CONFIG: {
    METADATA_TIMEOUT: 20000,
    REQUEST_TIMEOUT: 2000,
    CACHE_DURATION: 300000,
  },
  PROFILE_CONFIG: {
    BATCH_SIZE: 20,
    BATCH_DELAY: 100,
    RELAYS: [
      ...DEFAULT_RELAYS,
      "wss://relay.damus.io",
      "wss://relay.primal.net",
      "wss://nostr-pub.wellorder.net",
      "wss://relay.snort.social",
      "wss://relay.angor.io",
      "wss://nostr.wine",
      "wss://eden.nostr.land",
      "wss://nostr.bitcoiner.social",
      "wss://nostr.mom",
      "wss://nostr.land",
      "wss://nostr.oxtr.dev",
      "wss://purplepag.es",
      "wss://offchain.pub",
      "wss://premium.primal.net",
      "wss://relay.mostr.pub",
      "wss://puravida.nostr.land",
      "wss://pyramid.fiatjaf.com",
      "wss://atlas.nostr.land",
      "wss://relay.nostrplebs.com",
      "wss://hist.nostr.land",
      "wss://no.str.cr",
      "wss://bitcoiner.social",
      "wss://relay.bitcoinpark.com",
      "wss://relay.nos.social",
      "wss://nostr.einundzwanzig.space",
      "wss://relay.nostr.com.au",
      "wss://nostr-01.yakihonne.com",
      "wss://relay.noswhere.com",
      "wss://theforest.nostr1.com",
      "wss://yabu.me",
      "wss://wot.nostr.party",
      "wss://nostr-pub.semisol.dev",
    ],
  },
  BATCH_CONFIG: {
    REFERENCE_PROCESSOR: {
      BATCH_SIZE: 20,
      BATCH_DELAY: 100,
    },
    SUPPORTED_EVENT_KINDS: [1, 30023, 30030, 30009, 40, 42, 31990],
  },
  BATCH_PROCESSOR_CONFIG: {
    DEFAULT_BATCH_SIZE: 20,
    DEFAULT_BATCH_DELAY: 100,
    DEFAULT_MAX_CACHE_AGE: 1800000, // 30 minutes
    DEFAULT_RELAY_URLS: [],
    // How long to wait for relays to answer a batched lookup (profiles, referenced
    // events). Relays need time to connect; 500ms cut almost every lookup short.
    TIMEOUT_DURATION: 4000,
  },
};

export class ViewerConfig {
  constructor(identifier, relayUrls, colorMode = null) {
    this.identifier = identifier;
    this.relayUrls = relayUrls;
    // Only use the default when colorMode is null
    this.isColorModeEnabled = colorMode === null ? 
      APP_CONFIG.ZAP_CONFIG.DEFAULT_COLOR_MODE : 
      String(colorMode).toLowerCase() === "true";
  }

  static determineColorMode(button) {
    if (!button) return APP_CONFIG.ZAP_CONFIG.DEFAULT_COLOR_MODE;
    if (!button.hasAttribute("data-zap-color-mode")) return APP_CONFIG.ZAP_CONFIG.DEFAULT_COLOR_MODE;
    const colorModeAttr = button.getAttribute("data-zap-color-mode");
    // If the value is neither true nor false, default to true
    if (colorModeAttr.toLowerCase() !== 'true' && colorModeAttr.toLowerCase() !== 'false') {
      return true;
    }
    return colorModeAttr.toLowerCase() === "true";
  }

  static fromButton(button) {
    if (!button) throw new Error(APP_CONFIG.ZAP_CONFIG.ERRORS.BUTTON_NOT_FOUND);
    const colorMode = ViewerConfig.determineColorMode(button);
    return new ViewerConfig(
      button.getAttribute("data-nzv-id"),
      mergeRelays((button.getAttribute("data-relay-urls") || "").split(",")),
      colorMode
    );
  }
}
