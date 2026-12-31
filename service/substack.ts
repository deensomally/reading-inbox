import { exchange, gmail, type Message } from "./gmail-api.ts";
import type { grantStore } from "./gmail-grant.ts";
import type { Poller } from "./poller.ts";

const day = 86400000;
type Store = Pick<
  NonNullable<ReturnType<typeof grantStore>>,
  "current" | "load" | "substackSince"
>;

export function publication(msg: Message) {
  const headers = msg.payload?.headers ?? [];
  function one(key: string) {
    const matches = headers.filter((h) => h.name.toLowerCase() === key);
    return matches.length === 1 ? matches[0].value.trim().toLowerCase() : "";
  }
  const list = one("list-id").match(
    /^<([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.substack\.com>$/,
  )?.[1];
  if (
    !list ||
    /^(www|app|api|support|notifications|no-?reply|substack|account|email|info|newsletters)$/.test(
      list,
    )
  )
    return;
  const sender = one("from").match(
    /^(?:[^<>]*<([a-z0-9-]+)@substack\.com>|([a-z0-9-]+)@substack\.com)$/,
  );
  if (
    (sender?.[1] ?? sender?.[2]) !== list ||
    !one("list-unsubscribe") ||
    headers.some((h) => /^(in-reply-to|references)$/i.test(h.name))
  )
    return;
  const auth = one("authentication-results");
  if (
    !/^mx\.google\.com;/.test(auth) ||
    !/;\s*dkim=pass\s+header\.i=@(?:[\w-]+\.)*substack\.com(?:\s|;|$)/.test(
      auth,
    ) ||
    !/;\s*dmarc=pass\b[^;]*\bheader\.from=substack\.com(?:\s|;|$)/.test(auth)
  )
    return;
  return "https://" + list + ".substack.com/feed";
}

export class SubstackDiscovery {
  private timer?: ReturnType<typeof setTimeout>;
  private active?: Promise<void>;
  private shutdown = new AbortController();
  private seen = new Map<string, number>();
  private store: Store;
  private poller: Pick<Poller, "discoverSubscription">;
  private owner: string;
  private transport: typeof fetch;
  constructor(
    store: Store,
    poller: Pick<Poller, "discoverSubscription">,
    owner: string,
    transport = fetch,
  ) {
    this.store = store;
    this.poller = poller;
    this.owner = owner;
    this.transport = transport;
  }
  start() {
    const schedule = (delay: number) => {
      if (this.shutdown.signal.aborted) return;
      this.timer = setTimeout(() => {
        this.active = this.scan()
          .catch(() =>
            console.warn("Substack discovery unavailable. Check Gmail status."),
          )
          .finally(() => schedule(300000));
      }, delay);
    };
    schedule(15000);
  }
  async stop() {
    this.shutdown.abort();
    clearTimeout(this.timer);
    await this.active;
  }
  async scan(now = Date.now()) {
    const store = this.store,
      since = store.substackSince();
    if (!since) return;
    const binding = store.current();
    const signal = AbortSignal.any([
      this.shutdown.signal,
      AbortSignal.timeout(120000),
    ]);
    const valid = () =>
      !signal.aborted &&
      !!binding &&
      store.current() === binding &&
      store.substackSince() === since;
    if (!valid()) return;
    const grant = await store.load();
    if (!valid()) return;
    const token = await exchange(
      grant,
      { refresh_token: grant.refresh_token },
      signal,
      this.transport,
    );
    const api = gmail(token.access_token, signal, this.transport);
    await api.label(grant.label);
    const start = Math.max(since, now - 7 * day);
    for (const [id, until] of this.seen) if (until <= now) this.seen.delete(id);
    let attempts = 0;
    for await (const id of api.substackIds(start)) {
      if (!valid()) return;
      if (this.seen.has(id)) continue;
      const msg = await api.substackHeaders(id);
      const url =
        msg &&
        Number(msg.internalDate) >= start &&
        Number(msg.internalDate) <= now
          ? publication(msg)
          : undefined;
      if (url) {
        if (!valid()) return;
        try {
          await this.poller.discoverSubscription(this.owner, url, valid);
        } catch {
          this.seen.set(id, now + 3600000);
          console.warn(
            "A public Substack feed could not be added. Retrying later.",
          );
        }
      }
      if (!this.seen.has(id)) this.seen.set(id, now + 7 * day);
      if (++attempts >= 50) return;
    }
  }
}
