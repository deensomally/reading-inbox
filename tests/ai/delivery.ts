import type { Catalog, Edition } from "../../service/catalog.ts";

// Model a genuine later delivery. A newly added feed's first snapshot now
// exercises a separate, history-only path even when it contains one story.
export function deliverUpdate(
  db: Catalog,
  owner: string,
  edition: Edition,
  now: number,
) {
  const feed =
    db.find(owner, edition.url) ??
    db.subscribe(
      owner,
      {
        ...edition,
        parsed: { ...edition.parsed!, entries: [] },
      },
      now - 3600000,
      0,
    );
  const claim = db.claim(owner, feed.id, now, true);
  if (!claim || !db.commit(claim, edition, now, 0))
    throw Error("No delivery lease");
}
