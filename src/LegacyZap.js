import QRCode from "easyqrcodejs";
import {
  nip19,
  nip57,
  generateSecretKey,
  finalizeEvent,
} from "nostr-tools";
import { SimplePool } from "nostr-tools/pool";
import { APP_CONFIG, mergeRelays } from "./AppConfig.js";
import { ensureBrandFonts } from "./fonts.js";
import dialogStyles from "./styles/zap-dialog.css";

// ---------------------------------------------------------------------------
// Storage (localStorage cache)
// ---------------------------------------------------------------------------

const CACHE_PREFIX = "nostrZap.";
const LIGHTNING_URI_KEY = "lightningUri";

const isLocalStorageAvailable = () => typeof localStorage !== "undefined";

const getCachedValue = (key) => {
  if (!isLocalStorageAvailable()) return;
  return localStorage.getItem(`${CACHE_PREFIX}${key}`);
};

const setCachedValue = (key, value) => {
  if (!isLocalStorageAvailable()) return;
  localStorage.setItem(`${CACHE_PREFIX}${key}`, value);
};

const getCachedLightningUri = () => getCachedValue(LIGHTNING_URI_KEY);

const cacheLightningUri = (value) => setCachedValue(LIGHTNING_URI_KEY, value);

// ---------------------------------------------------------------------------
// Nostr helpers (nip19 + nip57)
// ---------------------------------------------------------------------------

export const decodeNpub = (npub) => nip19.decode(npub).data;

const decodeNip19Entity = (nip19Entity) => nip19.decode(nip19Entity).data;

let cachedProfileMetadata = {};

export const getProfileMetadata = async (authorId) => {
  if (cachedProfileMetadata[authorId]) {
    return cachedProfileMetadata[authorId];
  }

  const pool = new SimplePool();
  const relays = Array.isArray(APP_CONFIG?.PROFILE_CONFIG?.RELAYS)
    ? APP_CONFIG.PROFILE_CONFIG.RELAYS
    : [];

  try {
    const ev = await pool.get(relays, {
      authors: [authorId],
      kinds: [0],
    });

    if (ev) cachedProfileMetadata[authorId] = ev;
    return ev;
  } catch (_error) {
    throw new Error("This profile could not be loaded from the relays.");
  } finally {
    pool.close(relays);
  }
};

export const extractProfileMetadataContent = (profileMetadata) =>
  JSON.parse(profileMetadata.content);

export const getZapEndpoint = async (profileMetadata) => {
  const zapEndpoint = await nip57.getZapEndpoint(profileMetadata);

  if (!zapEndpoint) {
    throw new Error("This profile has no Lightning address that accepts zaps.");
  }

  return zapEndpoint;
};

export const isNipO7ExtAvailable = () => {
  return typeof window !== "undefined" && window.nostr !== undefined;
};

const signEvent = async (zapEvent, anon) => {
  if (isNipO7ExtAvailable() && !anon) {
    try {
      return await window.nostr.signEvent(zapEvent);
    } catch (_e) {
      // fail silently and sign event as an anonymous user
    }
  }

  return finalizeEvent(zapEvent, generateSecretKey());
};

const makeZapEvent = async ({
  profile,
  nip19Target,
  amount,
  relays,
  comment,
  anon,
}) => {
  const eventTarget =
    nip19Target && (nip19Target.startsWith("note") || nip19Target.startsWith("nevent"))
      ? decodeNip19Entity(nip19Target)
      : undefined;

  const zapEvent = nip57.makeZapRequest({
    profile,
    event:
      typeof eventTarget === "string"
        ? eventTarget
        : eventTarget && typeof eventTarget === "object" && typeof eventTarget.id === "string"
          ? eventTarget.id
          : undefined,
    amount,
    relays,
    comment,
  });

  const naddrData =
    nip19Target && nip19Target.startsWith("naddr")
      ? decodeNip19Entity(nip19Target)
      : undefined;
  if (naddrData) {
    const relaysStr = naddrData.relays
      ? naddrData.relays.reduce((acc, r) => `${r},${acc}`, "")
      : "";
    zapEvent.tags.push([
      "a",
      `${naddrData.kind}:${naddrData.pubkey}:${naddrData.identifier}`,
      relaysStr,
    ]);
  }

  // add anon tag so apps like damus display zap as anonymous
  if (!isNipO7ExtAvailable() || anon) {
    zapEvent.tags.push(["anon"]);
  }

  return signEvent(zapEvent, anon);
};

export const fetchInvoice = async ({
  zapEndpoint,
  amount,
  comment,
  authorId,
  nip19Target,
  normalizedRelays,
  anon,
}) => {
  const zapEvent = await makeZapEvent({
    profile: authorId,
    nip19Target,
    amount,
    relays: normalizedRelays,
    comment,
    anon,
  });

  let url = `${zapEndpoint}?amount=${amount}&nostr=${encodeURIComponent(
    JSON.stringify(zapEvent)
  )}`;

  if (comment) {
    url = `${url}&comment=${encodeURIComponent(comment)}`;
  }

  const res = await fetch(url);
  const { pr: invoice, reason, status } = await res.json();

  if (invoice) {
    return invoice;
  } else if (status === "ERROR") {
    throw new Error(reason ?? "Unable to fetch invoice");
  } else {
    throw new Error("Unable to fetch invoice");
  }
};

export const listenForZapReceipt = ({ relays, invoice, onSuccess }) => {
  const pool = new SimplePool();
  const fallbackRelays = Array.isArray(APP_CONFIG?.PROFILE_CONFIG?.RELAYS)
    ? APP_CONFIG.PROFILE_CONFIG.RELAYS
    : [];
  const normalizedRelays = Array.from(new Set([...(relays || []), ...fallbackRelays]));
  const since = Math.round(Date.now() / 1000);

  const subcloser = pool.subscribeMany(
    normalizedRelays,
    [
      {
        kinds: [9735],
        since,
      },
    ],
    {
      onevent: (event) => {
        try {
          if (
            event?.tags?.find(
              (t) => t?.[0] === "bolt11" && t?.[1] === invoice
            )
          ) {
            onSuccess();
            subcloser.close();
            pool.close(normalizedRelays);
          }
        } catch (_e) {
          // ignore receipt parsing errors
        }
      },
      onclose: () => {},
    }
  );

  return () => {
    try {
      subcloser.close();
    } finally {
      pool.close(normalizedRelays);
    }
  };
};

// ---------------------------------------------------------------------------
// Events (success notifications)
// ---------------------------------------------------------------------------

const emitZapSuccess = (detail) => {
  if (typeof window === "undefined") return;
  const safeDetail = detail && typeof detail === "object" ? detail : {};

  try {
    window.dispatchEvent(new CustomEvent("nostr-zap:success", { detail: safeDetail }));
  } catch {
    // Fallback for older browser environments.
    try {
      const ev = document.createEvent("CustomEvent");
      ev.initCustomEvent("nostr-zap:success", false, false, safeDetail);
      window.dispatchEvent(ev);
    } catch {
      // ignore
    }
  }

  // Also emit from the originating element when provided.
  if (safeDetail?.targetEl && safeDetail.targetEl.dispatchEvent) {
    try {
      safeDetail.targetEl.dispatchEvent(
        new CustomEvent("nostr-zap:success", { detail: safeDetail, bubbles: true })
      );
    } catch {
      // ignore
    }
  }
};

// ---------------------------------------------------------------------------
// Legacy embedded zap dialog (UI)
// ---------------------------------------------------------------------------

let shadow = null;
let legacyHost = null;

const hexToRgb = (hex) => {
  hex = hex.replace(/^#/, "");

  if (hex.length === 3) {
    hex = hex
      .split("")
      .map((char) => char + char)
      .join("");
  }

  const bigint = parseInt(hex, 16);
  const r = (bigint >> 16) & 255;
  const g = (bigint >> 8) & 255;
  const b = bigint & 255;

  return { r, g, b };
};
const getBrightness = ({ r, g, b }) => {
  return (r * 299 + g * 587 + b * 114) / 1000;
};

const getContrastingTextColor = (hex) => {
  const rgb = hexToRgb(hex);
  const brightness = getBrightness(rgb);
  return brightness < 128 ? "#fff" : "#000";
};

const escapeHtml = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]
  );

const safeHttpUrl = (url) => {
  if (!url || typeof url !== "string") return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.href
      : null;
  } catch {
    return null;
  }
};

const formatSats = (sats) => Number(sats).toLocaleString("en-US");

// Line icons, 1.6px stroke (sized and coloured by .nz-icon in zap-dialog.css).
const ICON_PATHS = {
  close: '<path d="M6 6l12 12M18 6L6 18" />',
  bolt: '<path d="M13 2L4.5 13.5H11l-1 8.5 8.5-11.5H12z" />',
  copy:
    '<rect x="9" y="9" width="11" height="11" rx="2.5" /><path d="M5.5 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v.5" />',
  check: '<path d="M20 6L9 17l-5-5" />',
  chevron: '<path d="M6 9l6 6 6-6" />',
  alert: '<circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.5h.01" />',
};

const icon = (name) =>
  `<svg class="nz-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICON_PATHS[name]}</svg>`;

const closeButtonHtml = `<button class="close-button" type="button" aria-label="Close">${icon("close")}</button>`;

const buildHeaderHtml = ({ name, picture, idText }) => {
  const displayName = (name || "").trim() || "Nostr user";
  const initial = Array.from((name || "").trim())[0];
  const pictureUrl = safeHttpUrl(picture);

  return `
      <div class="nz-avatar">
        ${
          initial
            ? `<span aria-hidden="true">${escapeHtml(initial.toUpperCase())}</span>`
            : icon("bolt")
        }
        ${
          pictureUrl
            ? `<img src="${escapeHtml(pictureUrl)}" alt="" width="72" height="72" referrerpolicy="no-referrer" />`
            : ""
        }
      </div>
      <p class="nz-eyebrow">Send a zap to</p>
      <h2 class="nz-name" dir="auto">${escapeHtml(displayName)}</h2>
      <p class="nz-id">${escapeHtml(idText)}</p>
    `;
};

// If the profile picture fails to load, drop it so the initial underneath shows.
const hydrateAvatar = (container) => {
  container.querySelectorAll(".nz-avatar img").forEach((img) => {
    img.addEventListener("error", () => img.remove(), { once: true });
  });
};

const bindCloseButton = (dialog) => {
  dialog.querySelector(".close-button")?.addEventListener("click", function () {
    dialog.close();
  });
};

const renderDialog = (htmlStrTemplate) => {
  const dialog = document.createElement("dialog");

  dialog.classList.add("nostr-zap-dialog");
  dialog.innerHTML = htmlStrTemplate;

  // close dialog on backdrop click
  dialog.addEventListener("click", function (event) {
    // Clicks on anything inside the dialog (including native <select> popups,
    // which report coordinates outside the dialog) never count as backdrop clicks.
    if (event.target !== dialog) return;

    const { clientX, clientY } = event;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();

    if (clientX === 0 && clientY === 0) {
      return;
    }

    if (
      clientX < left ||
      clientX > right ||
      clientY < top ||
      clientY > bottom
    ) {
      dialog.close();
    }
  });

  // A client-side router may have replaced <body> and dropped the host with it.
  if (legacyHost && !legacyHost.isConnected) {
    document.body.appendChild(legacyHost);
  }
  shadow.appendChild(dialog);

  return dialog;
};

const showSuccessAndClose = (dialog, message = "Payment successful") => {
  try {
    if (!dialog) return;
    // Avoid double overlays
    if (dialog.querySelector(".success-overlay")) return;

    const overlay = document.createElement("div");
    overlay.className = "success-overlay";
    overlay.innerHTML = `
      <div class="success-card" role="status" aria-live="polite">
        <div class="success-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <path class="success-check" d="M20 6L9 17l-5-5" />
          </svg>
        </div>
        <div class="success-title">${escapeHtml(message)}</div>
        <div class="success-sub">Closing in 3 seconds</div>
      </div>
    `;

    dialog.appendChild(overlay);

    // Trigger CSS transition
    requestAnimationFrame(() => {
      overlay.classList.add("show");
    });

    setTimeout(() => {
      try {
        dialog.close();
      } catch {
        // ignore
      }
    }, 3000);
  } catch {
    // If anything goes wrong, fall back to closing.
    try {
      dialog.close();
    } catch {
      // ignore
    }
  }
};

const ctaStyleAttr = (buttonColor) =>
  buttonColor && /^#?[0-9a-f]{3}([0-9a-f]{3})?$/i.test(buttonColor.trim())
    ? `style="background-color: ${
        buttonColor.trim().startsWith("#") ? buttonColor.trim() : `#${buttonColor.trim()}`
      }; color: ${getContrastingTextColor(buttonColor.trim())}; box-shadow: none"`
    : "";

const renderInvoiceDialog = ({
  dialogHeader,
  invoice,
  relays,
  buttonColor,
  successDetail,
}) => {
  const cachedLightningUri = getCachedLightningUri();
  const options = [
    { label: "Default wallet", value: "lightning:" },
    { label: "Strike", value: "strike:lightning:" },
    { label: "Cash App", value: "https://cash.app/launch/lightning/" },
    { label: "Muun", value: "muun:" },
    { label: "Blue Wallet", value: "bluewallet:lightning:" },
    { label: "Wallet of Satoshi", value: "walletofsatoshi:lightning:" },
    { label: "Zebedee", value: "zebedee:lightning:" },
    { label: "Zeus LN", value: "zeusln:lightning:" },
    { label: "Phoenix", value: "phoenix://" },
    { label: "Breez", value: "breez:" },
    { label: "Bitcoin Beach", value: "bitcoinbeach://" },
    { label: "Blixt", value: "blixtwallet:lightning:" },
    { label: "River", value: "river://" },
  ];
  const amountSats = Number(successDetail?.amountSats);

  const invoiceDialog = renderDialog(`
        ${closeButtonHtml}
        <div class="dialog-header-container nz-compact">${dialogHeader}</div>
        ${
          amountSats > 0
            ? `<p class="nz-invoice-amount">${formatSats(amountSats)} <small>sats</small></p>`
            : ""
        }
        <div class="nz-qr-panel">
          <div class="qrcode" role="button" tabindex="0" aria-label="Copy invoice">
            <div class="overlay" aria-hidden="true">${icon("check")}<span>Invoice copied</span></div>
          </div>
          <div class="nz-status" role="status">
            <span class="nz-pulse" aria-hidden="true"></span>
            <span>Waiting for payment</span>
          </div>
        </div>
        <div class="nz-invoice-actions">
          <button class="nz-copy-button" type="button">${icon("copy")}<span>Copy invoice</span></button>
          <div class="nz-select-wrap">
            <select name="lightning-wallet" aria-label="Wallet">
              ${options
                .map(
                  ({ label, value }) =>
                    `<option value="${value}" ${
                      cachedLightningUri === value ? "selected" : ""
                    }>${label}</option>`
                )
                .join("")}
            </select>
            ${icon("chevron")}
          </div>
        </div>
        <button class="cta-button nz-invoice-cta" type="button" ${ctaStyleAttr(buttonColor)}>Open wallet</button>
      `);

  hydrateAvatar(invoiceDialog);

  const qrCodeEl = invoiceDialog.querySelector(".qrcode");
  const lightningWalletEl = invoiceDialog.querySelector(
    'select[name="lightning-wallet"]'
  );
  const ctaButtonEl = invoiceDialog.querySelector(".cta-button");
  const copyButtonEl = invoiceDialog.querySelector(".nz-copy-button");
  const copyLabelEl = copyButtonEl.querySelector("span");
  const overlayEl = qrCodeEl.querySelector(".overlay");
  const closePool = listenForZapReceipt({
    relays,
    invoice,
    onSuccess: () => {
      emitZapSuccess({
        ...(successDetail || {}),
        invoice,
        successSource: "receipt",
      });
      showSuccessAndClose(invoiceDialog, "Zap received");
    },
  });

  // eslint-disable-next-line no-new
  new QRCode(qrCodeEl, {
    text: invoice,
    width: 240,
    height: 240,
    quietZone: 4,
    colorDark: "#06132a",
    colorLight: "#ffffff",
    correctLevel: QRCode.CorrectLevel.M,
  });

  let copiedTimer = null;
  const copyInvoice = async () => {
    try {
      await navigator.clipboard.writeText(invoice);
    } catch {
      copyLabelEl.textContent = "Copy failed";
      setTimeout(() => {
        copyLabelEl.textContent = "Copy invoice";
      }, 2000);
      return;
    }
    overlayEl.classList.add("show");
    copyLabelEl.textContent = "Copied";
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      overlayEl.classList.remove("show");
      copyLabelEl.textContent = "Copy invoice";
    }, 2000);
  };

  qrCodeEl.addEventListener("click", copyInvoice);
  qrCodeEl.addEventListener("keydown", function (event) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      copyInvoice();
    }
  });
  copyButtonEl.addEventListener("click", copyInvoice);

  ctaButtonEl.addEventListener("click", function () {
    cacheLightningUri(lightningWalletEl.value);
    window.location.href = `${lightningWalletEl.value}${invoice}`;
  });

  invoiceDialog.addEventListener("close", function () {
    clearTimeout(copiedTimer);
    closePool();
    invoiceDialog.remove();
  });

  bindCloseButton(invoiceDialog);

  return invoiceDialog;
};

const renderErrorDialog = (error, npub) => {
  const message =
    (error && typeof error === "object" && error.message) ||
    (typeof error === "string" && error) ||
    "Something went wrong. Please try again.";

  const errorDialog = renderDialog(`
    ${closeButtonHtml}
    <div class="nz-state-icon" aria-hidden="true">${icon("alert")}</div>
    <h2 class="nz-state-title">This zap could not be sent</h2>
    <p class="error-message" role="alert">${escapeHtml(message)}</p>
    <a class="cta-button" href="https://nosta.me/${encodeURIComponent(
      npub || ""
    )}" target="_blank" rel="noreferrer noopener">View Nostr profile</a>
  `);

  errorDialog.addEventListener("close", function () {
    errorDialog.remove();
  });

  bindCloseButton(errorDialog);

  return errorDialog;
};

const PRESET_AMOUNTS = [
  { value: 21, label: "21" },
  { value: 69, label: "69" },
  { value: 210, label: "210" },
  { value: 420, label: "420" },
  { value: 1337, label: "1,337" },
  { value: 5000, label: "5k" },
  { value: 10000, label: "10k" },
  { value: 21000, label: "21k" },
  { value: 100000, label: "100k" },
  { value: 1000000, label: "1M" },
];

const renderAmountDialog = async ({
  npub,
  nip19Target,
  relays,
  buttonColor,
  anon,
  noteId,
  naddr,
  fixedAmountSats,
  fixedAmount,
  targetEl,
}) => {
  const truncateNip19Entity = (hex) =>
    `${hex.substring(0, 12)}...${hex.substring(hex.length - 12)}`;

  // Relays named on the button come first; the app's default relays are always included.
  const normalizedRelays = relays
    ? mergeRelays(relays.split(","))
    : (Array.isArray(APP_CONFIG?.PROFILE_CONFIG?.RELAYS)
        ? APP_CONFIG.PROFILE_CONFIG.RELAYS
        : []);

  const authorId = decodeNpub(npub);
  const metadataPromise = getProfileMetadata(authorId);

  const getDialogHeader = async () => {
    const meta = await metadataPromise;
    if (!meta) {
      throw new Error("This profile was not found on the relays.");
    }
    const { picture, display_name, name } = extractProfileMetadataContent(meta);

    return buildHeaderHtml({
      name: display_name || name,
      picture,
      idText: truncateNip19Entity(nip19Target || npub),
    });
  };

  const amountDialog = renderDialog(`
      ${closeButtonHtml}
      <div class="dialog-header-container">
        <div class="nz-avatar skeleton-placeholder"></div>
        <div class="nz-name skeleton-placeholder"></div>
        <div class="nz-id skeleton-placeholder"></div>
      </div>
      <form novalidate>
        <div class="nz-amount-panel">
          <span class="nz-label">Amount</span>
          <div class="nz-amount-row">
            <input name="amount" type="number" inputmode="numeric" min="1" step="1"
              placeholder="0" aria-label="Amount in sats" autocomplete="off" required />
            <span class="nz-unit" aria-hidden="true">sats</span>
          </div>
          <div class="preset-zap-options-container" role="group" aria-label="Quick amounts">
            ${PRESET_AMOUNTS.map(
              ({ value, label }) =>
                `<button type="button" data-value="${value}" aria-pressed="false" aria-label="${formatSats(
                  value
                )} sats">${label}</button>`
            ).join("")}
          </div>
        </div>
        <input name="comment" dir="auto" maxlength="280" autocomplete="off"
          placeholder="Add a comment (optional)" aria-label="Comment (optional)" />
        <p class="nz-sender" role="status"></p>
        <div class="form-actions">
          <button class="cancel-button" type="button">Cancel</button>
          <button class="cta-button" ${ctaStyleAttr(buttonColor)} type="submit" disabled></button>
        </div>
      </form>
    `);

  const presetButtonsContainer = amountDialog.querySelector(
    ".preset-zap-options-container"
  );
  const presetButtons = Array.from(presetButtonsContainer.querySelectorAll("button"));
  const form = amountDialog.querySelector("form");
  const amountInput = amountDialog.querySelector('input[name="amount"]');
  const amountLabel = amountDialog.querySelector(".nz-label");
  const commentInput = amountDialog.querySelector('input[name="comment"]');
  const zapButtton = amountDialog.querySelector('button[type="submit"]');
  const cancelButton = amountDialog.querySelector('.cancel-button');
  const senderNote = amountDialog.querySelector(".nz-sender");

  // Tell the sender whether their profile will appear next to the zap. Without a
  // Nostr signer the zap request is signed with a throwaway key, so the zap is
  // listed as anonymous.
  const updateSenderNote = () => {
    if (!senderNote) return;
    const signed = isNipO7ExtAvailable() && !anon;
    senderNote.classList.toggle("is-anonymous", !signed);
    senderNote.textContent = signed
      ? "Your Nostr profile will be shown with this zap."
      : anon
        ? "This zap will be sent anonymously."
        : "No Nostr signer found, so this zap will be anonymous. Use a Nostr extension to show your profile.";
  };
  updateSenderNote();
  // Extensions can add window.nostr shortly after the page loads.
  setTimeout(updateSenderNote, 1500);
  const dialogHeaderContainer = amountDialog.querySelector(
    ".dialog-header-container"
  );

  const handleError = (error) => {
    amountDialog.close();
    const errorDialog = renderErrorDialog(error, npub);
    errorDialog.showModal();
  };

  let isProfileReady = false;

  const getAmountSats = () => {
    const value = Number(amountInput.value);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  };

  const renderZapButton = () => {
    const sats = getAmountSats();
    zapButtton.innerHTML = `${icon("bolt")}<span>${
      sats > 0 ? `Zap ${formatSats(sats)} sats` : "Zap"
    }</span>`;
  };
  const syncPresetButtons = () => {
    const current = String(getAmountSats());
    presetButtons.forEach((button) => {
      button.setAttribute(
        "aria-pressed",
        String(button.getAttribute("data-value") === current)
      );
    });
  };
  const setZapButtonToLoadingState = () => {
    zapButtton.disabled = true;
    zapButtton.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>Creating invoice</span>`;
  };
  const setZapButtonToDefaultState = () => {
    zapButtton.disabled = !isProfileReady;
    renderZapButton();
  };
  const setAmountValue = (value) => {
    amountInput.value = value;
    renderZapButton();
    syncPresetButtons();
  };

  renderZapButton();

  getDialogHeader()
    .then((htmlString) => {
      dialogHeaderContainer.innerHTML = htmlString;
      hydrateAvatar(dialogHeaderContainer);
      isProfileReady = true;
      zapButtton.disabled = false;
    })
    .catch(handleError);

  // Optional fixed amount mode (used by zapwalls / paywalled content)
  const parsedFixedSats = Number(fixedAmountSats);
  const isFixedAmount =
    !!fixedAmount && Number.isFinite(parsedFixedSats) && parsedFixedSats > 0;
  const applyFixedAmount = () => {
    if (!isFixedAmount) return;
    presetButtonsContainer.style.display = "none";
    amountLabel.textContent = "Price";
    amountInput.readOnly = true;
    amountInput.setAttribute("aria-readonly", "true");
    setAmountValue(String(parsedFixedSats));
  };
  applyFixedAmount();

  amountInput.addEventListener("input", function () {
    renderZapButton();
    syncPresetButtons();
  });

  amountDialog.addEventListener("close", function () {
    form.reset();
    setZapButtonToDefaultState();
    syncPresetButtons();
    // form.reset() also clears a fixed price; put it back for the next open.
    applyFixedAmount();
  });

  bindCloseButton(amountDialog);

  cancelButton?.addEventListener("click", function () {
    amountDialog.close();
  });

  presetButtonsContainer.addEventListener("click", function (event) {
    const button = event.target.closest("button");
    if (button) {
      setAmountValue(button.getAttribute("data-value"));
      amountInput.focus();
    }
  });

  const zapEndpoint = metadataPromise.then(getZapEndpoint);
  // Failures are reported when the form is submitted; avoid an unhandled rejection before that.
  zapEndpoint.catch(() => {});

  form.addEventListener("submit", async function (event) {
    event.preventDefault();

    const amountSats = getAmountSats();
    if (amountSats <= 0) {
      amountInput.focus();
      return;
    }

    setZapButtonToLoadingState();

    const amount = amountSats * 1000;
    const comment = commentInput.value;

    try {
      const invoice = await fetchInvoice({
        zapEndpoint: await zapEndpoint,
        amount,
        comment,
        authorId,
        nip19Target,
        normalizedRelays,
        anon,
      });

      const showInvoiceDialog = async () => {
        const invoiceDialog = renderInvoiceDialog({
          dialogHeader: await getDialogHeader(),
          invoice,
          relays: normalizedRelays,
          buttonColor,
          successDetail: {
            targetEl,
            npub,
            noteId,
            naddr,
            nip19Target,
            relays: normalizedRelays,
            amountSats,
            amountMsats: amount,
            comment,
            anon,
          },
        });
        const openWalletButton = invoiceDialog.querySelector(".cta-button");

        amountDialog.close();
        invoiceDialog.showModal();
        openWalletButton.focus();
      };

      if (window.webln) {
        try {
          await window.webln.enable();
          const payResult = await window.webln.sendPayment(invoice);

          // Some WebLN providers return a payment response that may include a preimage.
          // This is optional and wallet-dependent.
          const preimage =
            payResult?.preimage ||
            payResult?.paymentPreimage ||
            payResult?.payment_preimage ||
            null;
          emitZapSuccess({
            targetEl,
            npub,
            noteId,
            naddr,
            nip19Target,
            relays: normalizedRelays,
            amountSats,
            amountMsats: amount,
            comment,
            anon,
            invoice,
            successSource: "webln",
            preimage,
          });
          // WebLN paid successfully: show feedback before closing.
          setZapButtonToDefaultState();
          showSuccessAndClose(amountDialog, "Zap sent");
        } catch (_e) {
          showInvoiceDialog();
        }
      } else {
        showInvoiceDialog();
      }
    } catch (error) {
      handleError(error);
    }
  });

  return amountDialog;
};

export const init = async ({
  npub,
  noteId,
  naddr,
  relays,
  cachedAmountDialog,
  buttonColor,
  anon,
  fixedAmountSats,
  fixedAmount,
  targetEl,
}) => {
  let amountDialog = cachedAmountDialog;

  try {
    if (!amountDialog) {
      amountDialog = await renderAmountDialog({
        npub,
        nip19Target: naddr ? naddr : noteId,
        relays,
        buttonColor,
        anon,
        noteId,
        naddr,
        fixedAmountSats,
        fixedAmount,
        targetEl,
      });
    }

    // Calls made through the JS API skip the button click handler that sets the theme.
    applySystemThemeIfUnset();
    amountDialog.showModal();

    if (!window.matchMedia("(max-height: 932px)").matches) {
      const amountEl = amountDialog.querySelector('input[name="amount"]');
      // Some browsers scroll the page when focusing an element inside a <dialog>.
      // preventScroll avoids the jump (fallback to normal focus if unsupported).
      try {
        amountEl?.focus({ preventScroll: true });
      } catch {
        amountEl?.focus();
      }
    }

    return amountDialog;
  } catch (error) {
    if (amountDialog) {
      amountDialog.close();
    }
    const errorDialog = renderErrorDialog(error, npub);
    errorDialog.showModal();
  }
};

export const initTarget = (targetEl) => {
  let cachedAmountDialog = null;
  let cachedParams = null;

  targetEl.addEventListener("click", async function (event) {
    const prevScrollX = window.scrollX || 0;
    const prevScrollY = window.scrollY || 0;

    // Prevent default actions that can cause the page to jump/scroll (e.g. <a href="#">,
    // <button> inside a <form>, etc.). The zap UI is fully handled in JS.
    if (event?.preventDefault) event.preventDefault();
    // Apply theme (data-theme="light"|"dark" on the zap button). Defaults to system.
    try {
      const explicit = (targetEl.getAttribute("data-theme") || "").toLowerCase();
      const system = (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches)
        ? "dark"
        : "light";
      const theme = (explicit === "light" || explicit === "dark") ? explicit : system;
      if (legacyHost) {
        legacyHost.classList.remove("theme-light", "theme-dark");
        legacyHost.classList.add(theme === "dark" ? "theme-dark" : "theme-light");
      }
    } catch {
      // ignore theme errors
    }

    const npub = targetEl.getAttribute("data-npub");
    const noteId = targetEl.getAttribute("data-note-id");
    const naddr = targetEl.getAttribute("data-naddr");
    const relays = targetEl.getAttribute("data-relays");
    const buttonColor = targetEl.getAttribute("data-button-color");
    const anon = targetEl.getAttribute("data-anon") === "true";

    // Optional fixed amount mode
    const fixedAmountSats =
      targetEl.getAttribute("data-amount") ||
      targetEl.getAttribute("data-amount-sats") ||
      "";
    const fixedAmount =
      targetEl.getAttribute("data-fixed-amount") === "true" ||
      targetEl.getAttribute("data-amount-fixed") === "true";

    if (cachedParams) {
      if (
        cachedParams.npub !== npub ||
        cachedParams.noteId !== noteId ||
        cachedParams.naddr !== naddr ||
        cachedParams.relays !== relays ||
        cachedParams.buttonColor !== buttonColor ||
        cachedParams.anon !== anon ||
        cachedParams.fixedAmountSats !== fixedAmountSats ||
        cachedParams.fixedAmount !== fixedAmount
      ) {
        cachedAmountDialog = null;
      }
    }

    cachedParams = {
      npub,
      noteId,
      naddr,
      relays,
      buttonColor,
      anon,
      fixedAmountSats,
      fixedAmount,
    };

    cachedAmountDialog = await init({
      npub,
      noteId,
      naddr,
      relays,
      cachedAmountDialog,
      buttonColor,
      anon,
      fixedAmountSats,
      fixedAmount,
      targetEl,
    });

    // Extra safety: keep the page scroll position stable after opening the dialog.
    // (Some browser/UA combos still jump due to focus handling.)
    setTimeout(() => {
      try {
        window.scrollTo(prevScrollX, prevScrollY);
      } catch {
        // ignore
      }
    }, 0);
  });
};

export const initTargets = (selector) => {
  document.querySelectorAll(selector || "[data-npub]").forEach(initTarget);
};

const applySystemThemeIfUnset = () => {
  if (!legacyHost) return;
  if (
    legacyHost.classList.contains("theme-light") ||
    legacyHost.classList.contains("theme-dark")
  ) {
    return;
  }
  const prefersDark =
    typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  legacyHost.classList.add(prefersDark ? "theme-dark" : "theme-light");
};

export const injectCSS = () => {
  if (typeof document === "undefined") return;
  if (shadow) return; // already injected

  const styleElement = document.createElement("style");
  styleElement.textContent = String(dialogStyles);

  const host = document.createElement("div");
  document.body.appendChild(host);
  legacyHost = host;
  shadow = host.attachShadow({ mode: "open" });
  shadow.appendChild(styleElement);

  ensureBrandFonts();
};

export const autoInitializeZapButtons = () => {
  if (typeof document === "undefined") return;

  const run = () => {
    injectCSS();
    initTargets();
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", run, { once: true });
  } else {
    run();
  }
};

// Convenience for apps that want to skip the dialog in NIP-07 environments.
export const canUseNip07 = () => isNipO7ExtAvailable();

// ---------------------------------------------------------------------------
// Back-compat exports (old "nostr-zap" surface)
// ---------------------------------------------------------------------------

export {
  init as zapInit,
  initTarget as zapInitTarget,
  initTargets as zapInitTargets,
  injectCSS as zapInjectCSS,
};

// Back-compat object shape (similar to the original nostr-zap package)
export const nostrZap = {
  init,
  initTarget,
  initTargets,
  injectCSS,
  autoInitializeZapButtons,
  canUseNip07,
};

export const attachNostrZapToWindow = () => {
  if (typeof window === "undefined") return;
  window.nostrZap = nostrZap;
};

export const autoInitialize = () => {
  attachNostrZapToWindow();
  autoInitializeZapButtons();
};
