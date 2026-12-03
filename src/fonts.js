// Brand typefaces (SBC): Bricolage Grotesque for headings, Inter for text,
// Vazirmatn for Arabic and Persian.
//
// @font-face rules declared inside a shadow root are ignored by browsers, so the
// stylesheet has to live in the host document. It is added once.
//
// Opt out with <html data-nostr-zap-fonts="off"> (the dialogs then fall back to
// whichever of these fonts the page already provides, or the system font).

const FONT_LINK_ID = "nostr-zap-fonts";
const FONT_STYLESHEET_URL =
  "https://fonts.googleapis.com/css2" +
  "?family=Bricolage+Grotesque:opsz,wght@12..96,600" +
  "&family=Inter:opsz,wght@14..32,500;14..32,600" +
  "&family=Vazirmatn:wght@500;600" +
  "&display=swap";

export const ensureBrandFonts = () => {
  if (typeof document === "undefined" || !document.head) return;
  if (document.getElementById(FONT_LINK_ID)) return;

  const setting = (
    document.documentElement.getAttribute("data-nostr-zap-fonts") || ""
  ).toLowerCase();
  if (setting === "off" || setting === "false") return;

  const link = document.createElement("link");
  link.id = FONT_LINK_ID;
  link.rel = "stylesheet";
  link.href = FONT_STYLESHEET_URL;
  document.head.appendChild(link);
};
