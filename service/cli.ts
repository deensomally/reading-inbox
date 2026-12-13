import { createInterface } from "node:readline/promises";
import { existsSync } from "node:fs";
import { settings } from "./config.ts";
import { localCredential } from "./catalog.ts";

const help =
  "Commands: hybrid-offer, hybrid-join, hybrid-status, hybrid-sync, hybrid-rescan, hybrid-revoke, pair [profile], pair-laptop [profile], browsers [profile], revoke-browser <device ID>, revoke-browsers [profile], subscribe <public URL>, list, refresh <feed ID>, unsubscribe <feed ID>, articles [cursor], article <article ID>, changes [cursor].";
async function main() {
  const [cmd, arg, ...extra] = process.argv.slice(2);
  if (!cmd || cmd === "help") {
    console.log(help);
    return;
  }
  if (
    extra.length ||
    ![
      "hybrid-offer",
      "hybrid-join",
      "hybrid-status",
      "hybrid-sync",
      "hybrid-rescan",
      "hybrid-revoke",
      "subscribe",
      "list",
      "refresh",
      "unsubscribe",
      "articles",
      "article",
      "changes",
      "pair",
      "pair-laptop",
      "browsers",
      "revoke-browser",
      "revoke-browsers",
    ].includes(cmd) ||
    ([
      "hybrid-offer",
      "hybrid-join",
      "hybrid-status",
      "hybrid-sync",
      "hybrid-rescan",
      "hybrid-revoke",
      "subscribe",
      "refresh",
      "unsubscribe",
      "article",
      "revoke-browser",
    ].includes(cmd) &&
      !arg) ||
    (cmd === "revoke-browser" &&
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(arg)) ||
    (cmd === "list" && arg)
  )
    throw new Error(help);
  const config = settings();
  if (!existsSync(config.database))
    throw new Error("Start the service with npm run feeds:start first.");
  const token = localCredential(
    config.database,
    (["pair", "pair-laptop", "browsers", "revoke-browsers"].includes(cmd) && arg
      ? arg
      : process.env.READING_BOX_PROFILE) ?? "local",
  );
  const root = "http://127.0.0.1:" + config.port + "/api/";
  let path = "subscriptions",
    method = "GET",
    body: string | undefined;
  if (cmd.startsWith("hybrid-")) {
    if (arg) throw Error("Enter the code only when prompted.");
    path = "browser/hybrid";
    method = "POST";
    let code: string | undefined;
    if (cmd === "hybrid-join") {
      const input = createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      try {
        code = (
          await input.question("Private one-time service code from home: ")
        ).trim();
      } finally {
        input.close();
      }
    }
    body = JSON.stringify({ action: cmd.slice(7), code });
  }
  if (cmd === "browsers") path = "browser/devices";
  if (cmd === "revoke-browser") {
    path = "browser/devices/" + encodeURIComponent(arg);
    method = "DELETE";
  }
  if (cmd === "pair" || cmd === "pair-laptop") {
    path = cmd === "pair" ? "browser/codes" : "browser/laptop-code";
    method = "POST";
  }
  if (cmd === "revoke-browsers") {
    path = "browser/devices";
    method = "DELETE";
  }
  if (cmd === "subscribe") {
    method = "POST";
    body = JSON.stringify({ url: arg });
  }
  if (cmd === "refresh" || cmd === "unsubscribe") {
    path +=
      "/" + encodeURIComponent(arg) + (cmd === "refresh" ? "/refresh" : "");
    method = cmd === "refresh" ? "POST" : "DELETE";
  }
  if (cmd === "article") path = "articles/" + encodeURIComponent(arg);
  if (cmd === "articles" || cmd === "changes")
    path = cmd + (arg ? "?cursor=" + encodeURIComponent(arg) : "");
  const headers: Record<string, string> = { authorization: "Bearer " + token };
  if (body) headers["content-type"] = "application/json";
  const res = await fetch(root + path, {
    method,
    body,
    headers,
    redirect: "error",
  });
  if (res.status === 204) {
    if (cmd === "revoke-browser") {
      console.log("Browser access revoked.");
      return;
    }
    if (cmd === "revoke-browsers") {
      console.log("Browser access for this profile has been revoked.");
      return;
    }
    console.log(
      "Unsubscribed. Previously observed articles are still available.",
    );
    return;
  }
  const result = await res.json();
  if (!res.ok) throw new Error(result.message ?? "Request failed.");
  if (cmd === "pair" || cmd === "pair-laptop") {
    console.log(
      "Enter this one-time code in Reading Box within five minutes:\n" +
        result.code,
    );
    return;
  }
  console.log(JSON.stringify(result, null, 2));
  if (result.status === "failed") process.exitCode = 1;
}
main().catch((err: Error) => {
  console.error(
    err.message === "fetch failed"
      ? "Could not reach the local feed service. Check its terminal and port."
      : err.message,
  );
  process.exitCode = 1;
});
