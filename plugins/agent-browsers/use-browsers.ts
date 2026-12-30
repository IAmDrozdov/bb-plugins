// The state of the browsers and the open requests for help, read again when the server says so.
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useState } from "react";
import type { rpcContract, State } from "./server";

export function useBrowsers() {
  const rpc = useRpc<typeof rpcContract>();
  const [state, setState] = useState<State | null>(null);
  const read = useCallback(() => void rpc.call("state").then(setState, () => undefined), [rpc]);
  useEffect(read, [read]);
  useRealtime("changed", read);
  return { state, read, rpc };
}
