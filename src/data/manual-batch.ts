import { useCallback, useEffect, useRef, useState } from "react";
import {
  pending,
  type BatchCommand,
  type BatchSize,
  type BatchStatus,
  type Candidates,
} from "../../shared/manual";
import { candidateLimit } from "../../shared/preparation";
import type { BrowserSession } from "./connection";
import type { ReadingView } from "./reading-window";
import { candidates, orderedRows } from "./search";

export type DefaultFeed = "essences" | "all" | "single";

export function openingFeed(): DefaultFeed {
  try {
    const stored = localStorage.getItem("reading-box.default-feed");
    return stored === "all" || stored === "single" ? stored : "essences";
  } catch {
    return "essences";
  }
}

// The selected page may be empty. Freeze the whole filter match on the tap.
// Presentation groups, pagination and length order do not hide candidates.
export function batchCandidates(view: ReadingView): Candidates {
  const { catalog, collection, options, terms } = view;
  const matches = candidates(
    catalog,
    collection,
    { ...options, essence: false },
    terms,
  );
  const rows =
    !options.grouped && ["newest", "oldest"].includes(options.sort)
      ? view.ordered
      : orderedRows(
          catalog,
          options.sort === "oldest" ? "oldest" : "newest",
          false,
        );
  return rows.flatMap(({ a }) =>
    matches.has(a.id) &&
    !catalog.status.essence.has(a.id) &&
    !a.descriptionOnly &&
    a.summarySource &&
    a.summaryRevision &&
    a.editionCoverage
      ? [{ id: a.summarySource, revision: a.summaryRevision }]
      : [],
  );
}
type Service = Pick<BrowserSession, "request">;
const endpoint = "preparation/batch";
function send(service: Service, command: BatchCommand) {
  return service.request<BatchStatus>(endpoint, "POST", command);
}

export async function prepareMatches(
  service: Service,
  all: Candidates,
  size: BatchSize,
  previous: string | null,
  id = crypto.randomUUID(),
) {
  const editions: Candidates = [];
  let unmatched = false;
  for (
    let start = 0;
    start < all.length && editions.length < size;
    start += candidateLimit
  ) {
    const page = all.slice(start, start + candidateLimit);
    const scan = await send(service, { action: "scan", editions: page });
    if (
      pending(scan.batch) ||
      (scan.batch?.id ?? null) !== previous ||
      !scan.enabled ||
      !scan.remainingMs
    )
      return scan;
    unmatched ||= !!scan.unmatched;
    for (const position of scan.positions ?? []) {
      editions.push(page[position]);
      if (editions.length === size) break;
    }
  }
  const result = await send(service, {
    action: "start",
    id,
    previous,
    size,
    editions,
  });
  return unmatched ? { ...result, unmatched } : result;
}

export function useBatch(service?: Service) {
  const [status, setStatus] = useState<BatchStatus>();
  const [busy, setBusy] = useState<"finding" | "cancelling">();
  const [unavailable, setUnavailable] = useState(false);
  const [open, show] = useState(false);
  // While the dialog is open, distinguish the requested transition from the
  // previous batch. Losing a reply must only trigger reads, never a replay.
  const [expected, setExpected] = useState<{
    action: "finding" | "cancelling";
    id: string;
  }>();
  function setOpen(value: boolean) {
    if (!value) setExpected(undefined);
    show(value);
  }
  const sequence = useRef(0);
  const writing = useRef(false);
  const running = pending(status?.batch);
  const commit = useCallback((data: BatchStatus) => {
    // Two readers may have joined the same active batch under different
    // request IDs. Finishing it must still show the shared result.
    if (pending(data.batch))
      setExpected((e) => (e?.action === "finding" ? undefined : e));
    setStatus((last) =>
      last?.unmatched && data.batch && data.batch.id === last.batch?.id
        ? { ...data, unmatched: true }
        : data,
    );
    setUnavailable(false);
  }, []);
  const check = useCallback(async () => {
    if (!service || writing.current || document.hidden) return;
    const ticket = ++sequence.current;
    try {
      const data = await service.request<BatchStatus>(endpoint);
      if (ticket === sequence.current) commit(data);
    } catch {
      if (ticket === sequence.current) setUnavailable(true);
    }
  }, [service, commit]);
  useEffect(() => {
    if (!service) return;
    let ended = false,
      timer: number;
    async function poll() {
      await check();
      if (!ended)
        timer = window.setTimeout(poll, running || open ? 1200 : 20000);
    }
    void poll();
    window.addEventListener("online", check);
    window.addEventListener("offline", check);
    window.addEventListener("focus", check);
    window.addEventListener("preparationchange", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      ended = true;
      clearTimeout(timer);
      window.removeEventListener("online", check);
      window.removeEventListener("offline", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("preparationchange", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [service, check, running, open]);
  const ready = status?.batch?.ready,
    batchId = status?.batch?.id;
  useEffect(() => {
    if (ready) window.dispatchEvent(new Event("essenceavailable"));
  }, [ready, batchId]);

  async function act(
    action: "finding" | "cancelling",
    id: string,
    request: () => Promise<BatchStatus>,
  ) {
    if (!service || writing.current) return;
    ++sequence.current;
    writing.current = true;
    setBusy(action);
    setExpected({ action, id });
    setOpen(true);
    try {
      commit(await request());
    } catch {
      // The request may have committed. Only read the home state on recovery.
      setUnavailable(true);
    } finally {
      writing.current = false;
      setBusy(undefined);
    }
  }
  function start(view: ReadingView, size: BatchSize) {
    if (!service) return;
    if (running) {
      setOpen(true);
      return;
    }
    const id = crypto.randomUUID();
    void act("finding", id, async () => {
      const candidates = batchCandidates(view);
      // A tap can beat the very first status poll on a restored list.
      const before = status ?? (await service.request<BatchStatus>(endpoint));
      if (pending(before.batch)) return before;
      return prepareMatches(
        service,
        candidates,
        size,
        before.batch?.id ?? null,
        id,
      );
    });
  }
  function cancel() {
    if (service && batchId)
      void act("cancelling", batchId, () =>
        send(service, { action: "cancel", id: batchId }),
      );
  }
  const unconfirmed =
    busy || unavailable || !expected
      ? undefined
      : expected.action === "finding"
        ? !running && batchId !== expected.id
          ? "start"
          : undefined
        : running && batchId === expected.id
          ? "cancel"
          : undefined;
  return {
    status,
    unconfirmed,
    running,
    busy,
    open,
    setOpen,
    start,
    cancel,
    unavailable,
    check,
  };
}
export type BatchControl = ReturnType<typeof useBatch>;
