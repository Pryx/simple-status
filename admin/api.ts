import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { store } from "./store";

export const API = "/admin/api/v1";

/** Whether the last request got no answer: offline, or the Access session has expired. */
export const unreachable = store(false);

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

interface Problem {
  title?: string;
  detail?: string;
  errors?: { path: string; message: string }[];
}

/** Sends a request to the admin API; throws an ApiError with a message to show. */
export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(API + path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? null : JSON.stringify(body),
      // Access answers with a redirect to its sign-in page once the session is over.
      redirect: "error",
    });
  } catch {
    unreachable.set(true);
    throw new ApiError(
      "The request failed. You may be offline, or your session has expired: reload the page and try again.",
    );
  }
  unreachable.set(false);
  if (res.ok) return (res.status === 204 ? null : await res.json()) as T;
  let message = `${String(res.status)} ${res.statusText}`;
  try {
    const problem = (await res.json()) as Problem;
    const lines = (problem.errors ?? []).map((e) =>
      e.path ? `${e.path}: ${e.message}` : e.message,
    );
    message = [problem.detail ?? problem.title ?? message, ...lines].join("\n");
  } catch {
    // Not a problem document.
  }
  throw new ApiError(message, res.status);
}

export const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

const POLL_MS = 15_000;

/**
 * A view's data, kept up to date: every 15 s, and when the tab is shown again, it checks
 * whether anything changed, and loads the view again if so.
 */
// T is what the view's endpoint returns (src/views.ts).
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
export function useView<T extends { version: string }>(path: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<ApiError>();
  const latest = useRef(0);
  const version = useRef<string>(undefined);

  const load = useCallback(async () => {
    const id = ++latest.current;
    try {
      const view = await request<T>("GET", `/views/${path}`);
      if (id !== latest.current) return; // A later load is on its way, or has landed.
      version.current = view.version;
      setData(view);
      setError(undefined);
    } catch (err) {
      if (id === latest.current && err instanceof ApiError) setError(err);
    }
  }, [path]);

  useEffect(() => {
    let checking = false;
    const check = async () => {
      if (document.hidden || checking) return;
      checking = true;
      try {
        const now = await request<{ version: string }>("GET", "/version");
        if (now.version !== version.current) await load();
      } catch {
        // `unreachable` is shown; try again next time.
      } finally {
        checking = false;
      }
    };
    const onVisible = () => void check();
    void load();
    const timer = setInterval(onVisible, POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      latest.current++; // Ignore what's still on its way.
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  return { data, error, load };
}

/** Runs one request at a time, with its state: for a form or a button. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  const run = async (action: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, error, run };
}
