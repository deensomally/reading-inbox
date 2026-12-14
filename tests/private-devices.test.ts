import { generateKeyPairSync, sign } from "node:crypto";
import { expect, it } from "vitest";
import { feedApp } from "../service/app.ts";
import { Catalog } from "../service/catalog.ts";
import { challengeText } from "../shared/session.ts";
import { readerOrigin, tailnetConfig } from "../service/tailnet.ts";

const host = "studio.private-lab.ts.net",
  login = "reader@example.com";
const tailnet = { host, login };
const local = { host: "localhost:5173", origin: "http://localhost:5173" };
const remote = {
  host,
  origin: "https://" + host,
  "x-forwarded-host": host,
  "x-forwarded-proto": "https",
  "tailscale-user-login": login,
};
const client = { "x-reading-box-client": "1", "sec-fetch-site": "same-origin" };

it("accepts only an explicitly configured Serve HTTPS origin in local Qwen mode", () => {
  const config = {
    READING_BOX_TAILNET_HOST: host,
    READING_BOX_TAILNET_LOGIN: login,
  };
  expect(tailnetConfig({}, true)).toBeUndefined();
  expect(tailnetConfig(config, true)).toEqual(tailnet);
  expect(() => tailnetConfig(config, false)).toThrow();
  for (const invalid of [
    "*.private-lab.ts.net",
    "https://" + host,
    host + ".another.example",
    "localhost",
    host + ":444",
    "",
    "pc..ts.net",
  ])
    expect(() =>
      tailnetConfig({ ...config, READING_BOX_TAILNET_HOST: invalid }, true),
    ).toThrow();
  expect(() =>
    tailnetConfig({ READING_BOX_TAILNET_HOST: host }, true),
  ).toThrow();
  expect(readerOrigin(local)).toBe(local.origin);
  expect(readerOrigin(remote)).toBeUndefined();
  expect(readerOrigin(remote, tailnet)).toBe(remote.origin);
  expect(readerOrigin({ ...remote, ...local }, tailnet)).toBeUndefined();
});

it("keeps separate origin-bound keys, protects local administration and revokes one live browser at a time", async () => {
  const db = new Catalog(":memory:");
  const { app } = feedApp(db, { readerPort: 5173, localQwen: {}, tailnet });
  const admin = { authorization: "Bearer " + db.credential("local") };
  const send = (
    name: string,
    headers: Record<string, string>,
    payload: object = {},
  ) =>
    app.inject({
      method: "POST",
      url: "/api/browser/" + name,
      headers: { ...client, ...headers },
      payload,
    });
  const code = async (laptop = false) =>
    (
      await app.inject({
        method: "POST",
        url: "/api/browser/" + (laptop ? "laptop-code" : "codes"),
        headers: admin,
      })
    ).json().code;
  const list = async (headers = admin) =>
    (
      await app.inject({ method: "GET", url: "/api/browser/devices", headers })
    ).json();
  const revoke = (id: string, headers = admin) =>
    app.inject({
      method: "DELETE",
      url: "/api/browser/devices/" + id,
      headers,
    });
  const pair = async (headers: typeof local, code: string) => {
    const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const spki = key.publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64url");
    const result = await send("pair", headers, { code, spki });
    expect(result.statusCode).toBe(200);
    const { deviceId, libraryId } = result.json();
    const challenge = await send("challenge", headers, { deviceId });
    const nonce = challenge.json().nonce;
    const signature = sign(
      "sha256",
      Buffer.from(challengeText(headers.origin, deviceId, nonce)),
      { key: key.privateKey, dsaEncoding: "ieee-p1363" },
    ).toString("base64url");
    const ticket = await send("login", headers, { deviceId, nonce, signature });
    expect(ticket.statusCode).toBe(200);
    return {
      deviceId,
      libraryId,
      authorization: "Session " + ticket.json().accessToken,
    };
  };
  const get = (device: { authorization: string }, h: typeof local) =>
    app.inject({
      url: "/api/subscriptions",
      headers: { ...client, ...h, authorization: device.authorization },
    });
  try {
    const homeCode = await code(),
      travelCode = await code(true);
    const sample = { code: travelCode, spki: "unused" };
    for (const invalid of [
      { host: "elsewhere.private-lab.ts.net" },
      { "x-forwarded-host": "bad.example" },
      { "x-forwarded-proto": "http" },
      { "tailscale-user-login": "attacker@example.com" },
      { "tailscale-funnel-request": "?1" },
      { origin: local.origin },
      { "sec-fetch-site": "cross-site" },
    ] as Record<string, string>[])
      expect(
        (await send("pair", { ...remote, ...invalid }, sample)).statusCode,
      ).toBe(403);
    expect((await send("pair", local, sample)).statusCode).toBe(401);
    expect(
      (await send("pair", remote, { ...sample, code: homeCode })).statusCode,
    ).toBe(401);
    const home = await pair(local, homeCode),
      laptop = await pair(remote, travelCode);
    expect(home.deviceId).not.toBe(laptop.deviceId);
    expect(home.libraryId).toBe(laptop.libraryId);
    expect((await send("pair", remote, sample)).statusCode).toBe(401);
    expect((await get(home, local)).statusCode).toBe(200);
    expect((await get(laptop, remote)).json()).toMatchObject({
      items: [],
      localQwen: true,
      readingSync: true,
    });
    expect((await get(home, remote)).statusCode).toBe(401);
    expect((await get(laptop, local)).statusCode).toBe(401);
    expect((await get(admin, remote)).statusCode).toBe(401);
    expect(
      (
        await send("laptop-code", {
          ...remote,
          authorization: laptop.authorization,
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (await send("challenge", remote, { deviceId: home.deviceId })).statusCode,
    ).toBe(401);
    expect(
      (
        await revoke(home.deviceId, {
          ...client,
          ...remote,
          authorization: laptop.authorization,
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await revoke(home.deviceId, {
          authorization: "Bearer " + db.credential("other"),
        })
      ).statusCode,
    ).toBe(404);
    expect(await list()).toHaveLength(2);
    expect(
      await list({ authorization: "Bearer " + db.credential("other") }),
    ).toEqual([]);
    const headers = {
      ...client,
      ...remote,
      authorization: laptop.authorization,
    };
    for (const payload of [
      { cursor: 0, updates: [{ text: "no private text" }] },
      { cursor: -1, updates: [] },
      {
        cursor: 0,
        updates: [
          {
            articleId: crypto.randomUUID(),
            edit: {
              field: "saved",
              clock: 1,
              at: 123,
              op: crypto.randomUUID(),
              value: true,
              body: "hidden",
            },
          },
        ],
      },
    ]) {
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/reading",
            headers,
            payload,
          })
        ).statusCode,
      ).toBe(400);
    }
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/reading",
          headers,
          payload: { cursor: 0, updates: [] },
        })
      ).statusCode,
    ).toBe(200);
    expect((await revoke(laptop.deviceId)).statusCode).toBe(204);
    expect((await get(laptop, remote)).statusCode).toBe(401);
    expect((await get(home, local)).statusCode).toBe(200);
    expect(await list()).toMatchObject([
      { id: home.deviceId, origin: local.origin },
    ]);
  } finally {
    await app.close();
  }
});
