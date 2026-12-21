import { ownerPreview } from "../owner/preview.ts";
import { rss, example } from "../feeds/publisher.ts";
import {
  qwenEngine,
  qwenEssenceEngine,
  type StageSummary,
} from "../../shared/summary.ts";
import { LocalQwen } from "../../service/local-qwen.ts";
import { summaryCacheKey } from "../../service/summaries.ts";

import { stories } from "./stories.ts";

// Extra field notes for trying the automatic page boundary in the disposable
// preview. Keep the same ten stories in screenshots and comparison tests.
function fieldNotes(allPrepared: boolean) {
  const locations = [
    "East Bracken",
    "West Ferry",
    "Alder Bay",
    "Low Green",
    "Mere Hill",
    "The Cut",
  ];
  const topics = [
    ["Counting birds before the morning rush", "swifts", "above the town hall"],
    [
      "A night walk along the river",
      "hedgehogs",
      "in the grass along the towpath",
    ],
    [
      "What grows between the paving stones?",
      "different plants",
      "between the library steps and the market",
    ],
    [
      "Life in the old water garden",
      "newts",
      "in the restored ponds behind the school",
    ],
    [
      "The uncut meadow experiment",
      "butterflies",
      "in a single strip of unmown grass",
    ],
    [
      "At dusk, the old mill comes alive",
      "bats",
      "leaving their roost in the clock tower",
    ],
  ];
  return locations.flatMap((place, i) =>
    topics.map(([subject, species, site], j) => {
      const count = 3 + ((i * 7 + j * 11) % 23);
      return {
        publication: "Field Record",
        author: "Malik Bell",
        title: subject + " · " + place,
        essence:
          allPrepared || (i + j) % 4
            ? `Volunteers counted ${count} ${species} ${site} in ${place}, a first observation for next year’s comparison.`
            : undefined,
        paragraphs: [
          `Our survey volunteers counted ${count} ${species} ${site} in ${place} this week.`,
          "We have no previous counts for this site. The team will visit again next year to compare its observations.",
        ],
      };
    }),
  );
}
export async function readingPreview(
  directory = "dist",
  extended: boolean | "paged" = false,
  transport?: typeof fetch,
) {
  const library: typeof stories = extended
    ? [...stories, ...fieldNotes(extended === "paged")]
    : stories;
  const site = await ownerPreview(false, directory, undefined, false, {
    role: "home",
    tailnet: {
      host: "preview.private-lab.ts.net",
      login: "fiction@example.org",
    },
    transport:
      transport ??
      (async () => {
        throw Error("The fictional preview does not run a model.");
      }),
  });
  try {
    const db = site.catalog(),
      owner = "local";
    for (const [i, publication] of [
      ...new Set(library.map((s) => s.publication)),
    ].entries()) {
      const path = "/publication-" + i;
      const items = library
        .map((s, index) => {
          if (s.publication !== publication) return "";
          const tag = s.excerpt ? "description" : "content:encoded";
          return `<item><guid>fiction-${index}</guid><title>${s.title}</title><link>/post-${index}</link><author>${s.author}</author><pubDate>${new Date(Date.UTC(2026, 9, 18, 16 - index * 3)).toISOString()}</pubDate><${tag}><![CDATA[${s.paragraphs.map((p) => "<p>" + p + "</p>").join("")}]]></${tag}></item>`;
        })
        .join("");
      site.publisher.routes.set(path, {
        body: rss(
          items,
          "<copyright>https://creativecommons.org/licenses/by/4.0/</copyright>",
        ).replace("Field reports", publication),
      });
      await site
        .backend()
        .poller.subscribe(owner, example.replace("/feed", path));
    }
    for (const row of db.db.prepare("SELECT id FROM articles").all()) {
      const article = db.article(owner, String(row.id));
      const s = library.find((story) => story.title === article.title)!;
      function insert(summary: StageSummary) {
        const key = summaryCacheKey(
          owner,
          article.id,
          article.revision,
          article,
          summary.depth,
          summary.engine,
        );
        db.db
          .prepare("INSERT INTO ai_cache VALUES(?,?,?,?)")
          .run(key, article.id, article.revision, JSON.stringify(summary));
        if (summary.depth === "essence")
          db.db
            .prepare("UPDATE essence_jobs SET preview=? WHERE article_id=?")
            .run(JSON.stringify(summary), article.id);
      }
      if (s.essence)
        insert({
          depth: "essence",
          engine: qwenEssenceEngine,
          paragraphs: [s.essence],
          coverage: article.coverage,
          revision: article.revision,
          evidence: [s.brief ? [1, 2, 3] : [1, 2]],
        });
      if (s.understanding)
        insert({
          depth: "understanding",
          engine: qwenEngine,
          paragraphs: s.understanding,
          coverage: article.coverage,
          revision: article.revision,
          evidence: [[1, 2], [3], [4]],
        });
      if (s.brief)
        insert({
          depth: "brief",
          engine: qwenEngine,
          paragraphs: [s.brief],
          coverage: article.coverage,
          revision: article.revision,
          evidence: [[1, 2, 3]],
        });
    }
    new LocalQwen(db).configure(owner, true, 0, qwenEngine);
    return site;
  } catch (e) {
    await site.close();
    throw e;
  }
}
