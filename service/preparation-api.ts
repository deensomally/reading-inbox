import type { BatchCommand } from "../shared/manual.ts";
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
const requiredSettings = shape({
  fresh: flag,
  history: flag,
  paused: flag,
  initial: integer(1, 100),
  batch: integer(1, 50),
  minutes: integer(1, 240),
  hours: { anyOf: [{ type: "null" }, shape({ start: hour, end: hour })] },
});
const settings = {
  ...requiredSettings,
  properties: { ...requiredSettings.properties, continuous: flag },
};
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
    const scan: Promise<PreparationStatus> = essenceInventory(
      catalog.db,
      owner,
      now(),
    )
      .then((v) => v.status)
      .finally(() => {
        if (scans.get(owner) === scan) scans.delete(owner);
      });
    scans.set(owner, scan);
    return scan;
  });
  app.post<{
    Body: { options: PreparationOptions; expected: PreparationOptions };
  }>(
    "/api/preparation",
    { schema: { body: shape({ options: settings, expected: settings }) } },
    async (req) => {
      check(req.installation);
      if (replica?.laptop)
        throw new FeedError(
          "forbidden",
          "Manage background work on home.",
          403,
        );
      const { options, expected } = req.body;
      if (options.hours && options.hours.start === options.hours.end)
        throw new FeedError(
          "invalid_hours",
          "Use different start and end hours.",
          400,
        );
      prep.configure(req.installation, options, expected);
      scans.delete(req.installation);
      return prep.hint(req.installation);
    },
  );
  const batch = (owner: string, command: BatchCommand) => {
    check(owner);
    return replica?.laptop
      ? replica.forwardBatch(command)
      : prep.manual.command(owner, command);
  };
  app.get("/api/preparation/batch", async (req) =>
    batch(req.installation, { action: "status" }),
  );
  const id = windowRequest.properties.view;
  const editions = windowRequest.properties.editions;
  app.post<{ Body: BatchCommand }>(
    "/api/preparation/batch",
    {
      bodyLimit: 40 * 1024,
      schema: {
        body: {
          oneOf: [
            shape({ action: { const: "scan" }, editions }),
            shape({
              action: { const: "start" },
              id,
              previous: { anyOf: [id, { type: "null" }] },
              size: { enum: [5, 10, 20] },
              editions,
            }),
            shape({ action: { const: "cancel" }, id }),
          ],
        },
      },
    },
    async (req) => batch(req.installation, req.body),
  );
  app.get("/api/preparation/window", async (req) => {
    check(req.installation);
    return replica?.laptop ? replica.windowHint() : prep.hint(req.installation);
  });
  app.post<{ Body: Demand }>(
    "/api/preparation/window",
    {
      schema: {
        body: {
          ...windowRequest,
          properties: { ...windowRequest.properties, replace: flag },
        },
      },
      bodyLimit: 40 * 1024,
    },
    async (req) => {
      check(req.installation);
      return replica?.laptop
        ? replica.forwardWindow(req.body)
        : prep.demand(req.installation, req.body);
    },
  );
}
