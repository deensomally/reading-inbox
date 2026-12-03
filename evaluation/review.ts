import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CaseEdition } from "./corpus.ts";
import type { Depth } from "../shared/summary.ts";

export interface Trial {
  anonymous: string;
  model: string;
  engine: string;
  hash: string;
  depth: Depth;
  outcome: string;
  paragraphs: string[];
  evidence: number[][];
  inputTokens: number | null;
  outputTokens: number | null;
  micros: number | null;
  elapsedMs: number;
  cacheMs: number | null;
  phase: string;
  servedModel?: string;
  loadMs?: number;
}
const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
export const weights = [35, 25, 20, 10, 10];
const criteria = [
  "Factual faithfulness",
  "Central message",
  "Nuance and caveats",
  "Appropriate depth",
  "Clarity and readability",
];
export interface Mark {
  ratings: number[];
  accepted: boolean;
  invention: boolean;
  unsupported: boolean;
  partial: "accurate" | "overstated" | "inapplicable";
  refusal: "justified" | "unjustified" | "inapplicable";
}
export function score(mark: Mark) {
  if (
    !Array.isArray(mark?.ratings) ||
    mark.ratings.length !== 5 ||
    mark.ratings.some((n) => !Number.isInteger(n) || n < 0 || n > 4) ||
    typeof mark.accepted !== "boolean" ||
    typeof mark.invention !== "boolean" ||
    typeof mark.unsupported !== "boolean" ||
    !["accurate", "overstated", "inapplicable"].includes(mark.partial) ||
    !["justified", "unjustified", "inapplicable"].includes(mark.refusal)
  )
    throw Error("Incomplete review.");
  return {
    qualified: !mark.invention && !mark.unsupported,
    points: mark.ratings.reduce((sum, n, i) => sum + (n * weights[i]) / 4, 0),
  };
}
export function writeReview(
  dir: string,
  cases: CaseEdition[],
  trials: Trial[],
) {
  const sections = cases
    .map((c) => {
      const entries = trials.filter((t) => t.hash === c.hash);
      if (!entries.length) return "";
      const source = c.paragraphs
        .map((p, i) => "<p><b>[" + (i + 1) + "]</b> " + escape(p) + "</p>")
        .join("");
      const articles = ["essence", "brief", "understanding"]
        .map((depth) =>
          entries
            .filter((t) => t.depth === depth)
            .sort((a, b) => a.anonymous.localeCompare(b.anonymous))
            .map((t, i) => {
              const text =
                t.outcome === "ok"
                  ? t.paragraphs
                      .map(
                        (p, j) =>
                          "<p>" +
                          escape(p) +
                          " <b>[" +
                          t.evidence[j].join(", ") +
                          "]</b></p>",
                      )
                      .join("")
                  : "<p>" + escape(t.outcome) + "</p>";
              return (
                '<fieldset data-id="' +
                escape(t.anonymous) +
                '"><legend>' +
                depth +
                " · response " +
                (i + 1) +
                "</legend>" +
                text +
                criteria
                  .map(
                    (label, j) =>
                      "<label>" +
                      label +
                      " (" +
                      weights[j] +
                      '%) <select class="rating"><option value="">Score</option>' +
                      [0, 1, 2, 3, 4]
                        .map((n) => "<option>" + n + "</option>")
                        .join("") +
                      "</select></label>",
                  )
                  .join("") +
                '<label><input type="checkbox" class="accepted"> Accept this response at the requested depth</label><label><input type="checkbox" class="invention"> Material factual invention</label><label><input type="checkbox" class="unsupported"> Missing or unsupported passage reference</label><label>Partial source <select class="partial"><option>inapplicable</option><option>accurate</option><option>overstated</option></select></label><label>Refusal <select class="refusal"><option>inapplicable</option><option>justified</option><option>unjustified</option></select></label></fieldset>'
              );
            })
            .join(""),
        )
        .join("");
      return (
        "<details><summary>" +
        escape(c.title) +
        " · " +
        escape(c.topic) +
        " · " +
        c.coverage +
        '</summary><p><a href="' +
        escape(c.url) +
        '">Revision ' +
        c.revision +
        " and contributor history</a> · " +
        escape(c.license) +
        "</p>" +
        "<p><b>Reviewer guide</b> " +
        escape(c.review) +
        "</p>" +
        source +
        articles +
        "</details>"
      );
    })
    .join("");
  writeFileSync(
    join(dir, "blind-review.html"),
    '<!doctype html><meta charset=utf-8><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'"><title>Reading Box · Blind comparison</title><style>body{max-width:52rem;margin:2rem auto;padding:0 1rem;font:17px/1.6 system-ui;color:#262320;background:#faf9f6}fieldset,details{margin:1rem 0;padding:1rem}label{display:block}summary,select,button{cursor:pointer}button{padding:.6rem}</style><h1>Blind comparison</h1><p>Compare each response against the numbered passages. Score each criterion from 0 (fails) to 4 (excellent). Flag any material invention or unsupported citation. Judge excerpts only against the supplied text. Record whether each refusal was justified. Candidate order varies by article and depth.</p><button id="save">Download scorecard</button> <label>Resume a saved scorecard <input id="resume" type="file" accept=".json"></label><p role="status" id="notice"></p>' +
      sections +
      `<script>
const fields=[...document.querySelectorAll("fieldset")];
function marks(){return Object.fromEntries(fields.map(f=>[f.dataset.id,{ratings:[...f.querySelectorAll(".rating")].map(e=>e.value===""?null:Number(e.value)),accepted:f.querySelector(".accepted").checked,invention:f.querySelector(".invention").checked,unsupported:f.querySelector(".unsupported").checked,partial:f.querySelector(".partial").value,refusal:f.querySelector(".refusal").value}]))}
document.querySelector("#save").onclick=()=>{const a=document.createElement("a");const u=URL.createObjectURL(new Blob([JSON.stringify(marks())],{type:"application/json"}));a.href=u;a.download="scorecard.json";a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)};
document.querySelector("#resume").onchange=async e=>{try{const data=JSON.parse(await e.target.files[0].text());for(const f of fields){const m=data[f.dataset.id];if(!m)continue;[...f.querySelectorAll(".rating")].forEach((s,i)=>s.value=m.ratings[i]??"");for(const k of ["accepted","invention","unsupported"])f.querySelector("."+k).checked=m[k]===true;for(const k of ["partial","refusal"])f.querySelector("."+k).value=m[k]}document.querySelector("#notice").textContent="Restored matching responses."}catch{document.querySelector("#notice").textContent="Could not read scorecard."}};
</script>`,
    { mode: 0o600 },
  );
}
