/** The admin app: the pages, and the bar above them. */
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Activity } from "../src/models";
import { BANNER_LABELS, STATUS_LABELS, UPDATE_STATUS_LABELS } from "../src/status";
import type {
  ActivityView,
  DashboardView,
  IncidentView,
  PastPage,
  ServicesView,
} from "../src/views";
import { ActivityList } from "./activity";
import { API, request, unreachable, useView } from "./api";
import { IncidentCard, IncidentForm, UpdateComposer } from "./incidents";
import { ServicesPage } from "./services";
import { useStore } from "./store";
import {
  ActionButton,
  ConfirmDialog,
  Loading,
  navigate,
  Page,
  path,
  Time,
  Toast,
  toast,
} from "./ui";

const root = document.getElementById("app");
if (!root) throw new Error("No #app");
const { siteName = "", siteUrl = "", admin = "", perMinute = "25" } = root.dataset;

/** "40 pages left, about 2 minutes". */
function publishProgress(queued: number): string {
  const minutes = Math.ceil(queued / Number(perMinute));
  const pages = queued === 1 ? "1 page left" : `${String(queued)} pages left`;
  return `${pages}, about ${minutes === 1 ? "a minute" : `${String(minutes)} minutes`}`;
}

/**
 * Publishing progress, while the public site is behind the database: checked every 5 s
 * (each check also publishes a few pages), then "up to date" for a moment.
 */
function PublishStatus(props: { queue: DashboardView["queue"] }) {
  const [queue, setQueue] = useState(props.queue);
  const [done, setDone] = useState(false);
  useEffect(() => {
    setQueue(props.queue);
  }, [props.queue]);
  const active = queue.queued > 0;
  useEffect(() => {
    if (!active) return;
    setDone(false);
    const timer = setInterval(() => {
      if (document.hidden) return;
      request<DashboardView["queue"]>("GET", "/publish").then(
        (next) => {
          setQueue(next);
          if (next.queued === 0) setDone(true);
        },
        () => undefined, // Try again next time.
      );
    }, 5000);
    return () => {
      clearInterval(timer);
    };
  }, [active]);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => {
      setDone(false);
    }, 6000);
    return () => {
      clearTimeout(timer);
    };
  }, [done]);
  if (!active && !done) return null;
  const published = active ? queue.total - queue.queued : 1;
  const total = active ? Math.max(queue.total, 1) : 1;
  return (
    <div class={active ? "card publish-status" : "card publish-status done"}>
      <p class="publish-head" role="status">
        <strong>{active ? "Publishing the public site" : "The public site is up to date"}</strong>
        <span class="hint">{active && publishProgress(queue.queued)}</span>
      </p>
      <div
        class="progress"
        role="progressbar"
        aria-label="Publishing progress"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={published}
      >
        <span style={{ width: `${String((100 * published) / total)}%` }} />
      </div>
    </div>
  );
}

/** Past incidents: the first page comes with the dashboard, older ones on request. */
function PastIncidents(props: { first: PastPage }) {
  const [older, setOlder] = useState<PastPage[]>([]);
  // A changed first page shifts the ones after it: start over.
  const key = JSON.stringify(props.first);
  const [shownFor, setShownFor] = useState(key);
  const pages = [props.first, ...(shownFor === key ? older : [])];
  const incidents = pages.flatMap((p) => p.incidents);
  const next = pages.at(-1)?.next;
  if (incidents.length === 0) return <p class="empty">None yet.</p>;
  return (
    <>
      <ul class="card rows">
        {incidents.map((i) => (
          <li class={`status-${i.impact}`} key={i.id}>
            <a href={`/admin/incidents/${i.id}`}>{i.title}</a>
            <span class="chip impact">{STATUS_LABELS[i.impact]}</span>
            <Time iso={i.starts_at} />
            <span class="chevron" aria-hidden="true">
              ›
            </span>
          </li>
        ))}
      </ul>
      {next && (
        <p>
          <ActionButton
            busyLabel="Loading…"
            action={async () => {
              const page = await request<PastPage>("GET", `/views/past?cursor=${next}`);
              setOlder([...pages.slice(1), page]);
              setShownFor(key);
            }}
          >
            Older incidents
          </ActionButton>
        </p>
      )}
    </>
  );
}

function Dashboard() {
  const { data, error, load } = useView<DashboardView>("dashboard");
  if (!data) return <Loading error={error} />;
  return (
    <Page
      title="Dashboard"
      siteName={siteName}
      actions={
        <a class="button primary" href="/admin/incidents/new">
          New incident
        </a>
      }
    >
      <p class={`admin-banner status-${data.overall}`}>
        {BANNER_LABELS[data.overall]} <a href={`${siteUrl}/`}>View status page</a>
      </p>
      <PublishStatus queue={data.queue} />
      <section>
        <h2>Ongoing and scheduled</h2>
        {data.current.length === 0 && (
          <p class="card empty-state">
            {data.services.length === 0 ? (
              <>
                Welcome! Start by <a href="/admin/services">adding your services</a>.
              </>
            ) : (
              <>
                Nothing is going on.{" "}
                <a href="/admin/incidents/new">Report an incident or schedule maintenance</a>.
              </>
            )}
          </p>
        )}
        {data.current.map((i) => (
          <IncidentCard key={i.id} incident={i} services={data.services}>
            <UpdateComposer incident={i} onDone={load} />
          </IncidentCard>
        ))}
      </section>
      <section>
        <h2>Past incidents</h2>
        <PastIncidents first={data.past} />
      </section>
      <section>
        <h2>Public site</h2>
        <p class="hint">
          The public status page is published as static files whenever something changes. If it ever
          looks out of date, publish it again.
        </p>
        <ActionButton
          data-action="post"
          busyLabel="Republishing…"
          action={async () => {
            await request("POST", "/publish", {});
            await load();
            toast("Republishing the public site.");
          }}
        >
          Republish site
        </ActionButton>
      </section>
    </Page>
  );
}

function NewIncident() {
  const { data, error } = useView<ServicesView>("services");
  if (!data) return <Loading error={error} />;
  return (
    <Page title="New incident" siteName={siteName}>
      <IncidentForm
        incident={null}
        services={data.services}
        onDone={() => navigate("/admin", { saved: true })}
      />
    </Page>
  );
}

function IncidentPage(props: { id: string }) {
  const { data, error, load } = useView<IncidentView>(`incidents/${props.id}`);
  if (!data || error?.status === 404) return <Loading error={error} />;
  const { incident, services, activity } = data;
  const api = `/incidents/${incident.id}`;
  return (
    <Page
      title={incident.title}
      siteName={siteName}
      actions={
        <a class="button" href={`${siteUrl}/incidents/${incident.id}`}>
          View public page
        </a>
      }
    >
      <section>
        <h2>Updates</h2>
        <div class="card form-card">
          <UpdateComposer incident={incident} onDone={load} />
        </div>
        {incident.updates.length > 0 && (
          <ol class="card rows">
            {incident.updates.map((u) => (
              <li key={u.id}>
                <span class="update-summary">
                  <strong>{UPDATE_STATUS_LABELS[u.status]}</strong> <Time iso={u.created_at} />
                  {u.created_by && <span class="entry-by"> · {u.created_by}</span>}
                  <span class="update-text">{u.body || "No message"}</span>
                </span>
                <ActionButton
                  class="danger"
                  data-action="delete"
                  data-api={`${API}${api}/updates/${u.id}`}
                  label={`Delete the ${UPDATE_STATUS_LABELS[u.status]} update`}
                  busyLabel="Deleting…"
                  question={{
                    title: "Delete this update?",
                    text:
                      u.status === "ended" && incident.impact !== "maintenance"
                        ? "The incident will be ongoing again."
                        : "It's removed from the status page for good.",
                    action: "Delete",
                    danger: true,
                  }}
                  action={async () => {
                    await request("DELETE", `${api}/updates/${u.id}`);
                    await load();
                    toast("Update deleted.");
                  }}
                >
                  Delete
                </ActionButton>
              </li>
            ))}
          </ol>
        )}
      </section>
      <section>
        <h2>Details</h2>
        <IncidentForm incident={incident} services={services} onDone={load} />
      </section>
      <section>
        <h2>Activity</h2>
        <ActivityList entries={activity} withSubject={false} />
      </section>
      <section class="danger-zone">
        <h2>Delete</h2>
        <p>
          Removes the incident and its updates from the status page for good. To close an incident,
          post an "Ended" update instead.
        </p>
        <ActionButton
          class="danger"
          data-action="delete"
          busyLabel="Deleting…"
          question={{
            title: "Delete this incident?",
            text: `“${incident.title}” and its updates are removed for good.`,
            action: "Delete incident",
            danger: true,
          }}
          action={async () => {
            await request("DELETE", api);
            await navigate("/admin", { saved: true });
            toast("Incident deleted.");
          }}
        >
          Delete incident
        </ActionButton>
      </section>
    </Page>
  );
}

function ActivityPage() {
  const { data, error } = useView<ActivityView>("activity");
  // Older entries never change, so they stay as they were loaded.
  const [older, setOlder] = useState<{ entries: Activity[]; next: number | null }>();
  if (!data) return <Loading error={error} />;
  const seen = new Set(data.entries.map((e) => e.id));
  const entries = [...data.entries, ...(older?.entries ?? []).filter((e) => !seen.has(e.id))];
  const next = older ? older.next : data.next;
  return (
    <Page title="Activity" siteName={siteName}>
      <p class="hint">Every change made in the admin, newest first. Only admins see this.</p>
      <ActivityList entries={entries} withSubject />
      {next !== null && (
        <p>
          <ActionButton
            busyLabel="Loading…"
            action={async () => {
              const page = await request<ActivityView>(
                "GET",
                `/views/activity?before=${String(next)}`,
              );
              // Including the first page: new entries may push some of it off.
              setOlder({ entries: [...entries, ...page.entries], next: page.next });
            }}
          >
            Older activity
          </ActionButton>
        </p>
      )}
    </Page>
  );
}

function ThemeToggle() {
  // site.js switches the theme, and CSS shows the icon for the current one.
  return (
    <button
      type="button"
      class="theme-toggle"
      data-theme-toggle
      title="Switch theme (auto, light, dark)"
      aria-label="Switch theme"
    >
      <svg class="icon-auto" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2" />
        <path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" />
      </svg>
      <svg class="icon-light" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="4" fill="currentColor" />
        <path
          d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
        />
      </svg>
      <svg class="icon-dark" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" fill="currentColor" />
      </svg>
    </button>
  );
}

/** Who's signed in, and signing out (Cloudflare Access's own logout). */
function UserMenu() {
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: Event) => {
      const el = menu.current;
      if (!el?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        el.querySelector("summary")?.focus();
      } else if (event.target instanceof Node && el.contains(event.target)) return;
      el.open = false;
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  return (
    <details class="user-menu" ref={menu}>
      <summary class="avatar" title={admin} aria-label={`Signed in as ${admin}`}>
        {admin.trim().charAt(0).toUpperCase() || "?"}
      </summary>
      <div class="user-menu-panel">
        <p>
          Signed in as
          <br />
          <strong>{admin}</strong>
        </p>
        <a href="/cdn-cgi/access/logout">Sign out</a>
      </div>
    </details>
  );
}

const SECTIONS = [
  ["/admin", "Dashboard"],
  ["/admin/services", "Services"],
  ["/admin/activity", "Activity"],
] as const;

function App() {
  const at = useStore(path).replace(/\/+$/, "");
  const offline = useStore(unreachable);
  const section = at.startsWith("/admin/incidents") ? "/admin" : at;
  const incident = /^\/admin\/incidents\/([^/]+)$/.exec(at)?.[1];
  const page = () => {
    if (at === "/admin/services") return <ServicesPage key={at} siteName={siteName} />;
    if (at === "/admin/activity") return <ActivityPage key={at} />;
    if (incident === "new") return <NewIncident key={at} />;
    if (incident) return <IncidentPage key={at} id={incident} />;
    return <Dashboard key={at} />;
  };
  return (
    <>
      <header class="admin-bar">
        <div class="wrap">
          <a class="site-name" href="/admin">
            {siteName} <span>admin</span>
          </a>
          <nav>
            {SECTIONS.map(([href, label]) => (
              <a key={href} href={href} aria-current={section === href ? "page" : undefined}>
                {label}
              </a>
            ))}
          </nav>
          <span class="admin-actions">
            <a class="view-site" href={`${siteUrl}/`}>
              View site <span aria-hidden="true">↗</span>
            </a>
            <ThemeToggle />
            <UserMenu />
          </span>
        </div>
      </header>
      {offline && (
        <p class="offline" role="alert">
          Can't reach the server. You may be offline, or your session has expired.{" "}
          <button
            type="button"
            class="link"
            onClick={() => {
              location.reload();
            }}
          >
            Reload
          </button>
        </p>
      )}
      {page()}
      <Toast />
      <ConfirmDialog />
    </>
  );
}

render(<App />, root);
