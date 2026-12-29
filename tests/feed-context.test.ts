import { describe, expect, it } from "vitest";
import { parseFeed } from "../service/parser.ts";
import { feedStructure, structure } from "../service/structure.ts";
import { parseFragment } from "parse5";

const url = "https://garden.example.org/feed";
const article =
  "<p>In the garden the pear trees blossomed before the frost. The late apples escaped damage.</p><p>Apple blossom appeared three weeks later.</p>";
const promo =
  "<p>Some content is free, most is subscriber only; <a href='/subscribe'>subscribe here</a>.</p>";
const advice =
  "<ol><li><p>Keep the recovery codes for your account safe. Print them on paper; do not store them on your phone.</p></li></ol>";
function entry(body: string, summary = "...", rights = "", storeText = true) {
  return parseFeed(
    '<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Garden</title>' +
      rights +
      '<item><title>Pears</title><guid isPermaLink="false">one</guid><link>https://garden.example.org/p/pears</link><description><![CDATA[' +
      summary +
      "]]></description><content:encoded><![CDATA[" +
      body +
      "]]></content:encoded></item></channel></rss>",
    url,
    { storeText },
  ).entries[0].content;
}
describe("local feed recovery", () => {
  it("keeps the public feed body with a general mixed subscription message and qualifies the edition", () => {
    const a = entry(promo + article);
    expect(a.subscriberOnly).toBeFalsy();
    expect(a.coverage).toBe("unverified");
    expect(a.permissions.summarise).toBe(true);
    expect(a.paragraphs.join(" ")).toContain("late apples");
    expect(a.paragraphs.join(" ")).toContain("subscriber only");
    expect(entry(promo + article + "<p>Continue reading</p>").coverage).toBe(
      "excerpt",
    );
  });
  it.each([
    "<p>This post is subscriber only.</p>",
    "<p>For paid subscribers</p>",
    "<p>Subscribe to read the full post.</p>",
    '<section class="paywall">Hidden</section>',
    '<span itemprop="isAccessibleForFree" content="false"></span>',
    "<p>Some content is free, this story is subscriber only.</p>",
    '<p data-label="Some content is free, most is subscriber only">Text</p>',
  ])("keeps the access boundary for %s", (boundary) => {
    for (const body of [boundary, promo + boundary, boundary + promo]) {
      const a = entry(body + article, "Separate permitted preview.");
      expect(a.subscriberOnly).toBe(true);
      expect(a.paragraphs).toEqual(["Separate permitted preview."]);
      expect(a.coverage).toBe("excerpt");
    }
  });
  it("keeps explicit restrictions even when they span markup or come after a promotion", () => {
    const preview = "Independent public description.";
    for (const gate of [
      "<p>Subscribe <strong>to read</strong> the rest.</p>",
      '<meta content="false" itemprop="isAccessibleForFree">',
      "<p>This edition is subscriber&#32;only.</p>",
    ]) {
      expect(entry(promo + article + gate, preview).paragraphs).toEqual([
        preview,
      ]);
    }
    expect(
      entry(advice + article + "<p>Do not <em>store</em> this article.</p>")
        .permissions.retain,
    ).toBe(false);
  });
  it("keeps security advice in context and preserves the original wording", () => {
    const a = entry(advice + article);
    expect(a.permissions.summarise).toBe(true);
    expect(a.paragraphs.join(" ")).toContain(
      "do not store them on your phone.",
    );
    expect(a.paragraphs.join(" ")).toContain("late apples");
  });
  it.each([
    "<p>Do not store this article.</p>",
    "<p>Do not store them on your phone.</p>",
    "<p>These articles mention recovery codes. Do not store them on your phone.</p>",
    "<p>Archiving is prohibited.</p>",
    '<meta name="robots" content="noarchive">',
    '<div title="Keep recovery codes safe. Do not store them on your phone.">Hidden</div>',
  ])("keeps storage restrictions for %s", (ban) => {
    for (const body of [ban, advice + ban, ban + advice]) {
      const a = entry(body + article);
      expect(a.paragraphs).toEqual([]);
      expect(a.permissions.retain).toBe(false);
    }
  });
  it("honours header, rights, copying and AI restrictions independently", () => {
    for (const body of [advice + article, promo + article]) {
      expect(entry(body, "preview", "", false).permissions.retain).toBe(false);
      expect(
        entry(body, "preview", "<copyright>Do not store.</copyright>")
          .permissions.retain,
      ).toBe(false);
      expect(
        entry(body, "preview", "<copyright>No AI.</copyright>").permissions
          .summarise,
      ).toBe(false);
      expect(entry(body + "<p>Do not copy.</p>").permissions.summarise).toBe(
        false,
      );
    }
  });
  it("retains the end of a long structured feed while keeping the page budget unchanged", () => {
    const long =
      "<p>" + "Garden. ".repeat(12800) + "</p><p>Unique last observation.</p>";
    const a = entry(long, "Short description.");
    expect(a.paragraphs.at(-1)).toBe("Unique last observation.");
    expect(a.permissions.summarise).toBe(true);
    expect(a.coverage).toBe("unverified");
    expect(() => structure(parseFragment(long).childNodes, url)).toThrow(
      "text limit",
    );
  });
  it("bounds oversized feeds and keeps only a separately permitted description", () => {
    const tooBig = "<p>" + "B".repeat(128 * 1024 + 1) + "</p>";
    expect(feedStructure(tooBig, url)).toBeFalsy();
    const a = entry(tooBig, "A separate public preview.");
    expect(a.paragraphs).toEqual(["A separate public preview."]);
    expect(a.coverage).toBe("excerpt");
    expect(entry(tooBig, "Preview.", "", false).paragraphs).toEqual([]);
    expect(
      entry(tooBig + "<p>Do not store.</p>", "Preview.").paragraphs,
    ).toEqual([]);
    expect(entry(tooBig, "Do not store this.").paragraphs).toEqual([]);
    expect(
      entry(tooBig + "<p>No AI.</p>", "Preview.").permissions.summarise,
    ).toBe(false);
    expect(
      entry(tooBig + "<p>Do not copy.</p>", "Preview.").permissions.copy,
    ).toBe(false);
    expect(
      entry(
        tooBig,
        "A separate public preview.",
        "<copyright>No AI.</copyright>",
      ).permissions.summarise,
    ).toBe(false);
  });
});
