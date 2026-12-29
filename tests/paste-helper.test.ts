import { execFileSync } from "node:child_process";
import { it, expect } from "vitest";
it("tests the desktop paste client with a disposable collector and fake local model", () => {
  const out = execFileSync(
    process.execPath,
    ["tools/paste-reading.mjs", "--check"],
    { encoding: "utf8", timeout: 30000 },
  );
  expect(out).toContain(
    "Isolated desktop client to home service preview and save passed",
  );
}, 35000);
it.skipIf(process.platform !== "win32")(
  "checks Windows picker, safe link launch and save confirmation without a real registration",
  () => {
    const result = execFileSync(
      "pwsh.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-File",
        "tools/Read-Pasted.ps1",
        "-Check",
      ],
      { encoding: "utf8", timeout: 30000, windowsHide: true },
    );
    expect(result).toContain("OK Windows controls");
  },
  35000,
);
