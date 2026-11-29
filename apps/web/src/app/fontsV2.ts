import localFont from "next/font/local";

// Direction D's two voices (01 §5), for the v2 tree and the record room. Loaded only where imported, so v1 pages don't pay for them.
// WOFF2 cuts with a Latin subset (src/app/fonts/README.md). Only the UI face is preloaded: Literata is for transcribed
// text, which most boards show below the fold or not at all, so it loads when a paper line first renders.
export const franklin = localFont({
  src: "./fonts/LibreFranklin-latin.woff2",
  weight: "100 900",
  variable: "--font-libre-franklin",
  display: "swap",
  preload: true,
});
export const literata = localFont({
  src: "./fonts/Literata-latin.woff2",
  weight: "200 900",
  variable: "--font-literata",
  display: "swap",
  preload: false,
});
