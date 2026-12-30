import { it, expect } from "vitest";
import { localFixture } from "./ai/qwen-fixture.ts";
import { continuousEssence, checkEssenceEvidence } from "../service/qwen.ts";
import { reviewExplanation } from "../shared/essence-review.ts";
import type { ReviewEdition } from "../service/claim-review.ts";

const inlet: ReviewEdition & { permissions: { copy: boolean } } = {
  id: "inlet",
  title: "The harbour survey",
  publication: "Fictional post",
  revision: "one",
  coverage: "complete",
  permissions: { display: true, retain: true, summarise: true, copy: true },
  paragraphs: [
    "The town held a meeting on the following Tuesday.",
    "The harbour survey in 2024 recorded a rise of 6 metres near the inlet.",
    "Dr Vale says tidal changes might explain the rise. The cause is still uncertain.",
  ],
};
const claim =
  "Vale says tides may explain a 6 metre rise at the inlet in 2024.";
function local(
  override?: (
    keys: string[],
    step: number,
  ) => Record<string, string> | undefined,
) {
  const fx = localFixture();
  let reviews = 0;
  const session = {
    signal: new AbortController().signal,
    guard() {},
    transport: async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const keys: string[] =
        JSON.parse(String(init?.body ?? "{}")).format?.required ?? [];
      if (keys.includes("overall")) {
        const changes = override?.(keys, ++reviews);
        fx.data.review = changes
          ? {
              ...Object.fromEntries(keys.map((k) => [k, "supported"])),
              ...changes,
            }
          : undefined;
      }
      return fx.transport(url, init);
    },
  };
  fx.data.point = { text: claim, via: [1] };
  return { ...fx, session };
}
it("finds both the measurement and its speaker before regenerating a valid line", async () => {
  const fx = local();
  const r = await continuousEssence(inlet, fx.session, { admit: true });
  expect(fx.calls).toEqual(["essence", "review", "review"]);
  expect(r.paragraphs).toEqual([claim]);
  expect(r.evidence).toEqual([[2, 3]]);
  expect(r.advisory).toBeUndefined();
  for (const packet of fx.packets.slice(1))
    expect(packet).toMatchObject({
      claims: { s1: { text: claim, ids: [2, 3] } },
    });
});
it("retries only an unrelated citation and keeps every original word", async () => {
  const fx = local((_, n) => (n === 1 ? { s1_p1: "unsupported" } : undefined));
  fx.data.point = {
    text: "The harbour survey measured a rise near the inlet.",
    via: [1, 2],
  };
  const r = await continuousEssence(inlet, fx.session, { admit: true });
  expect(r.evidence).toEqual([[2]]);
  expect(r.paragraphs).toEqual([fx.data.point.text]);
  expect(fx.calls).toEqual(["essence", "review", "review", "review"]);
});
it("retains the warning without repeating a rejected citation review", async () => {
  const fx = local((_, n): Record<string, string> | undefined =>
    n === 1
      ? { s1_p1: "unsupported" }
      : n === 2
        ? { s1_p3: "unsupported" }
        : undefined,
  );
  fx.data.point = { text: claim, via: [1, 2] };
  const r = await continuousEssence(
    {
      ...inlet,
      author: "Vale",
      paragraphs: [
        "Vale attended the town meeting.",
        inlet.paragraphs[1],
        "Vale says tides may explain why the level rose near the inlet.",
      ],
    },
    { ...fx.session, correct: true },
    { admit: true },
  );
  expect(r.advisory).toBe(true);
  expect(r.reviewIssues).toContain("citation-unsupported");
  expect(r.evidence).toEqual([[1, 2]]);
  expect(fx.calls).toEqual(["essence", "review", "review", "essence"]);
});
it.each(["dates", "figures", "names", "attribution", "qualifications"])(
  "a dissent on %s keeps the exact draft and a specific reason",
  async (key) => {
    const fx = local((keys) =>
      keys.includes(key) ? { [key]: "unsupported" } : undefined,
    );
    const r = await checkEssenceEvidence(inlet, claim, [2, 3], fx.session);
    expect(r.advisory).toBe(true);
    expect(r.reviewIssues).toEqual([key + "-unsupported"]);
    expect(reviewExplanation(r.reviewIssues)).toContain(
      "lacked direct support",
    );
    expect(r.paragraphs).toEqual([claim]);
    expect(fx.calls).toEqual(["review", "review"]);
  },
);
it("never upgrades an adverse sentence by swapping passages", async () => {
  const fx = local(() => ({ s1: "unsupported" }));
  fx.data.point = { text: "Tides definitely caused the rise.", via: [1, 3] };
  const r = await continuousEssence(inlet, fx.session, { admit: true });
  expect(r.reviewIssues).toContain("claim-unsupported");
  expect(r.evidence).toEqual([[1, 3]]);
  expect(fx.calls).toEqual(["essence", "review"]);
});
it("preserves the original veto even if another reviewer would approve", async () => {
  const fx = local((_, n) => (n === 1 ? { s1_p2: "uncertain" } : undefined));
  const r = await checkEssenceEvidence(inlet, claim, [2, 3], fx.session);
  expect(r.reviewIssues).toEqual(["citation-uncertain"]);
  expect(fx.calls).toEqual(["review"]);
});
it("never clears a number or attribution failure on a favourable review", async () => {
  const fx = local();
  const r = await checkEssenceEvidence(
    inlet,
    "Parker says the water rose 12 metres.",
    [2, 3],
    fx.session,
  );
  expect(r.reviewIssues).toEqual(["speaker-missing", "number-missing"]);
  expect(r.advisory).toBe(true);
});
it("a short-lived description is checked even after a simpler retry", async () => {
  const fx = local();
  const text = "Wind may account for higher water.";
  const first = inlet.paragraphs[0];
  fx.data.point = { text: first, via: [1] };
  const run = fx.session.transport;
  fx.session.transport = async (...args) => {
    const out = await run(...args);
    if (fx.calls.length === 1) fx.data.point.text = text;
    return out;
  };
  const r = await continuousEssence(
    {
      ...inlet,
      descriptionOnly: true,
      coverage: "excerpt",
      paragraphs: [
        first + " Harbour levels may have risen due to strong winds.",
      ],
    },
    fx.session,
    { admit: false, reason: "unfinished" },
  );
  expect(fx.calls).toEqual(["essence", "essence", "review", "review"]);
  expect(r.reviewIssues).toEqual(["simpler-draft", "unfinished"]);
  expect(r.paragraphs).toEqual([text]);
  expect(JSON.stringify(r)).not.toContain(first);
});
it("stops review before a local request on revoked rights", async () => {
  const fx = local();
  await expect(
    checkEssenceEvidence(
      { ...inlet, useLimits: { localAI: true } },
      claim,
      [2, 3],
      fx.session,
    ),
  ).rejects.toMatchObject({ code: "ineligible" });
  expect(fx.calls).toHaveLength(0);
});

it("replaces a rejected draft only after a fresh paraphrase passes full and isolated evidence checks", async () => {
  for (const reject of [true, false]) {
    const fx = local((_, n): Record<string, string> | undefined =>
      n === 1
        ? { s1: "unsupported" }
        : reject && n === 4
          ? { names: "unsupported" }
          : undefined,
    );
    fx.data.point = {
      text: "The cause of the flooding was clearly the tide.",
      via: [2],
    };
    const original = fx.data.point.text,
      run = fx.session.transport;
    fx.session.transport = async (...args) => {
      const r = await run(...args);
      if (fx.calls.length === 2) fx.data.point = { text: claim, via: [2, 3] };
      return r;
    };
    const next = await continuousEssence(
      inlet,
      { ...fx.session, correct: true },
      { admit: true },
    );
    expect(next.paragraphs).toEqual([reject ? original : claim]);
    expect(!!next.advisory).toBe(reject);
    expect(fx.calls).toEqual([
      "essence",
      "review",
      "essence",
      "review",
      "review",
      "review",
    ]);
    expect(
      (fx.packets.at(-1) as { passages: unknown[] }).passages,
    ).toHaveLength(2);
  }
});
it("does not risk the first draft when the correction is copied text", async () => {
  const fx = local((_, n) => (n === 1 ? { s1: "unsupported" } : undefined));
  const run = fx.session.transport;
  fx.data.point.via = [2, 3];
  fx.session.transport = async (...args) => {
    const out = await run(...args);
    if (fx.calls.length === 2)
      fx.data.point = { text: inlet.paragraphs[1], via: [2] };
    return out;
  };
  const next = await continuousEssence(
    inlet,
    { ...fx.session, correct: true },
    { admit: true },
  );
  expect(next.advisory).toBe(true);
  expect(next.paragraphs).toEqual([claim]);
});

it("checks the end of a long edition for conflicts and preserves the sample warning", async () => {
  const fx = local((_, n) =>
    n === 2 ? { overall: "unsupported" } : undefined,
  );
  fx.data.point = {
    text: "The harbour survey points to an uncertain change in water levels.",
    via: [1],
  };
  const r = await continuousEssence(
    {
      ...inlet,
      paragraphs: [
        inlet.paragraphs[1],
        ...Array<string>(1200).fill(inlet.paragraphs[0]),
        "A final correction.",
      ],
    },
    { ...fx.session, correct: true },
    { admit: true },
  );
  expect(r.reviewIssues).toEqual(
    expect.arrayContaining(["sampled", "context-unsupported"]),
  );
  expect(r.advisory).toBe(true);
  expect((fx.packets.at(-1) as { passage: string }).passage).toContain(
    "A final correction.",
  );
});
