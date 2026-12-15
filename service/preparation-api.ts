import type { FastifyInstance } from "fastify";
import type { Catalog } from "./catalog.ts";
import type { Replica } from "./replica.ts";
import type { Preparation } from "./preparation.ts";
import { essenceInventory } from "./essence-inventory.ts";
import {
  candidateLimit,
  type Demand,
  type PreparationOptions,
  type PreparationStatus,
} from "../shared/preparation.ts";
import { FeedError } from "./types.ts";

const integer = (minimum: number, maximum: number) => ({
  type: "integer",
  minimum,
  maximum,
});
const shape = (properties: Record<string, unknown>) => ({
  type: "object",
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const flag = { type: "boolean" };
const hour = integer(0, 23);
const settings = shape({
  fresh: flag,
  history: flag,
  paused: flag,
  initial: integer(1, 100),
  batch: integer(1, 50),
  minutes: integer(1, 240),
  hours: { anyOf: [{ type: "null" }, shape({ start: hour, end: hour })] },
});
const windowRequest = shape({
  view: { type: "string", format: "uuid" },
  extend: flag,
  editions: {
    type: "array",
    maxItems: candidateLimit,
    items: shape({
      id: { type: "string", format: "uuid" },
      revision: { type: "string", pattern: "^[0-9a-f]{64}$" },
    }),
  },
});

export function preparationRoutes(
  app: FastifyInstance,
  catalog: Catalog,
  prep: Preparation,
  replica?: Replica,
  now = Date.now,
) {
  const scans = new Map<string, Promise<PreparationStatus>>();
  const check = (owner: string) => {
    if (replica && replica.owner !== owner)
      throw new FeedError("forbidden", "Use the configured profile.", 403);
  };
  if (replica) replica.preparation = prep;
  app.get("/api/preparation", async (req) => {
    const owner = req.installation;
    check(owner);
    const active = scans.get(owner);
    if (active) return active;
    const scan = essenceInventory(catalog.db, owner, now())
      .then((v) => v.status)
      .finally(() => scans.delete(owner));
    scans.set(owner, scan);
    return scan;
  });
  app.post<{ Body: PreparationOptions }>(
    "/api/preparation",
    { schema: { body: settings } },
    async (req) => {
      check(req.installation);
      if (replica?.laptop)
        throw new FeedError(
          "forbidden",
          "Manage background work on home.",
          403,
        );
      if (req.body.hours && req.body.hours.start === req.body.hours.end)
        throw new FeedError(
          "invalid_hours",
          "Use different start and end hours.",
          400,
        );
      prep.configure(req.installation, req.body);
      return prep.hint(req.installation);
    },
  );
  app.get("/api/preparation/window", async (req) => {
    check(req.installation);
    return replica?.laptop ? replica.windowHint() : prep.hint(req.installation);
  });
  app.post<{ Body: Demand }>(
    "/api/preparation/window",
    { schema: { body: windowRequest }, bodyLimit: 40 * 1024 },
    async (req) => {
      check(req.installation);
      return replica?.laptop
        ? replica.forwardWindow(req.body)
        : prep.demand(req.installation, req.body);
    },
  );
}
