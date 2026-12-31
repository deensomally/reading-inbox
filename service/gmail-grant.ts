import { spawn } from "node:child_process";
import {
  mkdirSync,
  copyFileSync,
  constants,
  renameSync,
  existsSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { join, dirname } from "node:path";
import { digest } from "./types.ts";
import type { Grant } from "./gmail-api.ts";

// Outside the database, release, browser profile and ordinary library backups.
// Binding to the home identity AND directory keeps staging copies disconnected.
export function grantStore(directory: string, installation: string) {
  const local = process.env.LOCALAPPDATA;
  if (process.platform !== "win32" || !local || !process.env.SystemRoot) return;
  const folder = join(local, "Reading Box", "private-gmail");
  const binding = digest(JSON.stringify([directory, installation]));
  const file = join(folder, binding + ".dpapi");
  const shell = join(
    process.env.SystemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const run = (action: string, input: string) =>
    new Promise<string>((resolve, reject) => {
      const child = spawn(
        shell,
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$ErrorActionPreference='Stop'; $v=[Console]::In.ReadToEnd(); " +
            action,
        ],
        {
          cwd: dirname(shell),
          windowsHide: true,
          timeout: 20000,
          stdio: ["pipe", "pipe", "ignore"],
        },
      );
      const fail = () => reject(Error("Windows credential operation failed"));
      let out = "";
      child.stdout.on("data", (data) => {
        out += data;
      });
      child.on("error", fail);
      child.stdin.on("error", fail);
      child.on("close", (code) => (code === 0 ? resolve(out.trim()) : fail()));
      child.stdin.end(input);
    });
  const protect = (method: "Protect" | "Unprotect", bytes: Buffer) =>
    run(
      "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String($v); " +
        "$x=[Security.Cryptography.ProtectedData]::" +
        method +
        "($b,[Text.Encoding]::ASCII.GetBytes('" +
        binding +
        "'),'CurrentUser'); [Console]::Write([Convert]::ToBase64String($x))",
      bytes.toString("base64"),
    );
  const current = () =>
    existsSync(file) ? digest(readFileSync(file, "utf8")) : "";
  const preference = file + ".substack";
  function substackSince() {
    if (!existsSync(preference)) return 0;
    const [grant, time] = readFileSync(preference, "utf8").split(" ");
    return grant &&
      grant === current() &&
      Number.isSafeInteger(Number(time)) &&
      Number(time) > 0
      ? Number(time)
      : 0;
  }
  return {
    current,
    substackSince,
    setSubstack(enabled: boolean) {
      if (!enabled) {
        if (existsSync(preference)) unlinkSync(preference);
        return;
      }
      const grant = current();
      if (!grant) throw Error();
      if (!substackSince())
        writeFileSync(preference, grant + " " + Date.now(), { mode: 0o600 });
    },
    async open(url: string) {
      if (!url.startsWith("https://accounts.google.com/o/oauth2/v2/auth?"))
        throw Error();
      await run("Start-Process -FilePath $v", url);
    },
    async save(grant: Grant, replace?: string) {
      const json = Buffer.from(JSON.stringify(grant));
      const blob = await protect("Protect", json);
      if (
        !blob ||
        (await protect("Unprotect", Buffer.from(blob, "base64"))) !==
          json.toString("base64")
      )
        throw Error();
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      if (!replace)
        return writeFileSync(file, blob, { mode: 0o600, flag: "wx" });
      // Replacing an existing connection must not orphan the old grant if
      // verification, disk writes or the Windows atomic replacement fails.
      const candidate = file + "." + randomUUID() + ".staged";
      const previous = file + "." + randomUUID() + ".previous";
      if (current() !== replace) throw Error();
      writeFileSync(candidate, blob, { mode: 0o600, flag: "wx" });
      if (readFileSync(candidate, "utf8") !== blob) throw Error();
      copyFileSync(file, previous, constants.COPYFILE_EXCL);
      if (
        digest(readFileSync(previous, "utf8")) !== replace ||
        current() !== replace
      )
        throw Error();
      renameSync(candidate, file);
    },
    async load() {
      const blob = readFileSync(file, "utf8");
      const decoded = await protect("Unprotect", Buffer.from(blob, "base64"));
      const grant = JSON.parse(
        Buffer.from(decoded, "base64").toString(),
      ) as Grant;
      if (
        !grant.label ||
        !grant.client_id ||
        !grant.client_secret ||
        !grant.refresh_token
      )
        throw Error();
      return grant;
    },
    disconnect() {
      if (existsSync(preference)) unlinkSync(preference);
      if (existsSync(file)) unlinkSync(file);
    },
  };
}
