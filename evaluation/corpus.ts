import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { parseHTML } from "linkedom";

export interface SourceCase {
  topic: string;
  title: string;
  host: string;
  revision: number;
  scope?: "full";
  expectedHash: string;
  selection?: number[];
  review: string;
}
export interface CaseEdition extends SourceCase {
  paragraphs: string[];
  coverage: "complete" | "excerpt";
  hash: string;
  url: string;
  license: string;
}
export const manifest: SourceCase[] = JSON.parse(
  readFileSync(new URL("./corpus.json", import.meta.url), "utf8"),
);
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export async function prepareCorpus(directory: string) {
  const results: CaseEdition[] = [];
  for (const c of manifest) {
    const url = "https://" + c.host + "/w/index.php?oldid=" + c.revision;
    const file = join(directory, "source-" + c.revision + ".json");
    let paragraphs: string[];
    if (existsSync(file)) paragraphs = JSON.parse(readFileSync(file, "utf8"));
    else {
      const address =
        "https://" +
        c.host +
        "/w/api.php?action=parse&format=json&prop=text%7Crevid&oldid=" +
        c.revision;
      let res: Response | undefined;
      for (let attempt = 0; attempt < 3; attempt++) {
        res = await fetch(address, {
          signal: AbortSignal.timeout(45000),
          headers: {
            "User-Agent":
              "ReadingBox/1.0 (https://github.com/deensomally/reading-inbox)",
          },
          redirect: "error",
        });
        if (res.ok || ![429, 502, 503, 504].includes(res.status)) break;
        await res.body?.cancel();
        await new Promise((r) =>
          setTimeout(
            r,
            Math.min(
              60000,
              Math.max(
                1500,
                Number(res!.headers.get("retry-after") ?? 2) * 1000,
              ),
            ),
          ),
        );
      }
      if (!res?.ok)
        throw Error(
          "Publisher HTTP " + res?.status + " for revision " + c.revision,
        );
      const data = await res.json();
      if (data.parse?.revid !== c.revision || data.parse?.title !== c.title)
        throw Error("Publisher revision mismatch");
      const doc = parseHTML(data.parse.text["*"]).document;
      const news = c.host === "en.wikinews.org";
      if (
        news &&
        !doc.querySelector(
          'a[href="https://creativecommons.org/licenses/by/2.5/"]',
        )
      )
        throw Error("Check the news edition licence.");
      doc
        .querySelectorAll(
          "script,style,table,figure,img,blockquote,sup,.noprint,.mw-editsection,.hatnote,.licenseContainer,.licensetpl,.ws-noexport,.reference,.navbox,.pagenum",
        )
        .forEach((n) => n.remove());
      const all = Array.from(
        doc.querySelectorAll(news ? ".mw-parser-output > p" : "p"),
        (p) => p.textContent.trim().replace(/\s+/g, " "),
      ).filter((p) => p.length > 30);
      if (!all.length) throw Error("No usable prose for " + c.title);
      if (c.selection) paragraphs = c.selection.map((i) => all[i]);
      else if (c.scope === "full") paragraphs = all;
      else {
        // Keep entire paragraphs, distributed across the source for longer
        // essays. All selections (including leads) are explicitly excerpts.
        paragraphs = [];
        const indexes =
          c.topic === "Long-form opinion"
            ? [
                ...new Set([
                  0,
                  1,
                  Math.floor(all.length / 2),
                  all.length - 2,
                  all.length - 1,
                ]),
              ]
            : all.map((_, i) => i);
        for (const i of indexes) {
          const p = all[i];
          if (!p) continue;
          if (Buffer.byteLength([...paragraphs, p].join("\n\n")) > 4600) break;
          paragraphs.push(p);
          if (paragraphs.length >= 6) break;
        }
      }
      if (!paragraphs.length) throw Error("Empty sample " + c.title);
      writeFileSync(file, JSON.stringify(paragraphs), { mode: 0o600 });
    }
    const digest = hash(JSON.stringify(paragraphs));
    if (digest !== c.expectedHash)
      throw Error("Frozen edition changed: " + c.title);
    results.push({
      ...c,
      paragraphs,
      hash: digest,
      coverage: c.scope === "full" ? "complete" : "excerpt",
      url,
      license:
        c.host === "en.wikinews.org"
          ? "CC BY 2.5"
          : c.host === "en.wikipedia.org"
            ? "CC BY-SA 4.0"
            : "Public domain original; Wikimedia transcription under CC BY-SA 4.0",
    });
  }
  return results;
}

export function loadCorpus(directory: string): CaseEdition[] {
  return manifest.map((c) => {
    const paragraphs = JSON.parse(
      readFileSync(join(directory, "source-" + c.revision + ".json"), "utf8"),
    );
    if (
      !Array.isArray(paragraphs) ||
      !paragraphs.length ||
      !paragraphs.every((p) => typeof p === "string") ||
      hash(JSON.stringify(paragraphs)) !== c.expectedHash
    )
      throw Error("Source verification failed for " + c.title);
    return {
      ...c,
      paragraphs,
      coverage: c.scope === "full" ? "complete" : "excerpt",
      hash: c.expectedHash,
      url: "https://" + c.host + "/w/index.php?oldid=" + c.revision,
      license:
        c.host === "en.wikinews.org"
          ? "CC BY 2.5"
          : c.host === "en.wikipedia.org"
            ? "CC BY-SA 4.0"
            : "Public domain original; Wikimedia transcription under CC BY-SA 4.0",
    };
  });
}
