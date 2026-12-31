import { authorise } from "./gmail-consent.ts";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { settings } from "../service/config.ts";
import { gmail, exchange, MissingLabel } from "../service/gmail-api.ts";
import { grantStore } from "../service/gmail-grant.ts";

async function main() {
  const { database, directory } = settings();
  const db = new DatabaseSync(database, { readOnly: true });
  const row = db
    .prepare("SELECT value FROM settings WHERE name='hybrid-installation'")
    .get();
  db.close();
  const install = JSON.parse(String(row?.value ?? "null"));
  const store =
    install?.role === "home" && install.id && grantStore(directory, install.id);
  if (!store) throw Error();
  const [action, path] = process.argv.slice(2);
  if (action === "disconnect") {
    store.disconnect();
    console.log(
      "Local Gmail connection removed. Revoke the Google grant in your account too.",
    );
    return;
  }
  if (action === "substack-off") {
    store.setSubstack(false);
    return console.log(
      "Automatic Substack discovery off. Existing feeds kept.",
    );
  }
  if (action === "status" || action === "substack-on") {
    if (action === "substack-on" && !store.current()) throw Error();
    if (!store.current()) return console.log("Gmail is disconnected.");
    const grant = await store.load(),
      signal = AbortSignal.timeout(45000);
    const token = await exchange(
      grant,
      { refresh_token: grant.refresh_token },
      signal,
    );
    await gmail(token.access_token, signal).label(grant.label);
    if (action === "substack-on") store.setSubstack(true);
    console.log(
      store.substackSince()
        ? "Automatic Substack discovery on. Checks new Substack headers outside the label."
        : "Automatic Substack discovery off.",
    );
    console.log("Connected. The original Reading Box label is available.");
    return;
  }
  const before = store.current();
  if (
    !path ||
    !(action === "connect" ? !before : action === "replace" && !!before)
  )
    return help();
  const original = before ? await store.load() : undefined;
  const config = JSON.parse(readFileSync(path, "utf8")).installed;
  if (
    !/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(config.client_id) ||
    typeof config.client_secret !== "string" ||
    !config.client_secret
  )
    throw Error();
  const client = {
    client_id: config.client_id,
    client_secret: config.client_secret,
  };
  if (original?.client_id === client.client_id) throw Error();
  console.log(
    "Choose the Google account with the Reading Box label. The read-only grant covers your mailbox. Reading Box requests only selected newsletters. Paired home readers can see their Essences.",
  );
  const token = await authorise(client, store.open);
  const label = await gmail(
    token.access_token,
    AbortSignal.timeout(30000),
  ).label(original?.label);
  const replacement = { ...client, refresh_token: token.refresh_token!, label };
  const signal = AbortSignal.timeout(45000);
  const refreshed = await exchange(
    replacement,
    { refresh_token: replacement.refresh_token },
    signal,
  );
  await gmail(refreshed.access_token, signal).label(label);
  await store.save(replacement, before);
  console.log(
    "Connected. Keep the downloaded client file private. The running home service checks for new connections automatically.",
  );
}
function help() {
  process.exitCode = 1;
  console.error(
    "Use npm run gmail -- connect <desktop-client.json>, replace <desktop-client.json>, status, substack-on, substack-off or disconnect.",
  );
}
main().catch((e) => {
  process.exitCode = 1;
  console.error(
    e instanceof MissingLabel
      ? "The Reading Box label is missing or changed. Check the selected account."
      : "Could not connect. Check the Windows home installation, Google Desktop client, Gmail API and consent. No email was changed.",
  );
});
