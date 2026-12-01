/** An incident's card, the form to post updates, and the form with its details. */
import type { ComponentChildren } from "preact";
import { Fragment } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import type { Service } from "../src/models";
import {
  type Impact,
  STATUS_LABELS,
  UPDATE_STATUS_LABELS,
  UPDATE_STATUSES,
  type UpdateStatus,
} from "../src/status";
import type { ViewEntry, ViewIncident } from "../src/views";
import { request, useAction } from "./api";
import { MarkdownField } from "./markdown";
import { useDraft } from "./store";
import { Button, ErrorText, FieldError, StatusBadge, Time, toast, useUnsaved } from "./ui";

/** Timeline entries shown per incident (plus Started); its own page shows all updates. */
const ENTRIES_IN_LISTS = 3;
const SERVICES_SHOWN = 2;

function ServiceChips(props: { ids: string[]; services: Service[] }) {
  const { ids, services } = props;
  const known = services.filter((s) => ids.includes(s.id)).map((s) => s.name);
  const names = [...known, ...ids.slice(known.length).map(() => "Deleted service")];
  if (names.length <= SERVICES_SHOWN) {
    return (
      <>
        {names.map((n) => (
          <span class="chip" key={n}>
            {n}
          </span>
        ))}
      </>
    );
  }
  return (
    <details class="services-more">
      <summary class="chip">
        {known.length === services.length ? "All services" : `${String(names.length)} services`}
      </summary>
      <ul class="services-popover">
        {names.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
    </details>
  );
}

export function IncidentCard(props: {
  incident: ViewIncident;
  services: Service[];
  children: ComponentChildren;
}) {
  const { incident } = props;
  const href = `/admin/incidents/${incident.id}`;
  let entries: ViewEntry[] = incident.entries;
  const hidden = Math.max(0, entries.length - ENTRIES_IN_LISTS - 1);
  if (hidden > 0) entries = [...entries.slice(0, ENTRIES_IN_LISTS), ...entries.slice(-1)];
  const current = entries.findIndex((e) => !e.future);
  return (
    <article class={`card incident status-${incident.impact}`}>
      <header>
        <h3>
          <a href={href}>{incident.title}</a>
        </h3>
        <span class="chips">
          <StatusBadge status={incident.impact} live={incident.state === "active"} />
          <ServiceChips ids={incident.service_ids} services={props.services} />
        </span>
        <a class="button small edit-button" href={href}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4" />
          </svg>
          Edit
        </a>
      </header>
      <ol class="entries">
        {entries.map((e, index) => (
          <Fragment key={`${e.label} ${e.iso}`}>
            {hidden > 0 && index === entries.length - 1 && (
              <li class="more-entries">
                <a href={href}>
                  {hidden === 1 ? "1 more update" : `${String(hidden)} more updates`}
                </a>
              </li>
            )}
            <li
              class={["entry", e.future && "future", index === current && "current"]
                .filter(Boolean)
                .join(" ")}
            >
              <p class="entry-meta">
                <strong>{e.label}</strong> <Time iso={e.iso} />
                {e.by && <span class="entry-by"> · {e.by}</span>}
              </p>
              {e.html && <div class="body" dangerouslySetInnerHTML={{ __html: e.html }} />}
            </li>
          </Fragment>
        ))}
      </ol>
      <div class="card-actions">{props.children}</div>
    </article>
  );
}

/** The status most likely to come next. */
function suggestedStatus(incident: ViewIncident): UpdateStatus {
  const latest = incident.updates[0]?.status;
  if (latest) return latest === "ended" ? "update" : latest;
  return incident.impact === "maintenance" ? "update" : "identified";
}

/**
 * Post an update, like a comment: a one-line box that opens into an editor with the
 * status choices. Posting "Ended" ends the incident (the message is optional then).
 */
export function UpdateComposer(props: { incident: ViewIncident; onDone: () => Promise<void> }) {
  const { incident } = props;
  const [draft, change] = useDraft<{ body: string; status: UpdateStatus | null }>({
    ...{ body: "", status: null },
  });
  const [open, setOpen] = useState(false);
  const [tried, setTried] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const { busy, error, run } = useAction();
  const id = useId();
  const statuses = UPDATE_STATUSES.filter((s) => s !== "ended" || incident.state !== "upcoming");

  const { body } = draft.current;
  const chosen = draft.current.status;
  const status = chosen && statuses.includes(chosen) ? chosen : suggestedStatus(incident);
  const blank = () => draft.current.body.trim() === "";
  const invalid = tried && blank() && status !== "ended";
  useUnsaved(!blank());

  // It closes again when empty and you click or tab outside it, or press Escape. (Not on
  // every focus change: clicking a status moves focus out of the textarea for a moment.)
  const close = () => {
    if (!blank()) return;
    setOpen(false);
    setTried(false);
  };
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !form.current?.contains(event.target)) close();
    };
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
    };
  });

  const submit = () =>
    run(async () => {
      const path = `/incidents/${incident.id}/updates`;
      await request("POST", path, { status, body: draft.current.body });
      await props.onDone();
      change({ body: "", status: null });
      setTried(false);
      setOpen(false);
      toast(status === "ended" ? "Incident ended." : "Update posted.");
    });

  return (
    <form
      ref={form}
      class={open ? "composer" : "composer collapsed"}
      data-api={`/admin/api/v1/incidents/${incident.id}/updates`}
      noValidate
      onFocusCapture={() => {
        setOpen(true);
      }}
      onFocusOut={(event) => {
        // Tabbing to something outside the form; a click is handled above.
        const to = event.relatedTarget;
        if (to instanceof Node && !form.current?.contains(to)) close();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !blank()) return;
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        close();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        setTried(true);
        if (blank() && status !== "ended") form.current?.querySelector("textarea")?.focus();
        else void submit();
      }}
    >
      <fieldset class="plain" disabled={busy}>
        <MarkdownField
          name="body"
          label={`Update for ${incident.title}`}
          rows={3}
          maxLength={5000}
          placeholder="Post an update…"
          value={body}
          onValue={(value) => {
            change({ body: value });
          }}
          errorId={invalid ? `${id}-body` : undefined}
        />
        <FieldError id={`${id}-body`} text={invalid && "Write what's happening."} />
        <div class="composer-footer">
          <fieldset class="pills">
            <legend class="visually-hidden">Status</legend>
            {statuses.map((s) => (
              <label class={`pill pill-${s}`} key={s}>
                <input
                  type="radio"
                  name="status"
                  value={s}
                  checked={s === status}
                  onChange={() => {
                    change({ status: s });
                  }}
                />
                <span>{UPDATE_STATUS_LABELS[s]}</span>
              </label>
            ))}
          </fieldset>
          <small class="ended-hint">Ends the incident now. A message is optional.</small>
          <Button type="submit" class="primary" busy={busy} busyLabel="Posting…">
            Post
          </Button>
        </div>
      </fieldset>
      <ErrorText text={error} />
    </form>
  );
}

// The form with an incident's details

/** Impact choices, in the order they are offered. */
const IMPACT_CHOICES: Impact[] = ["minor_outage", "major_outage", "maintenance"];
const MINUTE = 60_000;
const MIN_WINDOW = 15 * MINUTE;
const PRESETS = [
  ["30 min", 30],
  ["1 hour", 60],
  ["2 hours", 120],
  ["4 hours", 240],
] as const;

/** The value of a datetime-local input: in the admin's time zone, to the minute. */
function toLocal(time: string | number | null): string {
  if (time === null) return "";
  const date = new Date(time);
  return new Date(date.getTime() - date.getTimezoneOffset() * MINUTE).toISOString().slice(0, 16);
}

interface Fields {
  title: string;
  impact: Impact;
  service_ids: string[];
  starts_at: string;
  ends_at: string;
  body: string;
}

const fieldsOf = (i: ViewIncident | null): Fields => ({
  title: i?.title ?? "",
  impact: i?.impact ?? "minor_outage",
  service_ids: [...(i?.service_ids ?? [])].sort(),
  starts_at: toLocal(i?.starts_at ?? null),
  ends_at: toLocal(i?.ends_at ?? null),
  body: i?.body ?? "",
});

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * What's different from `base`, as a request. Only that is sent: someone else's changes
 * to other fields stay, and so do the seconds of times that weren't touched.
 */
function changesOf(fields: Fields, base: Fields) {
  const result: Record<string, unknown> = {};
  for (const key of ["title", "impact", "service_ids", "body"] as const) {
    if (!equal(fields[key], base[key])) result[key] = fields[key];
  }
  // An empty start isn't sent: it means now, or the stored time.
  const times = fields.impact === "maintenance" ? ["starts_at", "ends_at"] : ["starts_at"];
  for (const key of times as ("starts_at" | "ends_at")[]) {
    if (fields[key] && fields[key] !== base[key]) result[key] = new Date(fields[key]).toISOString();
  }
  return result;
}

export function IncidentForm(props: {
  incident: ViewIncident | null;
  services: Service[];
  onDone: () => Promise<void>;
}) {
  const { incident, services } = props;
  const [base, setBase] = useState(() => fieldsOf(incident));
  const [draft, change] = useDraft<Fields>(base);
  const [tried, setTried] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const { busy, error, run } = useAction();
  const id = useId();

  const fields = draft.current;
  const maintenance = fields.impact === "maintenance";
  const dirty = !equal(fields, base);
  useUnsaved(dirty);

  // Someone else's changes: taken over, unless there are unsaved ones here.
  const stored = fieldsOf(incident);
  const stale = !busy && !equal(stored, base);
  const adopt = () => {
    setBase(stored);
    change(stored);
    setTried(false);
  };
  useEffect(() => {
    if (stale && !dirty) adopt();
  });

  // Maintenance always has a start and an end, at least 15 minutes apart. An empty start
  // becomes the stored one, or now; an end that's empty or too soon moves to 15 minutes
  // after the start; a longer window is left alone. Applied on choosing maintenance, on
  // leaving a field (not on every keystroke, when a half-typed date is already a date) and
  // before Enter submits. Maintenance that has ended keeps its end: it may have ended early.
  const ended = incident?.ends_at ? new Date(incident.ends_at) <= new Date() : false;
  /** The start that was filled in, to take it back if it's not maintenance after all. */
  const filledStart = useRef("");
  const nextMinute = () => Math.ceil(Date.now() / MINUTE) * MINUTE;
  const begins = () => {
    const from = draft.current.starts_at || base.starts_at;
    return from ? new Date(from).getTime() : nextMinute();
  };
  const completeWindow = () => {
    if (draft.current.impact !== "maintenance") return;
    if (!draft.current.starts_at) {
      if (!base.starts_at) filledStart.current = toLocal(nextMinute());
      change({ starts_at: base.starts_at || filledStart.current });
    }
    if (ended) return;
    const f = draft.current;
    if (!f.ends_at) {
      // Not in the past, if it started a while ago: that would end it right away.
      change({ ends_at: toLocal(Math.max(begins(), nextMinute()) + MIN_WINDOW) });
    } else if (f.starts_at !== base.starts_at || f.ends_at !== base.ends_at) {
      const earliest = begins() + MIN_WINDOW;
      if (new Date(f.ends_at).getTime() < earliest) change({ ends_at: toLocal(earliest) });
    }
  };
  const chooseImpact = (impact: Impact) => {
    change({ impact });
    completeWindow();
    if (impact === "maintenance" || !filledStart.current) return;
    if (draft.current.starts_at === filledStart.current) change({ starts_at: "", ends_at: "" });
    filledStart.current = "";
  };
  const timeProps = (key: "starts_at" | "ends_at") => ({
    type: "datetime-local" as const,
    name: key,
    value: fields[key],
    onInput: (event: { currentTarget: HTMLInputElement }) => {
      change({ [key]: event.currentTarget.value });
    },
    onBlur: completeWindow,
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === "Enter") completeWindow();
    },
  });

  const validate = () => {
    const f = draft.current;
    return {
      title: f.title.trim() ? "" : "Enter a title.",
      services: f.service_ids.length > 0 ? "" : "Choose at least one service.",
      starts: f.impact !== "maintenance" || f.starts_at ? "" : "Choose when it starts.",
      ends: f.impact !== "maintenance" || f.ends_at ? "" : "Choose when it's planned to end.",
    };
  };
  const errors = tried ? validate() : { title: "", services: "", starts: "", ends: "" };

  const toggle = (service: string, on: boolean) => {
    const others = draft.current.service_ids.filter((s) => s !== service);
    change({ service_ids: (on ? [...others, service] : others).sort() });
  };
  const all = services.length > 0 && services.every((s) => fields.service_ids.includes(s.id));

  const submit = () =>
    run(async () => {
      const f = draft.current;
      if (incident) {
        const changes = changesOf(f, base);
        if (Object.keys(changes).length > 0) {
          await request("PATCH", `/incidents/${incident.id}`, changes);
        }
      } else {
        await request("POST", "/incidents", { ...changesOf(f, base), impact: f.impact });
      }
      // Saved: whatever is stored now is what the form starts from.
      setBase(f);
      await props.onDone();
      toast(incident ? "Changes saved." : "Incident created.");
    });

  return (
    <form
      ref={form}
      class="card form-card"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setTried(true);
        const found = validate();
        const first = found.title
          ? "[name=title]"
          : found.services
            ? "[name=service_ids]"
            : found.starts
              ? "[name=starts_at]"
              : found.ends
                ? "[name=ends_at]"
                : null;
        if (!first) void submit();
        else form.current?.querySelector<HTMLElement>(first)?.focus();
      }}
    >
      <fieldset class="plain stack" disabled={busy}>
        {stale && dirty && (
          <p class="notice" role="status" data-stale>
            Someone else has changed this incident. Saving keeps their changes to fields you haven't
            touched.{" "}
            <button type="button" class="link" onClick={adopt}>
              Discard mine
            </button>
          </p>
        )}
        <label>
          Title
          <input
            name="title"
            maxLength={200}
            value={fields.title}
            placeholder="Slow API responses"
            aria-invalid={Boolean(errors.title)}
            aria-describedby={`${id}-title`}
            onInput={(event) => {
              change({ title: event.currentTarget.value });
            }}
          />
          <FieldError id={`${id}-title`} text={errors.title} />
        </label>
        <fieldset class="choices">
          <legend>Impact</legend>
          {IMPACT_CHOICES.map((value) => (
            <label class={`choice status-${value}`} key={value}>
              <input
                type="radio"
                name="impact"
                value={value}
                checked={value === fields.impact}
                onChange={() => {
                  chooseImpact(value);
                }}
              />
              <span>{STATUS_LABELS[value]}</span>
            </label>
          ))}
        </fieldset>
        <fieldset
          class={errors.services ? "choices invalid" : "choices"}
          aria-describedby="services-error"
        >
          <legend>
            Affected services
            {services.length > 2 && (
              <button
                type="button"
                class="link"
                onClick={() => {
                  change({ service_ids: all ? [] : services.map((s) => s.id).sort() });
                }}
              >
                {all ? "Select none" : "Select all"}
              </button>
            )}
          </legend>
          {services.length === 0 && (
            <p class="empty">
              <a href="/admin/services">Add a service</a> first.
            </p>
          )}
          {services.map((s) => (
            <label class="choice" key={s.id}>
              <input
                type="checkbox"
                name="service_ids"
                value={s.id}
                checked={fields.service_ids.includes(s.id)}
                aria-invalid={Boolean(errors.services)}
                onChange={(event) => {
                  toggle(s.id, event.currentTarget.checked);
                }}
              />
              <span>{s.name}</span>
            </label>
          ))}
          <FieldError id="services-error" text={errors.services} />
        </fieldset>
        <div class="two-columns">
          <label>
            Starts
            <input
              {...timeProps("starts_at")}
              required={maintenance}
              aria-invalid={Boolean(errors.starts)}
              aria-describedby={`${id}-starts`}
            />
            <FieldError id={`${id}-starts`} text={errors.starts} />
            <small>
              Your local time.{!maintenance && ` Empty: ${incident ? "unchanged" : "now"}.`}
            </small>
          </label>
          {/* Only maintenance has a planned end; an outage ends with an "Ended" update. */}
          {maintenance && (
            <div>
              <label>
                Ends
                <input
                  {...timeProps("ends_at")}
                  required
                  aria-invalid={Boolean(errors.ends)}
                  aria-describedby={`${id}-ends`}
                />
                <FieldError id={`${id}-ends`} text={errors.ends} />
                <small>Planned end, at least 15 minutes after the start.</small>
              </label>
              <div class="presets" role="group" aria-label="Duration">
                {PRESETS.map(([label, minutes]) => (
                  <button
                    key={label}
                    type="button"
                    class="small"
                    onClick={() => {
                      change({ ends_at: toLocal(begins() + minutes * MINUTE) });
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        <div class="field">
          <span>Description</span>
          <MarkdownField
            name="body"
            label="Description"
            rows={5}
            maxLength={20_000}
            value={fields.body}
            onValue={(value) => {
              change({ body: value });
            }}
          />
          <small>Shown under "Started". Post later news as updates.</small>
        </div>
        <div class="actions">
          <Button
            type="submit"
            busy={busy}
            busyLabel={incident ? "Saving…" : "Creating…"}
            disabled={incident !== null && !dirty}
          >
            {incident ? "Save changes" : "Create incident"}
          </Button>
          {incident && dirty && (
            <button type="button" onClick={adopt}>
              Discard changes
            </button>
          )}
        </div>
      </fieldset>
      <ErrorText text={error} />
    </form>
  );
}
