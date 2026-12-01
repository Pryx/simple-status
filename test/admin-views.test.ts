import { exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type {
  ActivityView,
  DashboardView,
  IncidentView,
  PastPage,
  ServicesView,
} from "../src/views";
import {
  admin,
  BASE,
  createIncident,
  createService,
  get,
  hoursFromNow,
  mockAccessKeys,
} from "./helpers";

beforeEach(mockAccessKeys);

const view = async <T>(path: string) => {
  const res = await admin("GET", `/views/${path}`);
  expect(res.status, path).toBe(200);
  expect(res.headers.get("cache-control"), path).toBe("no-store");
  return res.json<T>();
};

describe("admin shell", () => {
  it("is served for every admin page", async () => {
    const s = await createService();
    const incident = await createIncident({ service_ids: [s.id] });
    for (const path of [
      "",
      "/incidents/new",
      `/incidents/${incident.id}`,
      "/services",
      "/activity",
    ]) {
      const res = await get(`/admin${path}`);
      expect(res.status, path).toBe(200);
      const html = await res.text();
      expect(html).toContain('<script src="/static/admin.js"');
      expect(html).toContain('data-admin="admin@example.com"');
    }
    expect((await get("/admin/incidents/nope")).status).toBe(404);
  });
});

describe("admin views", () => {
  it.each(["dashboard", "past", "services", "activity", "incidents/x"])(
    "refuse %s without a token",
    async (path) => {
      const res = await exports.default.fetch(`${BASE}/admin/api/v1/views/${path}`);
      expect(res.status).toBe(401);
    },
  );

  it("show what's going on, with rendered and escaped messages", async () => {
    const s = await createService("Website");
    await createIncident({
      title: "Ongoing",
      impact: "minor_outage",
      service_ids: [s.id],
      body: "**bold** <script>alert(1)</script>",
    });
    await createIncident({
      title: "Planned",
      impact: "maintenance",
      service_ids: [s.id],
      starts_at: hoursFromNow(1),
      ends_at: hoursFromNow(2),
    });
    const { overall, current, services } = await view<DashboardView>("dashboard");
    expect(overall).toBe("minor_outage");
    expect(services.map((x) => x.name)).toEqual(["Website"]);
    expect(current.map((i) => [i.title, i.state])).toEqual([
      ["Ongoing", "active"],
      ["Planned", "upcoming"],
    ]);
    const html = current[0]?.entries[0]?.html;
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("&lt;script&gt;");
    expect(current[1]?.entries.map((e) => [e.label, e.future])).toEqual([
      ["Expected end", true],
      ["Starts", true],
    ]);
    expect((await view<ServicesView>("services")).services[0]?.status).toBe("minor_outage");
  });

  it("page through past incidents", async () => {
    const s = await createService();
    for (let n = 1; n <= 22; n++) {
      await createIncident({
        title: `Outage ${String(n)}`,
        service_ids: [s.id],
        starts_at: hoursFromNow(-n - 1),
        ends_at: hoursFromNow(-n),
      });
    }
    const { past } = await view<DashboardView>("dashboard");
    expect(past.incidents).toHaveLength(20);
    const older = await view<PastPage>(`past?cursor=${past.next ?? ""}`);
    expect(older.incidents.map((i) => i.title)).toEqual(["Outage 21", "Outage 22"]);
    expect(older.next).toBeNull();
    expect((await admin("GET", "/views/past?cursor=x")).status).toBe(400);
  });

  it("show who changed what, on the incident and on the Activity page", async () => {
    const s = await createService("Website");
    const incident = await createIncident({ title: "Login broken", service_ids: [s.id] });
    await admin("PATCH", `/incidents/${incident.id}`, { title: "Login slow", body: "Details" });
    await admin("POST", `/incidents/${incident.id}/updates`, { status: "identified", body: "x" });

    const { activity } = await view<IncidentView>(`incidents/${incident.id}`);
    expect(activity.map((e) => e.action)).toEqual([
      "update.posted",
      "incident.edited",
      "incident.created",
    ]);
    expect(activity[0]?.actor).toBe("admin@example.com");
    expect(activity[1]?.details.changed).toEqual(["title", "body"]);

    await admin("DELETE", `/incidents/${incident.id}`);
    const { entries } = await view<ActivityView>("activity");
    expect(entries[0]).toMatchObject({
      action: "incident.deleted",
      details: { name: "Login slow" },
    });
    const before = entries[0]?.id ?? 0;
    const older = await view<ActivityView>(`activity?before=${String(before)}`);
    expect(older.entries[0]?.action).toBe("update.posted");

    expect((await admin("GET", `/views/incidents/${incident.id}`)).status).toBe(404);
  });

  it("show who posted each update, which nothing published does", async () => {
    const s = await createService();
    const incident = await createIncident({ title: "Down", service_ids: [s.id] });
    await admin("POST", `/incidents/${incident.id}/updates`, { status: "identified", body: "x" });

    const { current } = await view<DashboardView>("dashboard");
    expect(current[0]?.entries.map((e) => [e.label, e.by])).toEqual([
      ["Identified", "admin@example.com"],
      ["Started", "admin@example.com"],
    ]);

    for (const path of ["/", `/incidents/${incident.id}`, "/api/v1/summary", "/feed.atom"]) {
      expect(await (await get(path)).text(), path).not.toContain("admin@example.com");
    }
    expect(await (await get(`/api/v1/incidents/${incident.id}`)).text()).not.toContain(
      "created_by",
    );
  });
});
