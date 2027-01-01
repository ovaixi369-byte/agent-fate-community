// Standalone RPC: same typed surface as the space client, but calls go
// to the local runtime (copied server actions over the local data layer)
// instead of POSTing to the platform.
import type { Actions } from "../server/actions";
import { api as localApi } from "./runtime";

export const api = localApi as {
  [K in keyof Actions]: (
    args?: Parameters<Actions[K]["handler"]>[1],
  ) => ReturnType<Actions[K]["handler"]>;
};

export type { ApiRequest, ApiResponse } from "./shims/space-sdk-client";
