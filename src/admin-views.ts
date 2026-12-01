import { Hono } from "hono";
import { decodeCursor, encodeCursor } from "./cursor";
import * as db from "./db";
import type { Incident } from "./models";
import { renderMarkdown } from "./markdown";
import { entriesOf } from "./pages/incident-card";
import { notFound } from "./problem";
import { bannerOf, endsSoon, serviceStatuses, startsSoon, stateOf, worst } from "./status";
import type { AppEnv } from "./types";
import type {
  ActivityView,
  DashboardView,
  IncidentView,
  PastPage,
  ServicesView,
  ViewIncident,
} from "./views";

const PAST_PAGE_SIZE = 20;
const ACTIVITY_PAGE_SIZE = 50;

/** The latest change, and the states of current incidents (which change on their own). */
async function versionOf(d1: D1Database, now: string): Promise<string> {
  const [activity, current] = await Promise.all([
    db.listActivity(d1, { limit: 1 }),
    db.listCurrentIncidents(d1, now),
  ]);
  const states = current.map((i) => {
    const soon = startsSoon(i, now) || endsSoon(i, now) ? "+soon" : "";
    return `${i.id}:${stateOf(i, now)}${soon}`;
  });
  return [activity[0]?.id ?? 0, ...states].join(" ");
}

const viewIncident = (incident: Incident, now: string): ViewIncident => ({
  ...incident,
  state: stateOf(incident, now),
  entries: entriesOf(incident, now).map((e) => ({
    label: e.label,
    iso: e.iso,
    html: e.body ? renderMarkdown(e.body) : "",
    future: e.future ?? false,
    by: e.by ?? null,
  })),
});

async function pastPage(
  d1: D1Database,
  cursor: string | undefined,
  now: string,
): Promise<PastPage> {
  const after = decodeCursor(cursor);
  const past = await db.listPastIncidents(d1, { limit: PAST_PAGE_SIZE, after, now });
  return {
    incidents: past.incidents.map(({ id, title, impact, starts_at }) => ({
      ...{ id, title, impact, starts_at },
    })),
    next: past.next && encodeCursor(past.next),
  };
}

/**
 * What the admin app's pages show. Each view has the version read before its data: a
 * change in between then means one refresh more, not one missed.
 */
export const adminViews = new Hono<AppEnv>()
  /** Open admin pages poll this, and load their view again when it changes. */
  .get("/version", async (c) =>
    c.json({ version: await versionOf(c.env.DB, new Date().toISOString()) }),
  )
  .get("/views/dashboard", async (c) => {
    const { DB } = c.env;
    const now = new Date().toISOString();
    const version = await versionOf(DB, now);
    const [services, current, past, queue] = await Promise.all([
      db.listServices(DB),
      db.listCurrentIncidents(DB, now),
      pastPage(DB, undefined, now),
      db.queueProgress(DB),
    ]);
    const ids = services.map((s) => s.id);
    const overall = worst(serviceStatuses(ids, current, now).values());
    return c.json<DashboardView>({
      version,
      overall,
      banner: bannerOf(overall, current, now),
      services,
      current: current.map((i) => viewIncident(i, now)),
      past,
      queue,
    });
  })
  /** Older past incidents, for the dashboard. */
  .get("/views/past", async (c) =>
    c.json<PastPage>(await pastPage(c.env.DB, c.req.query("cursor"), new Date().toISOString())),
  )
  .get("/views/incidents/:id", async (c) => {
    const { DB } = c.env;
    const id = c.req.param("id");
    const now = new Date().toISOString();
    const version = await versionOf(DB, now);
    const [incident, services, activity] = await Promise.all([
      db.getIncident(DB, id),
      db.listServices(DB),
      db.listActivity(DB, { subjectId: id, limit: 100 }),
    ]);
    if (!incident) throw notFound();
    return c.json<IncidentView>({
      ...{ version, incident: viewIncident(incident, now), services, activity },
    });
  })
  .get("/views/services", async (c) => {
    const { DB } = c.env;
    const now = new Date().toISOString();
    const version = await versionOf(DB, now);
    const [services, current] = await Promise.all([
      db.listServices(DB),
      db.listCurrentIncidents(DB, now),
    ]);
    const ids = services.map((s) => s.id);
    const statuses = serviceStatuses(ids, current, now);
    return c.json<ServicesView>({
      version,
      services: services.map((s) => ({ ...s, status: statuses.get(s.id) ?? "operational" })),
    });
  })
  .get("/views/activity", async (c) => {
    const { DB } = c.env;
    const before = Number(c.req.query("before")) || undefined;
    const version = await versionOf(DB, new Date().toISOString());
    const entries = await db.listActivity(DB, {
      ...(before ? { before } : {}),
      limit: ACTIVITY_PAGE_SIZE + 1,
    });
    const page = entries.slice(0, ACTIVITY_PAGE_SIZE);
    const next = entries.length > ACTIVITY_PAGE_SIZE ? (page.at(-1)?.id ?? null) : null;
    return c.json<ActivityView>({ version, entries: page, next });
  });
