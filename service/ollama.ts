import { request } from "node:http";

// Connect to the loopback socket directly, including on machines with an HTTPS
// proxy. Never forward a redirect, article text or an Ollama request off-device.
export const localRoot = "http://127.0.0.1:11434";
export const localTransport: typeof fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  if (
    url.origin !== localRoot ||
    ![
      "/api/chat",
      "/api/show",
      "/api/tags",
      "/api/ps",
      "/api/generate",
    ].includes(url.pathname)
  )
    throw Error("Expected a local Ollama endpoint.");
  return new Promise<Response>((resolve, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port: 11434,
        path: url.pathname,
        method: init.method ?? "GET",
        headers: Object.fromEntries(new Headers(init.headers)),
        signal: init.signal ?? undefined,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("error", reject);
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 2 * 1024 * 1024)
            res.destroy(Error("Ollama response is too large."));
          else chunks.push(chunk);
        });
        res.on("end", () =>
          resolve(
            new Response(
              [204, 205, 304].includes(res.statusCode ?? 0)
                ? null
                : Buffer.concat(chunks).toString("utf8"),
              {
                status: res.statusCode ?? 502,
              },
            ),
          ),
        );
      },
    );
    req.on("error", reject);
    req.end(init.body);
  });
};
