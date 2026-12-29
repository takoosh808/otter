import { useRef, useState } from "react";
import type { z } from "zod";
import {
  accepted,
  dashboard,
  request,
  RequestError,
  saveToken,
  type Change,
  type Dashboard,
  type Session,
} from "./api.js";

type Notice = { kind: "success" | "error"; text: string };
export function useWorkspace() {
  const token = useRef("");
  const requestId = useRef(0);
  const active = useRef(false);
  const [data, setData] = useState<Dashboard>();
  const [notice, setNotice] = useState<Notice>();
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  function signOut() {
    requestId.current++;
    active.current = false;
    token.current = "";
    saveToken("");
    setBusy(false);
    setNotice(undefined);
    setOffline(false);
    setData(undefined);
  }

  async function run<T>(action: () => Promise<T>) {
    if (active.current) return;
    const stamp = ++requestId.current;
    active.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      const value = await action();
      if (requestId.current === stamp) return value;
    } catch (error) {
      if (requestId.current !== stamp) return;
      const status = error instanceof RequestError ? error.status : 0;
      if (status === 401 || status === 403) {
        signOut();
        setNotice({
          kind: "error",
          text: "Access denied. Sign in with a valid dashboard token.",
        });
      } else if (status === 409) {
        setNotice({
          kind: "error",
          text: "This version has changed. Refresh and review the latest version before continuing.",
        });
      } else if (status === 400 || status === 422) {
        setNotice({
          kind: "error",
          text: "Check the fields and remove any credentials before trying again.",
        });
      } else {
        setOffline(true);
        setNotice({
          kind: "error",
          text: "Cannot reach the workspace. Refresh to check the latest changes before retrying.",
        });
      }
    } finally {
      if (requestId.current === stamp) {
        active.current = false;
        setBusy(false);
      }
    }
    return undefined;
  }

  async function load() {
    const stamp = requestId.current;
    const value = await request(token.current, { op: "dashboard" }, dashboard);
    if (stamp !== requestId.current) return;
    saveToken(token.current);
    setData(value);
    setRefreshKey((n) => n + 1);
    setOffline(false);
  }

  function signIn(value: string) {
    if (!active.current && value.trim()) {
      token.current = value.trim();
      void run(load);
    }
  }
  function refresh() {
    void run(load);
  }
  async function change(input: Change, success: string) {
    if (offline) return false;
    const result = await run(async () => {
      const stamp = requestId.current;
      const response = await request(token.current, input, accepted);
      if (requestId.current !== stamp) return false;
      await load();
      if (requestId.current !== stamp) return false;
      if (response.status === "human review required") {
        setNotice({
          kind: "error",
          text: "Message held. A human needs to review this discussion before it continues.",
        });
        return false;
      }
      setNotice({
        kind: "success",
        text: response.humanReview
          ? success + ". Further messages need human review"
          : success,
      });
      return true;
    });
    return result === true;
  }
  async function query<T>(
    input: Parameters<Session["query"]>[0],
    schema: z.ZodType<T>,
  ) {
    if (offline) return undefined;
    return run(() => request(token.current, input, schema));
  }

  return {
    data,
    refreshKey,
    busy,
    offline,
    notice,
    signIn,
    signOut,
    refresh,
    change,
    query,
    dismissNotice: () => setNotice(undefined),
  };
}
