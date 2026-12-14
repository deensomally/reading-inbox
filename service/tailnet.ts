import type { IncomingHttpHeaders } from "node:http";
import type { Plugin } from "vite";

export interface Tailnet {
  host: string;
  login: string;
}

export function tailnetConfig(
  env: NodeJS.ProcessEnv,
  localReader: boolean,
): Tailnet | undefined {
  const host = env.READING_BOX_TAILNET_HOST;
  const login = env.READING_BOX_TAILNET_LOGIN;
  if (host === undefined && login === undefined) return;
  if (
    !localReader ||
    !host ||
    !login ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$/.test(
      host,
    ) ||
    !/^[\x21-\x7e]{1,254}$/.test(login) ||
    login.includes(",")
  )
    throw Error(
      "Private access needs the local Qwen reader, an exact lowercase machine.tailnet.ts.net hostname and the owner's Tailscale login.",
    );
  return { host, login };
}

// Serve preserves Host, replaces the forwarded headers and strips caller-supplied
// identity. Both HTTP listeners must remain on the trusted PC's loopback.
export function readerOrigin(h: IncomingHttpHeaders, tailnet?: Tailnet) {
  const host = h.host ?? "";
  if (h["tailscale-funnel-request"] !== undefined) return;
  if (
    tailnet &&
    host === tailnet.host &&
    h["x-forwarded-host"] === host &&
    h["x-forwarded-proto"] === "https" &&
    h["tailscale-user-login"] === tailnet.login
  )
    return "https://" + host;
  if (
    /^(?:localhost|127\.0\.0\.1)(?::[0-9]{1,5})?$/i.test(host) &&
    h["x-forwarded-host"] === undefined &&
    h["x-forwarded-proto"] === undefined &&
    h["tailscale-user-login"] === undefined
  )
    return "http://" + host;
}

// Apply the same restriction before the preview server serves the PWA shell
// or proxies /api. No Vite development server is needed on either device.
export function privateReader(tailnet: Tailnet): Plugin {
  return {
    name: "reading-box-private-reader",
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        res.setHeader("X-Frame-Options", "DENY");
        res.setHeader("Referrer-Policy", "no-referrer");
        if (!readerOrigin(req.headers, tailnet)) {
          res.writeHead(403, { "Cache-Control": "no-store" }).end();
          return;
        }
        next();
      });
    },
  };
}
