import { franklin, literata } from "@/app/fontsV2";

/**
 * The transfer claim page is Direction D for everyone, like the record room: the buyer may have no account yet. A light
 * binder whatever the viewer's theme; it covers the v1 chrome the root layout draws, and scrolls itself.
 */
export default function TransferLayout({ children }: { children: React.ReactNode }) {
  return (
    <div data-ui="v2" data-theme="light" className={`v2-root ${franklin.variable} ${literata.variable}`} style={{ overflowY: "auto" }}>
      {children}
    </div>
  );
}
