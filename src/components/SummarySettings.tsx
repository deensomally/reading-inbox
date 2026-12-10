import { useEffect, useState } from "react";
import type { AISettings } from "../../shared/summary";
import type { BrowserSession } from "../data/connection";
import type { LiveLibrary } from "../data/live-library";
export function SummarySettings({
  session,
  library,
}: {
  session: BrowserSession;
  library: LiveLibrary;
}) {
  const [settings, setSettings] = useState<AISettings>();
  const [enabled, setEnabled] = useState(true),
    [limit, setLimit] = useState("");
  const [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    session
      .request<AISettings>("ai")
      .then(async (s) => {
        if (!active) return;
        setSettings(s);
        setEnabled(s.enabled);
        setLimit((s.capCents / 100).toFixed(2));
        await library.summaryConfig.put({ id: "active", engine: s.engine });
      })
      .catch(() => {
        if (active)
          setMessage(
            "Reconnect to the feed service to manage summary settings.",
          );
      });
    return () => {
      active = false;
    };
  }, [session, library]);
  async function save() {
    setBusy(true);
    setMessage("");
    try {
      const s = await session.request<AISettings>("ai", "POST", {
        enabled,
        capCents: Math.round(Number(limit) * 100),
      });
      setSettings(s);
      setMessage("Summary settings saved.");
    } catch (e) {
      setMessage(
        e instanceof Error ? e.message : "Settings could not be saved.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="discussion">
      <summary>AI summary settings</summary>
      <div>
        <p>
          The running feed service prepares inbox Essences, newest articles
          first. Opening a headline requests Brief.
        </p>
        {settings && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <label>
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />{" "}
              Enable new summaries
            </label>
            <p>Cached depths remain available when generation is off.</p>
            <label>
              Monthly limit (USD){" "}
              <input
                type="number"
                min="0"
                step="0.01"
                required
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
              />
            </label>
            <p>
              {settings.month} UTC · {settings.inputTokens.toLocaleString()}{" "}
              input and {settings.outputTokens.toLocaleString()} output tokens ·
              ${(settings.estimatedMicros / 1e6).toFixed(4)} estimated · $
              {(settings.reservedMicros / 1e6).toFixed(4)} reserved.{" "}
              {settings.engine.startsWith("simulation/")
                ? "Simulation charges are $0."
                : "Usage reflects the configured providers."}
            </p>
            {settings.capCents > 0 &&
              settings.estimatedMicros + settings.reservedMicros >=
                settings.capCents * 8000 && (
                <p role="status">
                  At least 80% of this month’s budget is used or reserved.
                </p>
              )}
            <button type="submit" className="secondary" disabled={busy}>
              Save summary settings
            </button>
          </form>
        )}
        {message && <p role="status">{message}</p>}
      </div>
    </details>
  );
}
