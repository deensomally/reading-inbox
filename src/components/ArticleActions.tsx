import { useCallback, useEffect, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  Bookmark,
  BookmarkMinus,
  BookOpen,
} from "lucide-react";
import { readerUrl } from "../navigation";
import type { Library } from "../data/store";
import type { Collection } from "../data/model";
import type { SearchCatalog } from "../data/search";
import type { EntryAction, Flag } from "./FeedEntry";
import { Dialog } from "./Dialogs";

type Change = { id: string; field: Flag; value: boolean; at: number };
export function useArticleActions(
  library: Library,
  catalog: SearchCatalog,
  collection: Collection,
  open: (id: string) => void,
) {
  const [target, setTarget] = useState<string>();
  const [undo, setUndo] = useState<Change>();
  const [error, setError] = useState("");
  const [holding, setHolding] = useState(false);
  const current = target ? catalog.rows.get(target) : undefined;
  const change = useCallback(
    async (id: string, field: Flag, value: boolean, previous?: number) => {
      setTarget(undefined);
      try {
        const at = await library.setFlag(id, field, value, previous);
        setError("");
        setHolding(false);
        if (at && !previous) setUndo({ id, field, value, at });
        else if (previous) {
          setUndo(undefined);
          if (!at) setError("A newer change has been kept.");
        }
      } catch {
        setError("This change could not be saved. Try again.");
      }
    },
    [library],
  );
  const action = useCallback<EntryAction>(
    ({ a, s }, field, value) => {
      if (!field) return setTarget(a.id);
      if (s[field] !== value) void change(a.id, field, !!value);
    },
    [change],
  );
  useEffect(() => {
    if (holding || (!undo && !error)) return;
    const timer = window.setTimeout(() => {
      setUndo(undefined);
      setError("");
    }, 10000);
    return () => clearTimeout(timer);
  }, [undo, holding, error]);
  useEffect(() => {
    if (!undo || error) return;
    // Undo stays reachable without tabbing through a long or growing list.
    // Leave browser editing shortcuts and other dialogs alone.
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.shiftKey ||
        event.altKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== "z" ||
        document.querySelector("dialog[open]") ||
        (event.target instanceof HTMLElement &&
          (event.target.isContentEditable ||
            event.target.closest("input,textarea,select")))
      )
        return;
      event.preventDefault();
      void change(undo.id, undo.field, !undo.value, undo.at);
    };
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [change, error, undo]);
  const actions = (
    <>
      {current && (
        <Dialog title="Article actions" onClose={() => setTarget(undefined)}>
          <p>{current.a.title}</p>
          <div className="drawer-items">
            <a
              href={readerUrl(collection, current.a.id, "original", true)}
              aria-label={"Read original of " + current.a.title}
              onClick={(e) => {
                if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                setTarget(undefined);
                open(current.a.id);
              }}
            >
              <BookOpen />
              Read Original
            </a>
            <button
              onClick={() =>
                void change(current.a.id, "saved", !current.s.saved)
              }
            >
              {current.s.saved ? (
                <>
                  <BookmarkMinus />
                  Remove from Saved
                </>
              ) : (
                <>
                  <Bookmark />
                  Save
                </>
              )}
            </button>
            <button
              onClick={() =>
                void change(current.a.id, "archived", !current.s.archived)
              }
            >
              {current.s.archived ? (
                <>
                  <ArchiveRestore />
                  Return to Inbox
                </>
              ) : (
                <>
                  <Archive />
                  Archive
                </>
              )}
            </button>
          </div>
        </Dialog>
      )}
      <div
        className={"toast change-notice" + (error || undo ? " visible" : "")}
        role="status"
        onFocus={() => setHolding(true)}
        onBlur={() => setHolding(false)}
      >
        {error ||
          (undo && (
            <>
              {undo.field === "saved"
                ? undo.value
                  ? "Saved"
                  : "Removed from Saved"
                : undo.value
                  ? "Archived"
                  : "Returned to Inbox"}
              <button
                aria-keyshortcuts="Control+z Meta+z"
                onClick={() =>
                  void change(undo.id, undo.field, !undo.value, undo.at)
                }
              >
                Undo
              </button>
            </>
          ))}
      </div>
    </>
  );
  return { actions, action };
}
