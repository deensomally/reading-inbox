import type { DepthIntent } from "../shared/summary";
import type { SearchOptions } from "./data/search";
import { useSyncExternalStore } from "react";
import { collections, stages, type Stage, type Collection } from "./data/model";
const subscribe = (update: () => void) => {
  window.addEventListener("hashchange", update);
  return () => window.removeEventListener("hashchange", update);
};
export const useHash = () =>
  useSyncExternalStore(subscribe, () => location.hash);
export function route(hash: string) {
  const parts = hash.replace(/^#\/?/, "").split("/");
  const live = parts[0] === "subscriptions";
  const [section, id, depth] = live ? parts.slice(1) : parts;
  const collection =
    collections.find((c) => c.toLowerCase() === section) ?? "Inbox";
  const intent: DepthIntent | undefined =
    live && (parts[4] === "cached" || parts[4] === "detail")
      ? parts[4]
      : undefined;
  return {
    collection,
    live,
    id,
    stage: stages.find((s) => s === depth) ?? "essence",
    intent,
    publisher: section === "publisher",
    discussion: depth === "discussion",
  };
}
export const listUrl = (collection: Collection, live = false) =>
  (live ? "#/subscriptions/" : "#/") + collection.toLowerCase();
export const readerUrl = (
  c: Collection,
  id: string,
  s: Stage,
  live = false,
  intent?: DepthIntent,
) => listUrl(c, live) + "/" + id + "/" + s + (intent ? "/" + intent : "");
export type ListPosition = {
  focus: string;
  neighbours?: string[];
  top: number;
  measured?: Map<string, number>;
  anchor?: { id: string; offset: number };
  alternatives?: { id: string; offset: number }[];
  hidden: boolean;
  search: boolean;
};
export interface ListContext {
  position?: ListPosition;
  library: string;
  collection: Collection;
  options: SearchOptions;
  limit: number;
  groupLimits?: Map<string, number>;
}
export function navigate(
  hash: string,
  replace = false,
  fromList = false,
  listContext?: ListContext,
) {
  history[replace ? "replaceState" : "pushState"](
    { fromList, listContext },
    "",
    hash,
  );
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}
