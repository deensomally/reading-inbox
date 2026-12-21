import { it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Catalog } from "../service/catalog.ts";
import { acquireInstance } from "../service/instance.ts";
import { setup } from "../service/replica-log.ts";
import {
  readerEnvironment,
  privateRoute,
  readerTarget,
  checkIdentity,
  Recovery,
  type Startup,
} from "../tools/startup-policy.ts";

const host = "desk.example.ts.net",
  login = "user@example.test";
let data: string;
beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "reading startup "));
});
afterEach(() => rmSync(data, { recursive: true, force: true }));
function home(): Startup {
  return {
    role: "home",
    host,
    login,
    data,
    port: 4318,
    profile: "local",
    tailscale: resolve("test-serve.exe"),
  };
}

it("binds sign-in to the installed database, owner, role and paused external mode without seeding a new database", () => {
  const path = join(data, "feeds.sqlite");
  expect(() => checkIdentity(home())).toThrow();
  expect(existsSync(path)).toBe(false);
  const db = new Catalog(path);
  try {
    expect(() => checkIdentity(home())).toThrow();
    const { id } = setup(db, { role: "home", owner: "local", host });
    db.db.exec("INSERT INTO beta_preferences VALUES ('local',0,25,0,'test',0)");
    expect(checkIdentity(home())).toBe(id);
    for (const change of [
      { role: "laptop" as const },
      { host: "other.example.ts.net" },
      { profile: "other" },
    ]) {
      expect(() => checkIdentity({ ...home(), ...change })).toThrow();
    }
    db.db.exec("UPDATE beta_preferences SET enabled=1");
    expect(() => checkIdentity(home())).toThrow();
    expect(
      db.db.prepare("SELECT enabled,cap_cents FROM beta_preferences").get(),
    ).toEqual({ enabled: 1, cap_cents: 25 });
  } finally {
    db.close();
  }
});

it("starts only the chosen private role with the existing profile, loopback reader and no inherited generation settings", () => {
  const inherited = {
    PATH: "bin",
    READING_BOX_HOME_HOST: "other.example.ts.net",
    OPENAI_API_KEY: "unset",
    Google_API_KEY: "unset",
    GEMINI_API_KEY: "unset",
    OLLAMA_HOST: "elsewhere",
    NODE_OPTIONS: "--inspect",
    READING_BOX_PROFILE: "other",
    READING_BOX_AI_CAP_CENTS: "9999",
  };
  const settings = home();
  const common = {
    PATH: "bin",
    READING_BOX_DATA_DIR: data,
    READING_BOX_READER_PORT: "5173",
    READING_BOX_PORT: "4318",
    READING_BOX_PROFILE: "local",
    READING_BOX_AI_CAP_CENTS: "25",
  };
  expect(readerEnvironment(settings, inherited)).toEqual({
    ...common,
    READING_BOX_HYBRID: "home",
    READING_BOX_TAILNET_LOGIN: login,
    READING_BOX_TAILNET_HOST: host,
  });
  expect(readerEnvironment({ ...settings, role: "laptop" }, inherited)).toEqual(
    { ...common, READING_BOX_HYBRID: "laptop", READING_BOX_HOME_HOST: host },
  );
  expect(inherited.READING_BOX_PROFILE).toBe("other");
  for (const bad of [
    { host: "example.org" },
    { port: 11434 },
    { port: 5173 },
    { profile: " " },
    { data: "relative" },
    { login: "a,b" },
    { tailscale: "tailscale" },
  ])
    expect(() => readerEnvironment({ ...settings, ...bad })).toThrow();
});

it("reuses dedicated private HTTPS, preserves unrelated ports and refuses collisions or public sharing even inside foreground sessions", () => {
  const name = host + ":443",
    https = { 443: { HTTPS: true } };
  const serve = (proxy: string, key = name) => ({
    TCP: https,
    Web: { [key]: { Handlers: { "/": { Proxy: proxy } } } },
  });
  const existing = serve(readerTarget);
  expect(privateRoute(host, {})).toBe("free");
  expect(
    privateRoute(host, {
      TCP: { 8443: { HTTPS: true } },
      AllowFunnel: { [host + ":8443"]: true },
    }),
  ).toBe("free");
  expect(privateRoute(host, existing)).toBe("existing");
  expect(
    privateRoute(host, { Foreground: { "123": serve(readerTarget + "/") } }),
  ).toBe("existing");
  for (const config of [
    { TCP: https },
    serve("http://127.0.0.1:4318"),
    serve(readerTarget, "other.example.ts.net:443"),
    { ...existing, AllowFunnel: { [name]: true } },
    { ...existing, Foreground: { "2": existing } },
    {
      ...existing,
      Web: {
        [name]: {
          Handlers: {
            "/": { Proxy: readerTarget },
            "/other": { Proxy: readerTarget },
          },
        },
      },
    },
    { Foreground: { "2": { AllowFunnel: { [name]: true } } } },
  ])
    expect(privateRoute(host, config)).toBe("conflict");
});

it("limits crash recovery, resets only after a healthy run and holds a single OS-backed owner until release", () => {
  const backoff = new Recovery();
  expect(Array.from({ length: 7 }, () => backoff.delay(60 * 1000))).toEqual([
    5000,
    15000,
    45000,
    120000,
    300000,
    undefined,
    undefined,
  ]);
  expect(backoff.delay(30 * 60000)).toBe(5000);
  const path = join(data, "lock.sqlite");
  const release = acquireInstance(path);
  expect(release).toBeDefined();
  try {
    expect(acquireInstance(path)).toBeUndefined();
  } finally {
    release!();
  }
  const next = acquireInstance(path);
  expect(next).toBeDefined();
  next!();
});
