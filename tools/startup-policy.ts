import { DatabaseSync } from "node:sqlite";
import { isAbsolute, join } from "node:path";
import { tailnetConfig } from "../service/tailnet.ts";

export type Startup = {
  role: "home" | "laptop";
  data: string;
  profile: string;
  port: number;
  host: string;
  login?: string;
  tailscale?: string;
};
export function readerEnvironment(config: Startup, inherited = process.env) {
  const { role, data, profile, port, host, login } = config;
  if (
    !["home", "laptop"].includes(role) ||
    !isAbsolute(data) ||
    !host ||
    !/^[a-z0-9_-]{1,64}$/i.test(profile) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    port === 5173 ||
    port === 11434 ||
    (role === "home" &&
      (!login || !config.tailscale || !isAbsolute(config.tailscale)))
  )
    throw Error("Check the installed role, paths, ports and private host.");
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(inherited)) {
    if (
      !/^(?:READING_BOX_|OPENAI_|GEMINI_|GOOGLE_|ANTHROPIC_|OLLAMA_|VITE_|NODE_OPTIONS$|NODE_PATH$)/i.test(
        key,
      )
    )
      env[key] = value;
  }
  Object.assign(env, {
    READING_BOX_DATA_DIR: data,
    READING_BOX_PROFILE: profile,
    READING_BOX_PORT: String(port),
    READING_BOX_READER_PORT: "5173",
    READING_BOX_HYBRID: role,
    READING_BOX_AI_CAP_CENTS: "25",
    ...(role === "laptop"
      ? { READING_BOX_HOME_HOST: host }
      : {
          READING_BOX_TAILNET_HOST: host,
          READING_BOX_TAILNET_LOGIN: login,
        }),
  });
  tailnetConfig(
    {
      READING_BOX_TAILNET_HOST: host,
      READING_BOX_TAILNET_LOGIN: role === "home" ? login : "check",
    },
    true,
  );
  return env;
}

// Never seed a missing database or reconfigure the role on sign-in.
export function checkIdentity(config: Startup) {
  const db = new DatabaseSync(join(config.data, "feeds.sqlite"), {
    readOnly: true,
  });
  try {
    const row = db
      .prepare("SELECT value FROM settings WHERE name='hybrid-installation'")
      .get();
    const original = row && JSON.parse(String(row.value));
    if (
      !original?.id ||
      original.role !== config.role ||
      original.owner !== config.profile ||
      original.host !== config.host
    )
      throw Error(
        "Use the existing hybrid role, library profile and home address.",
      );
    if (
      db.prepare("SELECT 1 FROM beta_preferences WHERE enabled=1 LIMIT 1").get()
    )
      throw Error(
        "Confirm paid generation is paused before installing automatic startup.",
      );
    return String(original.id);
  } finally {
    db.close();
  }
}

type ServeConfig = {
  TCP?: Record<string, { HTTPS?: boolean }>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  AllowFunnel?: Record<string, boolean>;
  Foreground?: Record<string, ServeConfig>;
};
export const readerTarget = "http://127.0.0.1:5173";
export function privateRoute(host: string, config: ServeConfig) {
  // Inspect both persistent and CLI foreground routes. Never take ownership of
  // another service, update a route in place, run 'reset' or manage Funnel.
  const views = [config, ...Object.values(config.Foreground ?? {})];
  let found = false;
  for (const view of views) {
    if (
      Object.entries(view.AllowFunnel ?? {}).some(
        ([name, on]) => on && name.endsWith(":443"),
      )
    )
      return "conflict";
    const web = Object.entries(view.Web ?? {}).filter(([key]) =>
      key.endsWith(":443"),
    );
    const tcp = view.TCP?.["443"];
    if (!web.length && !tcp) continue;
    const handlers = web[0]?.[1].Handlers;
    if (
      found ||
      web.length !== 1 ||
      web[0][0] !== host + ":443" ||
      !tcp?.HTTPS ||
      !handlers ||
      Object.keys(handlers).length !== 1 ||
      handlers["/"]?.Proxy?.replace(/\/$/, "") !== readerTarget
    )
      return "conflict";
    found = true;
  }
  return found ? "existing" : "free";
}

const retries = [5000, 15000, 45000, 120000, 300000];
export class Recovery {
  private failures = 0;
  delay(healthyMs: number) {
    if (healthyMs >= 30 * 60000) this.failures = 0;
    return retries[this.failures++];
  }
}
