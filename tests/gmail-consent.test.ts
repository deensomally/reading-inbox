import { it, expect, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { authorise } from "../tools/gmail-consent.ts";
import { grantStore } from "../service/gmail-grant.ts";
import { gmailScope } from "../service/gmail-api.ts";
import { mailFixture } from "./ai/gmail-fixture.ts";

it("binds consent to an ephemeral loopback port, the returned state and the PKCE verifier", async () => {
  const { grant } = mailFixture();
  let challenge = "",
    callback = "";
  const open = async (url: string) => {
    const auth = new URL(url);
    expect(auth.origin).toBe("https://accounts.google.com");
    expect(url).not.toContain(grant.client_secret);
    expect(auth.searchParams.get("scope")).toBe(gmailScope);
    callback = auth.searchParams.get("redirect_uri")!;
    expect(callback).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    challenge = auth.searchParams.get("code_challenge")!;
    expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
    const bad = await fetch(callback + "?state=wrong&code=incorrect");
    expect(bad.status).toBe(400);
    const good = await fetch(
      callback + "?code=temporary&state=" + auth.searchParams.get("state"),
    );
    expect(good.status).toBe(200);
    expect(await good.text()).not.toContain("temporary");
  };
  const token = await authorise(grant, open, async (url, req) => {
    expect(url).toBe("https://oauth2.googleapis.com/token");
    expect(req?.method).toBe("POST");
    expect(req?.redirect).toBe("error");
    const params = req?.body as URLSearchParams;
    expect(params.get("code")).toBe("temporary");
    expect(params.get("redirect_uri")).toBe(callback);
    expect(
      createHash("sha256")
        .update(params.get("code_verifier")!)
        .digest("base64url"),
    ).toBe(challenge);
    return Response.json({
      token_type: "Bearer",
      scope: gmailScope,
      access_token: "access",
      refresh_token: "refresh",
    });
  });
  expect(token.refresh_token).toBe("refresh");
});
it.runIf(process.platform === "win32")(
  "round trips the protected Windows grant and keeps a staging copy disconnected",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "reading-box-mail-"));
    vi.stubEnv("LOCALAPPDATA", dir);
    try {
      const store = grantStore(join(dir, "feeds"), "test")!;
      const { grant } = mailFixture();
      expect(store.current()).toBe("");
      await store.save(grant);
      expect(store.current()).toBeTruthy();
      expect(await store.load()).toEqual(grant);
      expect(grantStore(join(dir, "copy"), "test")!.current()).toBe("");
      expect(grantStore(join(dir, "feeds"), "other")!.current()).toBe("");
      const before = store.current();
      const next = { ...grant, client_id: "another-client" };
      await expect(store.save(next, "not-current")).rejects.toThrow();
      expect(await store.load()).toEqual(grant);
      await store.save(next, before);
      expect(await store.load()).toEqual(next);
      await expect(store.save(grant, before)).rejects.toThrow();
      expect(await store.load()).toEqual(next);
      store.disconnect();
      expect(store.current()).toBe("");
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  },
  45000,
);
