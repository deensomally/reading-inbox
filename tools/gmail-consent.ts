import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { exchange, gmailScope, type Client } from "../service/gmail-api.ts";

export async function authorise(
  client: Client,
  open: (url: string) => Promise<void>,
  transport = fetch,
) {
  const verifier = randomBytes(48).toString("base64url");
  const state = randomBytes(32).toString("base64url");
  const signal = AbortSignal.timeout(180000);
  const server = createServer({ requestTimeout: 10000, headersTimeout: 10000 });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening", { signal });
    const address = server.address();
    if (!address || typeof address === "string") throw Error();
    const host = "127.0.0.1:" + address.port,
      redirect_uri = "http://" + host + "/";
    const result = Promise.withResolvers<string>();
    server.on("request", (req, res) => {
      const params = new URLSearchParams(req.url?.slice(2));
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Referrer-Policy", "no-referrer");
      if (
        req.method !== "GET" ||
        req.headers.host !== host ||
        !req.url?.startsWith("/?") ||
        params.get("state") !== state
      ) {
        res.writeHead(400).end("Invalid return address.");
        return;
      }
      res.end(
        "Return to the Reading Box window to check the connection. You can close this tab.",
      );
      result.resolve(params.get("code") ?? "");
    });
    signal.addEventListener("abort", () => result.resolve(""), { once: true });
    const query = new URLSearchParams({
      client_id: client.client_id,
      scope: gmailScope,
      redirect_uri,
      state,
      response_type: "code",
      access_type: "offline",
      prompt: "select_account consent",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    });
    await open("https://accounts.google.com/o/oauth2/v2/auth?" + query);
    const code = await result.promise;
    if (!code) throw Error();
    return await exchange(
      client,
      { code, code_verifier: verifier, redirect_uri },
      signal,
      transport,
    );
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
