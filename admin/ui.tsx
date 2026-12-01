/** What every page uses: navigation, toasts, confirmations, times, buttons. */
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { STATUS_LABELS, type Status } from "../src/status";
import { useAction } from "./api";
import { store, useStore } from "./store";

// Navigation

export const path = store(location.pathname);

/** Forms with unsaved changes: leaving the page asks first. */
const unsaved = new Set<symbol>();

export function useUnsaved(dirty: boolean) {
  const [key] = useState(() => Symbol("form"));
  useEffect(() => {
    if (dirty) unsaved.add(key);
    else unsaved.delete(key);
    return () => {
      unsaved.delete(key);
    };
  }, [dirty, key]);
}

/** The position in this tab's history, to go back to it if leaving is cancelled. */
let position = (history.state as { position?: number } | null)?.position ?? 0;
history.replaceState({ position }, "");

const mayLeave = async () =>
  unsaved.size === 0 ||
  (await confirm({
    title: "Discard your changes?",
    text: "You haven't saved what you've typed on this page.",
    action: "Discard",
    danger: true,
  }));

function show(to: string) {
  unsaved.clear();
  path.set(to);
}

export async function navigate(to: string, options: { saved?: boolean } = {}) {
  if (!options.saved && !(await mayLeave())) return;
  history.pushState({ position: ++position }, "", to);
  show(to);
  scrollTo(0, 0);
}

let undoing = false;
addEventListener("popstate", (event) => {
  if (undoing) {
    undoing = false;
    return;
  }
  const target = (event.state as { position?: number } | null)?.position ?? 0;
  const to = location.pathname;
  if (unsaved.size === 0) {
    position = target;
    show(to);
    return;
  }
  // The address has changed already: put it back, and ask.
  const delta = target - position;
  undoing = true;
  history.go(-delta);
  void mayLeave().then((leave) => {
    if (!leave) return;
    unsaved.clear();
    history.go(delta);
  });
});

addEventListener("beforeunload", (event) => {
  if (unsaved.size > 0) event.preventDefault();
});

// Links to admin pages don't load the page. (Modified clicks open new tabs as usual.)
document.addEventListener("click", (event) => {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const link = event.target instanceof Element ? event.target.closest("a") : null;
  if (!link || link.target || link.origin !== location.origin) return;
  if (!/^\/admin(\/|$)/.test(link.pathname)) return;
  event.preventDefault();
  if (link.pathname !== location.pathname) void navigate(link.pathname);
});

// Toasts

const toastText = store("");
let toastTimer: ReturnType<typeof setTimeout> | undefined;

export function toast(message: string) {
  clearTimeout(toastTimer);
  toastText.set(message);
  toastTimer = setTimeout(() => {
    toastText.set("");
  }, 5000);
}

export function Toast() {
  return (
    <p class="toast" role="status">
      {useStore(toastText)}
    </p>
  );
}

// Confirmations

interface Question {
  title: string;
  text?: string;
  /** What the button that goes ahead says. */
  action: string;
  danger?: boolean;
}

const question = store<(Question & { answer: (yes: boolean) => void }) | null>(null);

export function confirm(q: Question): Promise<boolean> {
  question.get()?.answer(false);
  return new Promise((resolve) => {
    question.set({
      ...q,
      answer(yes) {
        question.set(null);
        resolve(yes);
      },
    });
  });
}

export function ConfirmDialog() {
  const q = useStore(question);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (q) dialog.current?.showModal();
  }, [q]);
  if (!q) return null;
  return (
    <dialog
      ref={dialog}
      class="confirm"
      aria-labelledby="confirm-title"
      onCancel={(event) => {
        event.preventDefault();
        q.answer(false);
      }}
      onClick={(event) => {
        if (event.target === dialog.current) q.answer(false); // The backdrop.
      }}
    >
      <div class="confirm-body">
        <h2 id="confirm-title">{q.title}</h2>
        {q.text && <p>{q.text}</p>}
        <div class="actions">
          <button
            type="button"
            onClick={() => {
              q.answer(false);
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            class={q.danger ? "danger filled" : "primary"}
            data-confirm
            onClick={() => {
              q.answer(true);
            }}
          >
            {q.action}
          </button>
        </div>
      </div>
    </dialog>
  );
}

// Times, in the page's language (SITE_LANG): the text around them isn't translated.

const lang = document.documentElement.lang || "en";
const absolute = new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" });
const relative = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
const UNITS = [
  ["day", 86_400],
  ["hour", 3600],
  ["minute", 60],
] as const;

/** "5 minutes ago", for times within a week; older and later ones are clearer as dates. */
function relativeTime(date: Date): string {
  const seconds = (date.getTime() - Date.now()) / 1000;
  if (Math.abs(seconds) > 7 * 86_400) return absolute.format(date);
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  }
  return "just now";
}

const tick = store(0);
setInterval(() => {
  tick.set(tick.get() + 1);
}, 30_000);

/** A time: the date, and how long ago or until (the other one on hover, if `short`). */
export function Time(props: { iso: string; short?: boolean }) {
  useStore(tick);
  const date = new Date(props.iso);
  const ago = relativeTime(date);
  const full = absolute.format(date);
  if (props.short) {
    return (
      <time dateTime={props.iso} title={full}>
        {ago}
      </time>
    );
  }
  return (
    <time dateTime={props.iso} title={ago === full ? undefined : ago}>
      {full}
    </time>
  );
}

// Small parts

export function StatusBadge(props: { status: Status; live?: boolean }) {
  return (
    <span class={`chip impact status-${props.status}${props.live ? " live" : ""}`}>
      {STATUS_LABELS[props.status]}
    </span>
  );
}

/** A button with a loader while `busy`; it keeps its size. */
export function Button(props: {
  busy?: boolean;
  /** Says what it's doing, for screen readers. */
  busyLabel?: string;
  type?: "button" | "submit";
  class?: string;
  label?: string;
  disabled?: boolean;
  onClick?: () => void;
  children: ComponentChildren;
  "data-action"?: string;
  "data-api"?: string;
}) {
  const { busy = false, busyLabel, type = "button", label, class: name, disabled, ...rest } = props;
  return (
    <button
      {...rest}
      type={type}
      class={[name, busy && "busy"].filter(Boolean).join(" ")}
      disabled={busy || disabled}
      aria-busy={busy}
      aria-label={busy ? busyLabel : label}
    />
  );
}

/** A button that sends one request (after asking, if there's a question). */
export function ActionButton(props: {
  action: () => Promise<void>;
  question?: Question;
  busyLabel: string;
  class?: string;
  label?: string;
  children: ComponentChildren;
  "data-action"?: string;
  "data-api"?: string;
}) {
  const { action, question: ask, children, ...rest } = props;
  const { busy, error, run } = useAction();
  const click = async () => {
    if (!ask || (await confirm(ask))) await run(action);
  };
  return (
    <>
      <Button {...rest} busy={busy} onClick={() => void click()}>
        {children}
      </Button>
      <ErrorText text={error} />
    </>
  );
}

export function ErrorText(props: { text: string }) {
  return (
    <p class="error" role="alert" hidden={!props.text}>
      {props.text}
    </p>
  );
}

/** A field's message, under it. The field points to it with aria-describedby. */
export function FieldError(props: { id: string; text: string | false | undefined }) {
  return (
    <span class="field-error" id={props.id} role="alert" hidden={!props.text}>
      {props.text}
    </span>
  );
}

/** A page's title and main content. Moves the focus there after navigating. */
export function Page(props: {
  title: string;
  siteName: string;
  actions?: ComponentChildren;
  children: ComponentChildren;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${props.title} · ${props.siteName} admin`;
  }, [props.title, props.siteName]);
  useEffect(() => {
    // Only after navigating in the app: on the first page the browser has it right.
    if (position > 0) heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <main class="wrap admin">
      <div class="page-head">
        <h1 ref={heading} tabIndex={-1}>
          {props.title}
        </h1>
        {props.actions}
      </div>
      {props.children}
    </main>
  );
}

/** While a page's data loads (shown after a moment only), or if that failed. */
export function Loading(props: { error: { message: string; status: number } | undefined }) {
  return (
    <main class="wrap admin">
      {props.error ? (
        <div class="card empty-state">
          <p>{props.error.status === 404 ? "This no longer exists." : props.error.message}</p>
          <p>
            <a href="/admin">Go to the dashboard</a>
          </p>
        </div>
      ) : (
        <p class="loading" role="status">
          <span class="visually-hidden">Loading…</span>
        </p>
      )}
    </main>
  );
}
