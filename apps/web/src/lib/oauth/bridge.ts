import { clientIp } from "@/lib/clientIp";
import { toReqRes, toFetchResponse } from "fetch-to-node";
import { oauthOrigin } from "./origin";

// Web Request ↔ Node req/res bridge for oidc-provider (a Koa/Node-http
// framework) inside App Router route handlers. fetch-to-node leaves req.socket
// null, but Koa's request.protocol/ip read socket.encrypted/remoteAddress — TLS
// terminates upstream (provider.proxy=true), so a non-encrypted stub is correct;
// the canonical scheme comes from x-forwarded-proto. defineProperty, not assignment
// (fetch-to-node's socket setter throws).
export function toNode(request: Request) {
  // Koa trusts forwarded headers with provider.proxy=true. Pin its URL inputs
  // before bridging: oidc-provider derives discovery and resume URLs from ctx.href,
  // even when its issuer and our consent URL are already configured explicitly.
  const origin = new URL(oauthOrigin(request.url));
  const headers = new Headers(request.headers);
  headers.set("host", origin.host);
  headers.set("x-forwarded-host", origin.host);
  headers.set("x-forwarded-proto", origin.protocol.slice(0, -1));
  headers.set("x-forwarded-port", origin.port || (origin.protocol === "https:" ? "443" : "80"));
  headers.delete("forwarded");
  const { req, res } = toReqRes(new Request(request, { headers }));
  Object.defineProperty(req, "socket", {
    configurable: true,
    value: {
      encrypted: false,
      remoteAddress: clientIp(request.headers) ?? "127.0.0.1",
    },
  });
  return { req, res };
}

export { toFetchResponse };
