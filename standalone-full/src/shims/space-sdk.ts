// Standalone replacement for "@hatch/space-sdk" (server side).
// defineAction keeps the exact request/response zod schemas from the
// copied actions.ts; the local runtime parses requests with them, so
// defaults/validation behave as on the platform.
import { z } from "zod";

export { z };

export interface Viewer {
  isOwner: boolean;
  source?: string;
  delegate?: string;
}

export interface Ctx {
  db: <T = unknown>() => ReturnType<typeof import("./local-db").createDb>;
  viewer: Viewer | null;
  invalidateQueries: () => void;
  agent: {
    spawnTask: (
      prompt: string,
      opts: { expectsAction: string; dedupeKey: string },
    ) => Promise<{ ok: boolean; error?: string }>;
  };
}

export interface ActionDef {
  description?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  request: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  response: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handler: (ctx: Ctx, args: any) => Promise<any>;
}

export function defineAction(def: ActionDef): ActionDef {
  return def;
}

export type ActionsModule = Record<string, ActionDef>;
