import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import { expect, it } from "vitest";
import { repeatsSummary, usefulDepth } from "../shared/reading-depth.ts";

it("prefers Essence for the licensed election announcement, retaining the term dates and turnout in Original", () => {
  const html = readFileSync(
    new URL("./feeds/fixtures/debian-election-body.html", import.meta.url),
    "utf8",
  );
  const p = [...parseHTML(html).document.querySelectorAll("p")].map(
    (e) => e.textContent,
  );
  expect(p).toHaveLength(5);
  expect(usefulDepth(p)).toBe("essence");
  expect(usefulDepth(Array(30).fill(p).flat())).toBe("essence");
});

it("offers Brief for a roundup of distinct voices, and Understanding for developed arguments", () => {
  const round = [
    "By June Bell\nThe island archive reminds me of the neighbours who first shared their songs.",
    "By Tia Lane\nI value the open catalogue because families on the mainland can consult it.",
    "By Kara Diaz\nFor me, the volunteer translators are the most important part.",
  ];
  expect(usefulDepth(round)).toBe("brief");
  expect(
    usefulDepth([
      ...round,
      "By Rowan Ash\nOur survey found fewer recordings after the storms. Several collections stayed inland because the boats stopped. However, inland holdings still grew.",
      "By Ada Kern\nWe recorded the oldest songs on wax. Modern transfers reveal quieter notes because they reduce noise. The tonal shift may also reflect the age of the discs.",
    ]),
  ).toBe("understanding");
});

it("keeps Understanding when short attributed comments follow a developed passage", () => {
  const report = [
    "Gauges recorded a rise; wind explains part of it; however calibration remains uncertain.",
  ];
  expect(usefulDepth(report)).toBe("understanding");
  expect(
    usefulDepth([
      ...report,
      "By Ada Kern: I welcome the update.",
      "By June Bell: We will watch the inlet.",
    ]),
  ).toBe("understanding");
});

it("values evidence, explanation and a qualification even in one compact paragraph", () => {
  expect(
    usefulDepth([
      "Gauges recorded a rise; wind explains part of it; however calibration remains uncertain.",
    ]),
  ).toBe("understanding");
  expect(
    usefulDepth([
      "Doors open Wednesday.",
      "Doors open Wednesday.",
      "In other words, doors open Wednesday.",
      "Read more about Wednesday.",
    ]),
  ).toBe("essence");
  expect(
    usefulDepth(
      Array.from(
        { length: 40 },
        (_, i) => "Building " + i + " opens on Wednesday.",
      ),
    ),
  ).toBe("essence");
  expect(usefulDepth([])).toBe("essence");
});

it("recognises developed sections without English discourse markers", () => {
  expect(
    usefulDepth([
      "Las familias recogen el agua del barranco. El depósito conserva una reserva. La arena protege el fondo.",
      "El taller distribuye las piezas nuevas. Las bombas antiguas giran lentamente.",
      "El municipio mantiene otras fuentes. Los vecinos pagan cuotas diferentes.",
    ]),
  ).toBe("understanding");
});

it("does not spend a review on repeated sentences but preserves changes of meaning", () => {
  const earlier = ["One inlet rose 0.25 m. Both gauges may drift."];
  expect(
    repeatsSummary(
      ["Both gauges may drift.", "One inlet rose 0.25 m."],
      earlier,
    ),
  ).toBe(true);
  expect(repeatsSummary(["Both gauges drift."], earlier)).toBe(false);
  expect(repeatsSummary(["One inlet rose 25 m."], earlier)).toBe(false);
});
