import { expect, it, vi } from "vitest";
import { Catalog } from "../service/catalog.ts";
import { Poller } from "../service/poller.ts";
import { publication, SubstackDiscovery } from "../service/substack.ts";
import { rss } from "./feeds/publisher.ts";
const url = "https://fictional-inlet.substack.com/feed";
const headers = [
  { name: "From", value: "Inlet <fictional-inlet@substack.com>" },
  { name: "List-Id", value: "<fictional-inlet.substack.com>" },
  { name: "List-Unsubscribe", value: "<https://example.org/ignore>" },
  {
    name: "Authentication-Results",
    value:
      "mx.google.com; dkim=pass header.i=@mail.substack.com header.s=test; dmarc=pass (p=none) header.from=substack.com",
  },
];
it("constructs a public URL without following mail links", () => {
  expect(publication({ id: "x", payload: { headers } })).toBe(url);
  for (const bad of [
    headers.slice(0, 3),
    [...headers, headers[0]],
    [...headers, { name: "In-Reply-To", value: "x" }],
    ...[
      "other@substack.com",
      "<../secret.substack.com>",
      "",
      headers[3].value.replace("dkim=pass", "dkim=fail"),
    ].map((value, i) => headers.map((h, j) => (j === i ? { ...h, value } : h))),
  ])
    expect(publication({ id: "x", payload: { headers: bad } })).toBeUndefined();
});
function setup() {
  const db = new Catalog(":memory:");
  const store = {
    current: () => "grant",
    substackSince: () => 10000,
    load: async () => ({
      client_id: "demo",
      client_secret: "demo",
      refresh_token: "demo",
      label: "Label_test",
    }),
  };
  const calls: string[] = [];
  const transport: typeof fetch = async (input) => {
    const u = new URL(String(input));
    calls.push(u.pathname);
    if (u.pathname.endsWith("/token"))
      return Response.json({ access_token: "test", token_type: "Bearer" });
    if (u.pathname.endsWith("/labels"))
      return Response.json({
        labels: [{ type: "user", name: "Reading Box", id: "Label_test" }],
      });
    if (u.pathname.endsWith("/messages")) {
      expect(u.searchParams.get("q")).toBe("from:(@substack.com) after:9");
      return Response.json(
        u.searchParams.has("pageToken")
          ? { messages: [{ id: "fresh" }] }
          : {
              messages: [{ id: "spam" }, { id: "old" }],
              nextPageToken: "next",
            },
      );
    }
    expect(u.searchParams.get("format")).toBe("metadata");
    expect(u.searchParams.get("fields")).toBe(
      "id,labelIds,internalDate,payload(headers)",
    );
    const id = u.pathname.split("/").at(-1);
    return Response.json({
      id,
      labelIds: [id === "spam" ? "SPAM" : "INBOX"],
      internalDate: id === "old" ? "9900" : "11000",
      payload: { headers },
    });
  };
  const download = vi.fn(async (input: string) => ({
    url: input,
    aliases: [input, "https://publisher.example.org/feed"],
    status: 200,
    headers: new Headers({ "content-type": "application/xml" }),
    bytes: new TextEncoder().encode(
      rss(
        "<item><guid>inlet</guid><title>Inlet</title><link>/post</link></item>",
      ),
    ),
  }));
  const poller = new Poller(db, { download });
  const worker = () => new SubstackDiscovery(store, poller, "home", transport);
  return { store, db, worker, download, calls, poller };
}
it("adds once across pages and restarts, respects removal and ignores old or spam deliveries", async () => {
  const { worker, db, download, calls } = setup();
  try {
    const current = worker();
    await current.scan(12000);
    expect(calls.at(-1)).toMatch(/fresh$/);
    const f = db.find("home", url)!;
    expect(f.active).toBe(1);
    expect(download).toHaveBeenCalledTimes(1);
    await current.scan(13000);
    await worker().scan(14000);
    db.unsubscribe("home", f.id);
    await worker().scan(15000);
    expect(db.find("home", url)?.active).toBe(0);
    expect(download).toHaveBeenCalledTimes(1);
  } finally {
    db.close();
  }
});
it("stays off without consent and cancels before committing a feed", async () => {
  const { worker, store, db, download, calls } = setup();
  try {
    store.substackSince = () => 0;
    await worker().scan(12000);
    expect(calls).toEqual([]);
    store.substackSince = () => 10000;
    const original = download.getMockImplementation()!;
    download.mockImplementation(async (input) => {
      store.substackSince = () => 0;
      return original(input);
    });
    await worker().scan(12000);
    expect(download).toHaveBeenCalledTimes(1);
    expect(db.find("home", url)).toBeFalsy();
  } finally {
    db.close();
  }
});
it("does not reactivate a removed publisher under a redirect alias", async () => {
  const { worker, db, poller } = setup();
  try {
    const alias = "https://publisher.example.org/feed";
    await poller.subscribe("home", alias);
    db.unsubscribe("home", db.find("home", alias)!.id);
    await worker().scan(12000);
    expect(db.find("home", alias)?.active).toBe(0);
    expect(db.find("home", url)).toBeFalsy();
  } finally {
    db.close();
  }
});
