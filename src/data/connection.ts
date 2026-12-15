import { betaDeadlines, type Depth } from "../../shared/summary";
import Dexie, { type Table } from "dexie";
import { challengeText } from "../../shared/session";
export interface Pairing {
  id: "browser";
  deviceId: string;
  libraryId: string;
  key: CryptoKey;
}
class ConnectionStore extends Dexie {
  pairing!: Table<Pairing, string>;
  constructor() {
    super("reading-box-connection");
    this.version(1).stores({ pairing: "id" });
  }
}
export const connections = new ConnectionStore();
export class ServiceError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export async function api<T>(
  path: string,
  method = "GET",
  data?: unknown,
  token?: string,
  snapshot?: (order: string | null) => void,
): Promise<T> {
  const headers: Record<string, string> = { "x-reading-box-client": "1" };
  if (data !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = "Session " + token;
  let res: Response;
  try {
    // Generation, one optional format repair and source review each have a
    // service deadline. Let the service report an ambiguous billing outcome.
    const depth =
      path.endsWith("/summary") && (data as { depth?: Depth })?.depth;
    const timeout =
      depth && betaDeadlines[depth]
        ? Math.max(190000, 3 * betaDeadlines[depth].total + 10000)
        : 45000;
    res = await fetch("/api/" + path, {
      method,
      headers,
      body: data === undefined ? undefined : JSON.stringify(data),
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new ServiceError(
      0,
      "offline",
      "Feed service unavailable. Start it on your PC to reconnect.",
    );
  }
  if (
    !res.headers.get("content-type")?.includes("application/json") &&
    res.status !== 204
  )
    throw new ServiceError(
      0,
      "offline",
      "Feed service unavailable. Start it on your PC to reconnect.",
    );
  snapshot?.(res.headers.get("x-reading-box-snapshot"));
  if (!res.ok) {
    const error = await res.json();
    throw new ServiceError(
      res.status,
      error.error,
      error.message ?? "The service could not complete the request.",
    );
  }
  return res.status === 204 ? (undefined as T) : await res.json();
}
const base64 = (v: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(v)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
export async function pairBrowser(code: string) {
  const key = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const spki = base64(await crypto.subtle.exportKey("spki", key.publicKey));
  const info = await api<{ deviceId: string; libraryId: string }>(
    "browser/pair",
    "POST",
    { code: code.trim(), spki },
  );
  const pairing: Pairing = { id: "browser", ...info, key: key.privateKey };
  await connections.pairing.put(pairing);
  try {
    localStorage.setItem("reading-box.library", "subscriptions");
  } catch {
    /* Pairing also works without preference storage. */
  }
  return pairing;
}
export class BrowserSession {
  readonly pairing: Pairing;
  private token?: { accessToken: string; expiresAt: number };
  private signing?: Promise<string>;
  constructor(pairing: Pairing) {
    this.pairing = pairing;
  }
  private async login() {
    const { deviceId, libraryId, key } = this.pairing;
    const { nonce } = await api<{ nonce: string }>(
      "browser/challenge",
      "POST",
      { deviceId },
    );
    const bytes = new TextEncoder().encode(
      challengeText(location.origin, deviceId, nonce),
    );
    const signature = base64(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, bytes),
    );
    const result = await api<{
      libraryId: string;
      accessToken: string;
      expiresAt: number;
    }>("browser/login", "POST", { deviceId, nonce, signature });
    if (result.libraryId !== libraryId)
      throw new ServiceError(
        401,
        "pairing_required",
        "Reconnect this browser to the correct library.",
      );
    this.token = result;
    return result.accessToken;
  }
  private async authenticate() {
    if (this.token && this.token.expiresAt > Date.now() + 5000)
      return this.token.accessToken;
    this.signing ??= this.login().finally(() => {
      this.signing = undefined;
    });
    return this.signing;
  }
  async request<T>(
    path: string,
    method = "GET",
    data?: unknown,
    snapshot?: (order: string | null) => void,
    beforeSend?: () => Promise<void>,
  ): Promise<T> {
    // Pairing and session renewal may take longer than a preference edit.
    // Check immediately before each dispatch, including a 401 retry.
    const token = await this.authenticate();
    if (beforeSend) await beforeSend();
    try {
      return await api<T>(path, method, data, token, snapshot);
    } catch (err) {
      if (!(err instanceof ServiceError) || err.status !== 401) throw err;
      if (this.token?.accessToken === token) this.token = undefined;
      const renewed = await this.authenticate();
      if (beforeSend) await beforeSend();
      return api<T>(path, method, data, renewed, snapshot);
    }
  }
}
