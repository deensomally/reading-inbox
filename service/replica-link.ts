import {
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import { execFileSync } from "node:child_process";
import { request } from "node:https";
import { FeedError, digest } from "./types.ts";
import { requirePeer, uuid } from "./replica-records.ts";
import type { Journal } from "./replica-log.ts";
import type { Operation } from "./replica.ts";

const secret = () => randomBytes(32).toString("base64url");
const denied = () =>
  new FeedError(
    "unpaired_replica",
    "Service pairing expired or was revoked. Pair the installation again.",
    401,
  );
export const maxBytes = 16 * 1024 * 1024;
type Peer = { id: string; publicKey: string; until: number };
type Pair = { id: string; priv: string };
export type Wire =
  | {
      action: "pair";
      code: string;
      client: string;
      publicKey: string;
      home?: string;
    }
  | { action: "challenge"; client: string }
  | { action: "login"; client: string; nonce: string; signature: string }
  | { action: "exchange"; client: string; session: string; op: Operation };
export type Send = (message: Wire, signal: AbortSignal) => Promise<unknown>;

function proof(host: string, client: string, nonce: string) {
  return Buffer.from(
    JSON.stringify(["reading-box-replica-v1", host, client, nonce]),
  );
}

// Protect the laptop's separate Ed25519 key with Windows DPAPI. No secrets
// are put on the command line. Other OSes use the private service directory.
function protect(value: string, encrypt: boolean) {
  if (process.platform !== "win32") return value;
  const mode = encrypt ? "Protect" : "Unprotect";
  const script = `$ErrorActionPreference='Stop'
  Add-Type -AssemblyName System.Security
  $key = [Convert]::FromBase64String([Console]::In.ReadToEnd())
  $out = [Security.Cryptography.ProtectedData]::${mode}($key,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Console]::Write([Convert]::ToBase64String($out))`;
  return execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      input: value,
      encoding: "utf8",
      timeout: 15000,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    },
  ).trim();
}
export function privateTransport(host: string): Send {
  return (message, signal) =>
    new Promise((resolve, reject) => {
      // Use HTTPS directly, with normal certificate validation and no HTTP
      // redirect or environment proxy. Only the configured home origin is valid.
      const req = request(
        {
          hostname: host,
          port: 443,
          path: "/api/peer",
          method: "POST",
          headers: { "content-type": "application/json" },
          signal,
          agent: false,
        },
        (res) => {
          res.on("error", reject);
          if (res.statusCode !== 200) {
            reject(
              res.statusCode === 401
                ? denied()
                : new FeedError(
                    "sync_refused",
                    "Home service refused this exchange.",
                    409,
                  ),
            );
            res.destroy();
            return;
          }
          let size = 0;
          const parts: Buffer[] = [];
          res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBytes) {
              res.destroy();
              reject(Error("Response limit"));
              return;
            }
            parts.push(chunk);
          });
          res.on("end", () => {
            try {
              resolve(JSON.parse(Buffer.concat(parts).toString("utf8")));
            } catch {
              reject(Error("Invalid reply"));
            }
          });
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify(message));
    });
}
export class Link {
  private journal: Journal;
  private send: Send;
  private code?: { hash: string; expires: number };
  private challenge?: { nonce: string; expires: number };
  private session?: { value: string; expires: number };
  private key?: Buffer;
  private login?: Promise<void>;
  private stop = new AbortController();
  constructor(journal: Journal, send?: Send) {
    this.journal = journal;
    this.send = send ?? privateTransport(journal.config.host);
  }
  get paired() {
    return !!this.journal.read(this.journal.laptop ? "pair" : "peer");
  }
  close() {
    this.stop.abort();
    this.key?.fill(0);
    this.key = undefined;
  }
  offer() {
    requirePeer(!this.journal.laptop);
    const code = randomBytes(16).toString("hex");
    this.code = { hash: digest(code), expires: Date.now() + 300000 };
    return { code };
  }
  revoke() {
    requirePeer(!this.journal.laptop);
    this.code = this.session = this.challenge = undefined;
    this.journal.write("peer", undefined);
  }
  accept(msg: Wire, execute: (op: Operation, client: string) => unknown) {
    const store = this.journal;
    requirePeer(
      !store.laptop && uuid(msg.client) && msg.client !== store.config.id,
    );
    const peer = store.read<Peer>("peer");
    const now = Date.now();
    if (msg.action === "pair") {
      if (
        !this.code ||
        this.code.expires <= now ||
        this.code.hash !== digest(msg.code)
      )
        throw denied();
      this.code = undefined;
      if (
        (msg.home && msg.home !== store.config.id) ||
        (peer && peer.id !== msg.client)
      )
        throw denied();
      const key = createPublicKey({
        key: Buffer.from(msg.publicKey, "base64"),
        format: "der",
        type: "spki",
      });
      requirePeer(key.asymmetricKeyType === "ed25519");
      this.session = this.challenge = undefined;
      store.write("peer", {
        id: msg.client,
        publicKey: msg.publicKey,
        until: now + 90 * 86400000,
      });
      return { id: store.config.id };
    }
    if (!peer || peer.id !== msg.client || peer.until <= now) throw denied();
    if (msg.action === "challenge") {
      this.challenge = { nonce: secret(), expires: now + 60000 };
      return { nonce: this.challenge.nonce };
    }
    if (msg.action === "login") {
      const challenge = this.challenge;
      this.challenge = undefined;
      if (
        !challenge ||
        challenge.expires <= now ||
        challenge.nonce !== msg.nonce ||
        !verify(
          null,
          proof(store.config.host, peer.id, msg.nonce),
          {
            key: Buffer.from(peer.publicKey, "base64"),
            format: "der",
            type: "spki",
          },
          Buffer.from(msg.signature, "base64"),
        )
      )
        throw denied();
      this.session = { value: secret(), expires: now + 300000 };
      return { ...this.session, id: store.config.id };
    }
    if (
      msg.action !== "exchange" ||
      !this.session ||
      this.session.value !== msg.session ||
      this.session.expires <= now
    )
      throw denied();
    return execute(msg.op, peer.id);
  }
  private post<T>(msg: Wire, ms = 20000) {
    return this.send(
      msg,
      AbortSignal.any([this.stop.signal, AbortSignal.timeout(ms)]),
    ) as Promise<T>;
  }
  async join(code: string) {
    const store = this.journal;
    requirePeer(store.laptop && /^[0-9a-f]{32}$/.test(code));
    const known = store.read<Pair>("pair");
    const keys = generateKeyPairSync("ed25519");
    const key = keys.privateKey.export({ type: "pkcs8", format: "der" });
    const priv = protect(key.toString("base64"), true);
    const { id } = await this.post<{ id: string }>({
      action: "pair",
      code,
      client: store.config.id,
      home: known?.id,
      publicKey: keys.publicKey
        .export({ type: "spki", format: "der" })
        .toString("base64"),
    });
    requirePeer(uuid(id) && (!known || known.id === id));
    store.write("pair", { id, priv });
    this.key = key;
    this.session = undefined;
  }
  private async authenticate() {
    const j = this.journal,
      p = j.read<Pair>("pair");
    if (!p || !j.laptop) throw denied();
    const client = j.config.id;
    this.key ??= Buffer.from(protect(p.priv, false), "base64");
    const { nonce } = await this.post<{ nonce: string }>(
      { action: "challenge", client },
      4000,
    );
    const signature = sign(null, proof(j.config.host, client, nonce), {
      key: this.key,
      type: "pkcs8",
      format: "der",
    }).toString("base64");
    const token = await this.post<{
      value: string;
      id: string;
      expires: number;
    }>({ action: "login", client, nonce, signature }, 4000);
    requirePeer(token.id === p.id && token.value);
    this.session = { value: token.value, expires: Date.now() + 240000 };
  }
  async call<T>(op: Operation, timeout?: number, renew = true): Promise<T> {
    if (!this.session || this.session.expires < Date.now()) {
      this.login ??= this.authenticate().finally(() => {
        this.login = undefined;
      });
      await this.login;
    }
    const token = this.session!.value;
    try {
      return await this.post<T>(
        {
          action: "exchange",
          client: this.journal.config.id,
          session: token,
          op,
        },
        timeout,
      );
    } catch (e) {
      // A home restart invalidates the in-memory session. Reauthenticate
      // once on a definite pre-operation refusal. Never replay an ambiguous
      // write, or fall through to local generation on stale preferences.
      if (e instanceof FeedError && e.status === 401) {
        if (this.session?.value === token) this.session = undefined;
        if (renew) return this.call<T>(op, timeout, false);
      }
      throw e;
    }
  }
}
