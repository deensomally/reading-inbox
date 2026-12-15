import { useEffect, useState } from "react";
import {
  betaModel,
  betaPolicy,
  qwenEngine,
  type AISettings,
} from "../../shared/summary";
import type { BrowserSession } from "../data/connection";
import type { LiveLibrary } from "../data/live-library";
export function SummarySettings({
  session,
  laptop,
  expanded,
  library,
}: {
  session: BrowserSession;
  expanded?: boolean;
  laptop?: boolean;
  library: LiveLibrary;
}) {
  const [settings, setSettings] = useState<AISettings>();
  const [enabled, setEnabled] = useState(true),
    [limit, setLimit] = useState("");
  const [agreed, setAgreed] = useState(false);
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
        ...(settings?.localQwen && { approval: qwenEngine }),
        ...(settings?.beta &&
          enabled &&
          (agreed || settings.enabled) && { approval: betaPolicy }),
      });
      setSettings(s);
      if (s.localQwen) window.dispatchEvent(new Event("preparationchange"));
      setAgreed(false);
      setMessage(
        s.localQwen
          ? s.enabled
            ? "Local generation is on."
            : "Local generation is paused."
          : s.beta
            ? s.enabled
              ? "Paid personal beta enabled."
              : "Paid generation is off."
            : "Summary settings saved.",
      );
    } catch (e) {
      setMessage(
        e instanceof Error ? e.message : "Settings could not be saved.",
      );
    } finally {
      setBusy(false);
    }
  }
  if (settings?.localQwen)
    return (
      <details className="discussion" open={expanded}>
        <summary>AI summary settings</summary>
        <div>
          <h3>Local Qwen · Experimental</h3>
          <p>
            Reading Box uses Ollama on{" "}
            {location.protocol === "https:" ? "your home PC" : "this PC"} for
            both writing and checking. The same model can miss its own errors.
            Compare the supporting passages with Original.
          </p>
          <p>
            {laptop
              ? "This laptop generates only when you request a reading."
              : "Use Essence preparation to manage new deliveries and reading ahead."}{" "}
            Open a headline for Brief or choose Understanding for more detail.
            Deeper readings are always on demand.
          </p>
          <p>
            No paid requests. Pausing local generation keeps saved readings
            available.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <label>
              <input
                type="checkbox"
                disabled={busy}
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />{" "}
              Enable local summaries
            </label>
            <button
              className="secondary"
              type="submit"
              disabled={busy || enabled === settings.enabled}
            >
              Save local settings
            </button>
            <p role="status">
              {message ||
                (settings.enabled
                  ? "Local generation is on."
                  : "Local generation is paused.")}
            </p>
          </form>
        </div>
      </details>
    );
  return (
    <details className="discussion" open={expanded}>
      <summary>AI summary settings</summary>
      <div>
        {settings?.beta ? (
          <>
            <h3>Experimental personal AI beta</h3>
            <p>
              OpenAI · {betaModel} · medium reasoning. Generated answers can be
              wrong. Compare the supporting passages with Original.
            </p>
            <p>
              The service sends permitted article passages for generation. A
              second request sends the passages, headline, author, publication
              and draft for source review. Local-only articles keep their
              publisher passage or Original.
            </p>
            <p>
              With paid AI on, new deliveries and revisions get an Essence while
              the service runs. A new subscription’s first delivery counts too.
              Older editions stay on demand. Brief and Understanding run when
              selected on editions with enough distinct detail.
            </p>
            <p>
              Standard API pricing used here is $1 per million input tokens and
              $5 per million output tokens including reasoning. A depth with
              3,000 input and 1,200 output tokens across both calls costs about
              $0.009. A formatting repair costs extra. All calls share your
              monthly cap.
            </p>
          </>
        ) : (
          <p>
            The running feed service prepares inbox Essences, newest articles
            first. Opening a headline requests Brief.
          </p>
        )}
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
                disabled={
                  !!settings.beta && !settings.beta.keyPresent && !enabled
                }
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />{" "}
              {settings.beta
                ? "Enable paid AI generation"
                : "Enable new summaries"}
            </label>
            {settings.beta && !settings.beta.keyPresent && (
              <p>
                Set OPENAI_API_KEY on the feed service and restart it to enable
                paid generation.
              </p>
            )}
            <p>Cached depths remain available when generation is off.</p>
            <label>
              Monthly limit (USD){" "}
              <input
                type="number"
                min="0"
                max={
                  settings.beta ? settings.beta.maxCapCents / 100 : undefined
                }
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
            {settings.beta && (
              <>
                <p>
                  {settings.beta.historical} older{" "}
                  {settings.beta.historical === 1 ? "edition" : "editions"} on
                  demand · {settings.beta.pending} queued or in progress ·{" "}
                  {settings.beta.budgetDeferred} waiting for budget ·{" "}
                  {settings.beta.unavailable} other deferred or unavailable.
                </p>
                <button
                  type="button"
                  className="text-action"
                  onClick={async () => {
                    try {
                      const current = await session.request<AISettings>("ai");
                      setSettings(current);
                      setEnabled(current.enabled);
                      setLimit((current.capCents / 100).toFixed(2));
                      setAgreed(false);
                      setMessage("Usage refreshed.");
                    } catch {
                      setMessage("Reconnect to refresh usage.");
                    }
                  }}
                >
                  Refresh usage
                </button>
                {enabled && !settings.enabled && (
                  <label>
                    <input
                      type="checkbox"
                      required
                      checked={agreed}
                      onChange={(e) => setAgreed(e.target.checked)}
                    />{" "}
                    I approve paid OpenAI requests up to this monthly cap and
                    confirm that API data sharing for training is off. OpenAI
                    response storage is off. Standard abuse-monitoring retention
                    can be up to 30 days.
                  </label>
                )}
              </>
            )}
            {settings.capCents > 0 &&
              settings.estimatedMicros + settings.reservedMicros >=
                settings.capCents * 8000 && (
                <p role="status">
                  At least 80% of this month’s budget is used or reserved.
                </p>
              )}
            <button
              type="submit"
              className="secondary"
              disabled={
                busy ||
                (!!settings.beta && enabled && !settings.enabled && !agreed)
              }
            >
              {settings.beta && enabled && !settings.enabled
                ? "Activate paid personal beta"
                : "Save summary settings"}
            </button>
          </form>
        )}
        {message && <p role="status">{message}</p>}
      </div>
    </details>
  );
}
