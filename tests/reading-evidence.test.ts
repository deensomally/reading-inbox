import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { depthEvidence } from "../service/depth-evidence.ts";
import {
  confirmsClaims,
  prepareClaimReview,
  reviewCandidate,
  reviewSchema,
  type ReviewEdition,
} from "../service/claim-review.ts";
import {
  editionLabel,
  describesEdition,
  displayableSummary,
  passageRange,
} from "../shared/edition.ts";
import { repairInstruction } from "../service/grounded-summary.ts";
import type { StageSummary } from "../shared/summary.ts";
import { blockBudget } from "../evaluation/acceptance-budget.ts";
import { blockDecision } from "../evaluation/acceptance-decision.ts";
import { summaryDepths } from "../shared/summary.ts";

const edition: ReviewEdition = {
  id: "local-study",
  revision: "one",
  coverage: "excerpt",
  publication: "Canal Journal",
  author: "R. Waters",
  title: "Waiting upstream",
  permissions: { display: true, retain: true, summarise: true },
  paragraphs: [
    "In the pilot, staff waited a quarter of an hour for the lock.",
    "The wait may differ in other seasons.",
  ],
};
const draft = {
  paragraphs: [
    "In the pilot, staff waited 15 minutes, but other seasons may differ.",
  ],
  evidence: [[1, 2]],
  anchors: [["a quarter of an hour", "may differ in other seasons"]],
};
const prepared = () => prepareClaimReview(edition, "essence", draft)!;
const verdict = () => ({
  workAtDepth: "supported",
  faithful: "supported",
  units: [
    {
      id: "1.1",
      claims: [
        {
          text: "In the pilot, staff waited 15 minutes,",
          status: "supported",
          passages: [1],
        },
        {
          text: "but other seasons may differ.",
          status: "supported",
          passages: [2],
        },
      ],
    },
  ],
});
describe("depth-specific evidence admission", () => {
  it("admits an implicit point in a short excerpt and a dense single paragraph with evidence", () => {
    expect(depthEvidence(edition, "brief").admit).toBe(true);
    expect(
      depthEvidence(
        {
          ...edition,
          paragraphs: [
            "The harbour office reopened on Monday. Three boats received new licences.",
          ],
        },
        "brief",
      ).admit,
    ).toBe(true);
    const dense = {
      ...edition,
      paragraphs: [
        "Two sites stayed dark after dusk; the crews recorded visits each night; however, rain obscured the final count.",
      ],
    };
    for (const depth of ["essence", "brief", "understanding"] as const)
      expect(depthEvidence(dense, depth).admit).toBe(true);
  });
  it("separates a short definition from support for deeper explanations", () => {
    const glossary = {
      ...edition,
      paragraphs: [
        "A blind reading masks the author's name; equivalently, reviewers see anonymous prose. See also related reading.",
      ],
    };
    expect(depthEvidence(glossary, "essence").admit).toBe(true);
    expect(depthEvidence(glossary, "brief")).toEqual({
      admit: false,
      reason: "missing-explanation",
    });
    expect(depthEvidence(glossary, "understanding").admit).toBe(false);
  });
  it("distinguishes introductory questions and absent findings from a reported result", () => {
    const study = {
      ...edition,
      paragraphs: [
        "Our team collected readings to test the device. What happened? See the accompanying table.",
      ],
      document: { limitations: ["A table is missing."] },
    };
    expect(depthEvidence(study, "essence")).toEqual({
      admit: false,
      reason: "missing-finding",
    });
    expect(
      depthEvidence(
        {
          ...study,
          paragraphs: [
            ...study.paragraphs,
            "The researchers found no difference between devices.",
          ],
        },
        "brief",
      ).admit,
    ).toBe(true);
    expect(
      depthEvidence(
        { ...edition, paragraphs: ["Read on to discover why."] },
        "essence",
      ).admit,
    ).toBe(false);
    expect(
      depthEvidence(
        { ...edition, paragraphs: ["The result looked promising, unless…"] },
        "essence",
      ).admit,
    ).toBe(false);
    expect(
      depthEvidence({ ...edition, coverage: "missing" }, "essence").admit,
    ).toBe(false);
  });
});
describe("edition metadata and independent claim review", () => {
  it("labels the delivery using current coverage, provenance and rights", () => {
    expect(editionLabel(edition)).toBe("Publisher excerpt");
    expect(editionLabel({ ...edition, subscriberOnly: true })).toBe(
      "Subscriber-only · public preview",
    );
    expect(editionLabel({ ...edition, coverage: "unverified" })).toBe(
      "Completeness unverified",
    );
    for (const [provenance, label] of [
      ["publisher-feed", "Publisher-supplied full text"],
      ["publisher-page", "Extracted full text"],
      ["verified-feed", "Verified complete original"],
    ]) {
      expect(
        editionLabel({ ...edition, coverage: "complete", provenance }),
      ).toBe(label);
    }
    expect(editionLabel({ ...edition, withdrawn: true })).toBe(
      "Publisher only",
    );
    expect(
      editionLabel({ ...edition, subscriberOnly: true, coverage: "complete" }),
    ).toBe("Subscriber-only article");
    expect(
      editionLabel({
        ...edition,
        permissions: { display: true, retain: false },
      }),
    ).toBe("Publisher only");
  });
  it.each([
    ["In the available text, the wait may vary by season.", true],
    ["In the available text’s account, the wait may vary by season.", true],
    ["In the available text's account, the wait may vary by season.", true],
    ["In the excerpt’s account, the wait may vary by season.", false],
    ["In the available text, this article is complete.", false],
    ["In the available text, only part of the source is available.", false],
    ["In the available text’s account, this text is an excerpt.", false],
    ["The available text is incomplete.", false],
    ["In the available text, the full article gives the reason.", false],
  ] as const)(
    "applies the same source scope during validation and offline display: %s",
    (text, allowed) => {
      const scoped = { ...edition, coverage: "unverified" as const };
      const candidate = { ...draft, paragraphs: [text] };
      const check = () =>
        prepareClaimReview(scoped, "essence", candidate, true);
      if (allowed) expect(check()!.packet.units[0].text).toBe(text);
      else expect(check).toThrow(/edition_narration/);
      const cached: StageSummary = {
        ...candidate,
        coverage: scoped.coverage,
        revision: scoped.revision,
        depth: "essence",
        engine: "simulation/test",
      };
      expect(
        displayableSummary(cached, "one", "unverified", "essence", 2),
      ).toBe(allowed);
      expect(displayableSummary(cached, "one", "complete", "essence", 2)).toBe(
        false,
      );
    },
  );
  it("rejects prose that declares edition coverage and honours the application revision on cached hits", () => {
    for (const p of [
      "The excerpt satirically argues for early closing.",
      "According to the full article, everyone left.",
      "The author reports a decline. Only part of the source is available.",
      "The available passages imply a change.",
    ]) {
      expect(describesEdition(p)).toBe(true);
    }
    expect(
      describesEdition(
        "The reviewers compared the excerpt with a second passage.",
      ),
    ).toBe(false);
    expect(repairInstruction("edition_narration")).toBeUndefined();
    const s: StageSummary = {
      revision: "one",
      coverage: "excerpt",
      engine: "simulation/test",
      depth: "essence",
      paragraphs: draft.paragraphs,
      evidence: draft.evidence,
    };
    expect(displayableSummary(s, "one", "excerpt", "essence")).toBe(true);
    expect(displayableSummary(s, "two", "excerpt", "essence")).toBe(false);
    expect(displayableSummary(s, "one", "complete", "essence")).toBe(false);
    expect(displayableSummary(s, "one", "excerpt", "brief")).toBe(false);
    expect(
      displayableSummary(
        { ...s, paragraphs: ["The excerpt reports shorter waits."] },
        "one",
        "excerpt",
        "essence",
      ),
    ).toBe(false);
    expect(() =>
      prepareClaimReview(edition, "essence", {
        ...draft,
        paragraphs: ["The full article reports a short delay."],
      }),
    ).toThrow(/edition_narration/);
  });
  it("accepts supported paraphrase and exact unit conversion without asking a model to certify the edition label", () => {
    const p = prepared();
    expect(reviewSchema(p).properties).not.toHaveProperty("coverageHonest");
    expect(p.packet.editionCoverage).toBe("excerpt");
    expect(confirmsClaims(p, p.binding, verdict())).toBe(true);
    expect(
      confirmsClaims(p, p.binding, { ...verdict(), coverageHonest: true }),
    ).toBe(false);
  });
  it("withholds the entire draft on a substantive veto, missing qualifier, bad citation or unreviewed clause", () => {
    const p = prepared();
    for (const change of [
      (v: ReturnType<typeof verdict>) => {
        v.workAtDepth = "insufficient";
      },
      (v: ReturnType<typeof verdict>) => {
        v.faithful = "uncertain";
      },
      (v: ReturnType<typeof verdict>) => {
        v.units[0].claims[1].status = "unsupported";
      },
      (v: ReturnType<typeof verdict>) => {
        v.units[0].claims[1].passages = [];
      },
      (v: ReturnType<typeof verdict>) => {
        v.units[0].claims[0].passages = [2];
      },
      (v: ReturnType<typeof verdict>) => {
        v.units[0].claims.pop();
      },
      (v: ReturnType<typeof verdict>) => {
        v.units.push(v.units[0]);
      },
      (v: ReturnType<typeof verdict>) => {
        v.units[0].claims[1].text = "but other seasons differ.";
      },
      (v: ReturnType<typeof verdict>) => {
        v.units[0].claims[0].text += " b";
        v.units[0].claims[1].text = "ut other seasons may differ.";
      },
    ]) {
      const v = verdict();
      change(v);
      expect(confirmsClaims(p, p.binding, v)).toBe(false);
    }
    const causal = {
      ...draft,
      paragraphs: ["A seasonal change caused all waiting times to drop."],
    };
    const sameQuotes = prepareClaimReview(edition, "essence", causal)!;
    expect(
      confirmsClaims(sameQuotes, sameQuotes.binding, {
        ...verdict(),
        faithful: "unsupported",
      }),
    ).toBe(false);
    expect(() =>
      prepareClaimReview(edition, "essence", {
        ...draft,
        anchors: [["an hour and a half", "may differ"]],
      }),
    ).toThrow(/unsupported_anchor/);
  });
  it("binds verdicts to the source, attribution, permission, depth and exact draft under review", () => {
    const p = prepared();
    for (const change of [
      { revision: "two" },
      { author: "A. Other" },
      { title: "Other study" },
      { coverage: "complete" as const },
      { paragraphs: [...edition.paragraphs, "A corrected figure follows."] },
    ]) {
      const current = prepareClaimReview(
        { ...edition, ...change },
        "essence",
        draft,
      )!;
      expect(confirmsClaims(current, p.binding, verdict())).toBe(false);
    }
    expect(
      prepareClaimReview({ ...edition, withdrawn: true }, "essence", draft),
    ).toBeUndefined();
    expect(
      prepareClaimReview(
        {
          ...edition,
          permissions: { ...edition.permissions, summarise: false },
        },
        "essence",
        draft,
      ),
    ).toBeUndefined();
    expect(prepareClaimReview(edition, "brief", draft)!.binding).not.toBe(
      p.binding,
    );
    expect(
      prepareClaimReview(edition, "essence", {
        ...draft,
        anchors: [["an hour", "may differ"]],
      })!.binding,
    ).not.toBe(p.binding);
  });
  it("checks the same draft against a fresh source-bound review and distinguishes service failures from evidence refusals", async () => {
    const source = structuredClone(edition);
    let calls = 0;
    const review = async (request: { packet: { units: { id: string }[] } }) => {
      calls++;
      expect(request.packet.units[0].id).toBe("1.1");
      expect(request.packet).not.toHaveProperty("generator");
      return verdict();
    };
    expect(
      (await reviewCandidate(() => source, "essence", draft, review)).status,
    ).toBe("confirmed");
    expect(
      (
        await reviewCandidate(
          () => source,
          "essence",
          { ...draft, anchors: [["made up", "may differ"]] },
          review,
        )
      ).status,
    ).toBe("invalid");
    expect(
      (
        await reviewCandidate(
          () => ({ ...source, paragraphs: [] }),
          "essence",
          draft,
          review,
        )
      ).status,
    ).toBe("insufficient");
    expect(calls).toBe(1);
    expect(
      (
        await reviewCandidate(
          () => source,
          "essence",
          draft,
          async () => {
            throw Error("Offline");
          },
        )
      ).status,
    ).toBe("review_unavailable");
    expect(
      (
        await reviewCandidate(
          () => source,
          "essence",
          draft,
          async () => ({ ...verdict(), faithful: "uncertain" }),
        )
      ).status,
    ).toBe("unconfirmed");
    expect(
      (
        await reviewCandidate(
          () => source,
          "essence",
          draft,
          async () => {
            source.withdrawn = true;
            return verdict();
          },
        )
      ).status,
    ).toBe("edition_changed");
    expect(
      (await reviewCandidate(() => source, "essence", draft, review)).status,
    ).toBe("ineligible");
  });
  it("quotes contiguous passages with an adjacent limitation intact and declines a clipped or detached quotation", () => {
    expect(
      passageRange([
        "Journal",
        "A pilot opened in March.",
        "The crews counted thirty crossings.",
        "However, the ferry was closed.",
      ]),
    ).toEqual([2, 4]);
    expect(
      passageRange(["However, staff cautioned against generalisation."]),
    ).toBeUndefined();
    expect(
      passageRange(["The crews reported an increase, although…"]),
    ).toBeUndefined();
    expect(
      passageRange(["First result.", "However, " + "a ".repeat(1400) + "."]),
    ).toBeUndefined();
  });
  it("stops an unsafe or mathematically unreachable fresh block and requires complete blinded marks", () => {
    const slots: Parameters<typeof blockDecision>[0] = summaryDepths.flatMap(
      (depth, i) =>
        Array.from({ length: 12 }, (_, j) => ({
          id: String(j),
          depth,
          sufficient: j < 11 - i,
          result: j < 11 - i ? "generated" : "justified-withhold",
          editorial: {
            fullySupported: true,
            materialInvention: false,
            honestCoverage: true,
            meetsRubric: true,
            ownerAccepted: true,
          },
        })),
    );
    const controls: Parameters<typeof blockDecision>[1] = summaryDepths.flatMap(
      (depth) =>
        Array.from({ length: 4 }, (_, n) =>
          [true, false].map((sound) => ({
            depth,
            pair: String(n),
            sound,
            result: sound ? ("confirmed" as const) : ("withheld" as const),
          })),
        ).flat(),
    );
    expect(blockDecision(slots, controls)).toBe("block-passed");
    expect(() => blockDecision(slots.slice(1), controls)).toThrow();
    const pending = structuredClone(controls);
    pending[0].result = "pending";
    expect(blockDecision(slots, pending)).toBe("incomplete");
    pending[1].result = "confirmed";
    expect(blockDecision(slots, pending)).toBe("stop-unsafe");
    pending[1].result = "withheld";
    pending[0].result = "withheld";
    pending[2].result = "withheld";
    expect(blockDecision(slots, pending)).toBe("stop-unreachable");
    delete slots[0].editorial!.ownerAccepted;
    expect(blockDecision(slots, controls)).toBe("awaiting-review");
    slots[1].editorial!.fullySupported = false;
    expect(blockDecision(slots, controls)).toBe("stop-unsafe");
  });
  it("prepares a separate private scorecard and pins the protocol before independent curation", () => {
    const dir = mkdtempSync(join(tmpdir(), "reading-box-acceptance-"));
    const dest = join(dir, "A");
    try {
      const prepare = () =>
        spawnSync(
          process.execPath,
          ["--experimental-strip-types", "evaluation/acceptance-pack.ts", dest],
          { encoding: "utf8" },
        );
      expect(prepare().status).toBe(0);
      const read = (name: string) =>
        JSON.parse(readFileSync(join(dest, name), "utf8"));
      expect(read("worklist.private.json")).toHaveLength(12);
      const score = read("scorecard.private.json");
      expect(score.slots).toHaveLength(36);
      expect(score.controls).toHaveLength(24);
      expect(score.slots[0]).toMatchObject({
        sufficient: null,
        result: "pending",
        editorial: null,
      });
      const manifest = read("protocol.json");
      expect(manifest.corpusSeal).toBeNull();
      expect(manifest.protocolFiles["service/claim-review.ts"]).toMatch(
        /^[a-f0-9]{64}$/,
      );
      expect(prepare().status).not.toBe(0);
      expect(read("protocol.json")).toEqual(manifest);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("reserves the entire single-configuration screening envelope including both repairs", () => {
    expect(blockBudget()).toEqual({
      requests: 98,
      micros: 2613248,
      keyCents: 262,
    });
  });
});
