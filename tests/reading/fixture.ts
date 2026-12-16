import { ownerPreview } from "../owner/preview.ts";
import { rss, example } from "../feeds/publisher.ts";
import {
  qwenEngine,
  qwenEssenceEngine,
  type StageSummary,
} from "../../shared/summary.ts";
import { LocalQwen } from "../../service/local-qwen.ts";
import { summaryCacheKey } from "../../service/summaries.ts";

// Handwritten fiction for inspecting the actual subscriptions UI. Nothing
// from a personal library, the network or an inference service is used.
type Story = {
  title: string;
  author: string;
  publication: string;
  paragraphs: string[];
  essence?: string;
  brief?: string;
  understanding?: string[];
  excerpt?: boolean;
};
const stories: Story[] = [
  {
    publication: "Common Ground",
    author: "Tess Alder",
    title: "What happens when a city uncovers a river?",
    essence:
      "Opening a buried stretch of the Lark gave floodwater somewhere to go and made a neighbourhood cooler on summer afternoons.",
    brief:
      "For a century the Lark ran under a road in East Bracken. Engineers opened three blocks of the river and gave the water room to spread into a park. The first two summers brought cooler afternoons along the banks, although the city has yet to test the new floodplain in a severe storm.",
    understanding: [
      "East Bracken used to keep the Lark out of sight in a brick tunnel. Removing three blocks of road made space for a low park where rising water can spread through grass and reeds before reaching the streets.",
      "The first two summers suggest a benefit on ordinary days. Afternoons along the banks were cooler than on nearby streets. How the park will handle a severe storm remains an open question.",
      "The new footbridge has also become a meeting place for people counting swifts, a use the planners never anticipated.",
    ],
    paragraphs: [
      "For a century, the Lark ran through a brick tunnel under East Bracken. Two years ago the city removed three blocks of road and opened the river to the sky again.",
      "The engineers designed a low park beside the channel. When water rises, the grass and reeds take the overflow before it reaches the streets.",
      "For two summers, afternoon temperatures along the new banks have been lower than on neighbouring streets. The team has yet to see how the new floodplain will cope with a severe storm.",
      "On quiet evenings, a small group meets on the footbridge to count swifts. No one thought to put a bird count in the original plans.",
    ],
  },
  {
    publication: "The Marginalia",
    author: "Anya Reed",
    title: "The case for reading the same book twice",
    essence:
      "On a second reading, the pull of the plot fades enough to notice how a writer quietly taught us what to expect.",
    paragraphs: [
      "On my first reading I was racing to learn what would happen. On my second, the same pages seemed to move at an entirely different pace.",
      "With the pull of the plot gone, I noticed how the author had quietly taught me what to expect through the order of a few ordinary details.",
    ],
  },
  {
    publication: "Field Record",
    author: "Malik Bell",
    title: "Mapping the sea by listening to it",
    essence:
      "A chain of underwater microphones is helping researchers follow whale migrations through winter, when survey boats rarely sail.",
    paragraphs: [
      "The winter survey boats rarely sail, leaving a gap in the map of whale movements along this coast.",
      "A chain of microphones on the seabed now helps the survey team track migrating whales through the winter. Silent animals still pass undetected.",
    ],
  },
  {
    publication: "Northbound",
    author: "Lou Garay",
    title: "The last night train across the valley",
    paragraphs: [
      "Photograph by the Northbound archive. A train stands at platform three before the last winter departure.",
      "People came from both sides of the valley to wave goodbye. The night service will be replaced by a morning train next year.",
    ],
  },
  {
    publication: "Small Hours",
    author: "Ellis Day",
    title: "How sleep reshapes a memory",
    essence:
      "In a small experiment, volunteers remembered the gist of a story after a nap but were less sure of its exact wording.",
    paragraphs: [
      "Thirty volunteers read an unfamiliar story before a short afternoon nap. They recalled its central idea when they woke.",
      "Many were less certain of the precise words. This small study had no comparison group, so the contribution of sleep remains uncertain.",
    ],
    excerpt: true,
  },
  {
    publication: "Common Ground",
    author: "Tess Alder",
    title: "A garden built for the dry years",
    essence:
      "A neighbourhood garden now keeps its soil moist through dry spells with rainwater collected from a nearby school roof.",
    paragraphs: [
      "The school has a wide roof but very little ground. The neighbouring garden has plenty of soil and very little water.",
      "Together they built a tank to collect rain from the school roof. The gardeners use it to keep the soil damp in the dry weeks.",
    ],
  },
  {
    publication: "The Marginalia",
    author: "Anya Reed",
    title: "In praise of an unfinished notebook",
    essence:
      "Leaving a page incomplete makes it easier for the writer to return to a thought while it still feels open to change.",
    paragraphs: [
      "I used to close every day with a tidy paragraph. In the morning I found I had little to add.",
      "Now I leave a page unfinished. A thought that still feels open to change is easier to return to.",
    ],
  },
  {
    publication: "The Workshop",
    author: "Jai North",
    title: "Where old radios go for a second life",
    paragraphs: [
      "Once a month the shutters of the old post office open for a repair morning. There are always more radios than anything else.",
      "The volunteers say the hardest part of a repair is often finding a diagram from the right decade.",
    ],
  },
  {
    publication: "Northbound",
    author: "Lou Garay",
    title: "The ferry that runs on library time",
    essence:
      "A small island ferry shifted its final departure by fifteen minutes so readers could take part in the library’s weekly discussion.",
    paragraphs: [
      "Until last month the ferry left before the end of the library’s weekly discussion.",
      "An extra fifteen minutes in port means people from the island can now stay until the last question and still get home.",
    ],
  },
  {
    publication: "Field Record",
    author: "Malik Bell",
    title: "Counting stars from the town square",
    essence:
      "After shops began turning off their signs at midnight, volunteers counted more visible stars on clear nights.",
    paragraphs: [
      "A year ago the shops on the square agreed to turn their signs off at midnight.",
      "Volunteers made counts of visible stars from the centre of the square. Their totals for clear nights have risen.",
    ],
  },
];
// Extra field notes for trying the automatic page boundary in the disposable
// preview. Keep the same ten stories in screenshots and comparison tests.
function fieldNotes() {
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
          (i + j) % 4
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
export async function readingPreview(directory = "dist", extended = false) {
  const library: typeof stories = extended
    ? [...stories, ...fieldNotes()]
    : stories;
  const site = await ownerPreview(false, directory, undefined, false, {
    role: "home",
    tailnet: {
      host: "preview.private-lab.ts.net",
      login: "fiction@example.org",
    },
    transport: async () => {
      throw Error("The fictional preview does not run a model.");
    },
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
