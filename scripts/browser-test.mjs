#!/usr/bin/env node
// Drives the admin (and the public page) in headless Chromium, over the DevTools
// protocol: no packages needed, only Chromium. Runs its own wrangler dev on a throwaway
// database, so your local data isn't touched.
//
//   npm run test:browser            (CHROMIUM=/path/to/chrome if it isn't "chromium")

import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = 8799;
const DEBUG_PORT = 9333;
const BASE = `http://localhost:${PORT}`;
const API = `${BASE}/admin/api/v1`;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WRANGLER = join(ROOT, "node_modules/.bin/wrangler");
const dir = mkdtempSync(join(tmpdir(), "simple-status-"));
const state = ["-c", "wrangler.jsonc", "--persist-to", join(dir, "state")];

const children = [];
const start = (command, args) => {
  const child = spawn(command, args, { cwd: ROOT, stdio: "ignore", detached: true });
  child.on("error", (err) => {
    console.error(`${command}: ${err.message}`);
    process.exit(1);
  });
  children.push(child);
};
process.on("exit", () => {
  for (const child of children) {
    try {
      process.kill(-child.pid); // Its whole process group.
    } catch {
      // Already gone.
    }
  }
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    // Still being written to; it's in the temporary directory.
  }
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const reachable = async (url, ms = 40_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Not yet.
    }
  }
  throw new Error(`${url} didn't come up`);
};

for (const port of [PORT, DEBUG_PORT]) {
  const taken = await fetch(`http://localhost:${port}`).then(
    () => true,
    () => false,
  );
  if (taken) throw new Error(`Port ${port} is in use`);
}
execFileSync(WRANGLER, ["d1", "migrations", "apply", "DB", "--local", ...state], {
  cwd: ROOT,
  stdio: ["ignore", "ignore", "inherit"],
});
start(WRANGLER, [
  "dev",
  ...state,
  ...["--port", String(PORT), "--var", "ACCESS_AUD:local-dev-no-auth"],
]);
start(process.env.CHROMIUM ?? "chromium", [
  "--headless=new",
  "--no-first-run",
  `--remote-debugging-port=${DEBUG_PORT}`,
  `--user-data-dir=${join(dir, "chromium")}`,
  "about:blank",
]);
await reachable(`${BASE}/admin`);
await reachable(`http://localhost:${DEBUG_PORT}/json/version`);

// The browser

const target = await (
  await fetch(`http://localhost:${DEBUG_PORT}/json/new?about:blank`, { method: "PUT" })
).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve) => (ws.onopen = resolve));
let lastId = 0;
const waiting = new Map();
const problems = [];
const cdp = (method, params = {}) =>
  new Promise((resolve) => {
    waiting.set(++lastId, resolve);
    ws.send(JSON.stringify({ id: lastId, method, params }));
  });
ws.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) {
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  } else if (message.method === "Runtime.exceptionThrown") {
    problems.push(message.params.exceptionDetails.exception?.description);
  } else if (message.method === "Page.javascriptDialogOpening") {
    cdp("Page.handleJavaScriptDialog", { accept: true });
  }
};

/** Evaluates an expression in the page. */
const js = async (expression) => {
  const { result } = await cdp("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (result?.exceptionDetails) {
    throw new Error(`${expression}: ${result.exceptionDetails.exception?.description}`);
  }
  return result?.result.value;
};
const until = async (expression, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    if (await js(expression).catch(() => false)) return true;
  }
  return false;
};
const go = async (path) => {
  await cdp("Page.navigate", { url: BASE + path });
  await until(`document.readyState === "complete" && document.querySelector("h1, .hero")`);
  await sleep(700);
  await js("window.__mark = 1"); // Gone after a page load.
};
/** Whether the page hasn't been loaded again since go(). */
const same = () => js("window.__mark === 1");
const q = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
const type = async (selector, value) => {
  await js(`{ const el = ${q(selector)}; el.focus(); el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true })); el.blur(); }`);
  await sleep(50); // Time to render.
};
const click = async (selector) => {
  await js(`${q(selector)}.click()`);
  await sleep(50);
};
const text = (selector) => js(`${q(selector)}?.textContent ?? ""`);
const value = (selector) => js(`${q(selector)}.value`);
const mainHas = (words) => `${q("main")}.textContent.includes(${JSON.stringify(words)})`;
const toastIs = (words) => `${q(".toast")}.textContent === ${JSON.stringify(words)}`;
const poll = () => js(`document.dispatchEvent(new Event("visibilitychange"))`);
const latency = (ms) =>
  cdp("Network.emulateNetworkConditions", {
    offline: false,
    latency: ms,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });

const api = async (method, path, body) => {
  const res = await fetch(API + path, {
    method,
    headers: { Origin: BASE, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
};

/** Saved to the folder in SCREENSHOTS, if that's set. */
const screenshot = async (name) => {
  if (!process.env.SCREENSHOTS) return;
  const { result } = await cdp("Page.captureScreenshot", { format: "png" });
  const file = join(process.env.SCREENSHOTS, `${name}.png`);
  writeFileSync(file, Buffer.from(result.data, "base64"));
};

let failed = 0;
let passed = 0;
const ok = (name, result) => {
  if (result) passed++;
  else failed++;
  console.log(result ? "ok  " : "FAIL", name);
};

async function run() {
  for (const domain of ["Page", "Runtime", "Network"]) await cdp(`${domain}.enable`);
  await cdp("Emulation.setFocusEmulationEnabled", { enabled: true }); // Else no blur events.
  await cdp("Emulation.setLocaleOverride", { locale: "cs-CZ" });

  // Services
  await go("/admin/services");
  ok(
    "the browser is in Czech",
    (await js("new Intl.RelativeTimeFormat().format(5, 'minute')")) === "za 5 minut",
  );
  await type(".add-service [name=name]", "   ");
  await click(".add-service button");
  ok("a blank name is marked", (await text(".add-service .field-error")) === "Enter a name.");
  await type(".add-service [name=name]", "Website");
  ok("and cleared on typing", await js(`!${q(".add-service [aria-invalid=true]")}`));
  await latency(800);
  await click(".add-service button");
  await sleep(150);
  ok(
    "a loader while it's sent",
    await js(`getComputedStyle(${q("button.busy")}, "::before").animationName === "spin"`),
  );
  ok(
    "the service is added",
    await until(`${q(".sortable input[name=name]")}?.value === "Website"`),
  );
  await latency(0);
  ok("without a page load", await same());
  ok("with a confirmation", await until(toastIs("Service added.")));
  ok("ready for the next", await until(`document.activeElement.matches(".add-service input")`));
  await type(".add-service [name=name]", "API");
  await click(".add-service button");
  ok("and a second", await until(`document.querySelectorAll(".sortable li").length === 2`));
  const ids = await js(`[...document.querySelectorAll("[data-id]")].map((e) => e.dataset.id)`);
  await type(".sortable input[name=name]", "Web");
  ok("a rename is saved", await until(`${q("[data-save-status]")}.textContent === "Saved."`));
  await js(`{ const h = ${q(".drag-handle")}; h.focus();
    h.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); }`);
  await sleep(1000);
  await go("/admin/services");
  ok("so is the order", (await value(".sortable input[name=name]")) === "API");
  // Drag the first row below the second, with the mouse.
  const point = (selector, part) =>
    js(`{ const r = ${q(selector)}.getBoundingClientRect();
      ({ x: r.left + r.width / 2, y: r.top + r.height * ${part} }); }`);
  const from = await point(".sortable li:first-child .drag-handle", 0.5);
  const to = await point(".sortable li:last-child", 0.9);
  const mouse = (kind, at) =>
    cdp("Input.dispatchMouseEvent", {
      type: kind,
      ...at,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
  await mouse("mousePressed", from);
  await mouse("mouseMoved", { x: from.x, y: to.y });
  await mouse("mouseReleased", { x: from.x, y: to.y });
  await sleep(1000);
  await go("/admin/services");
  ok("and dragging", (await value(".sortable input[name=name]")) === "Web");

  // A new incident
  await go("/admin/incidents/new");
  await type("[name=title]", "   ");
  await click("main form button[type=submit]");
  ok("a blank title is marked", (await text("label .field-error")) === "Enter a title.");
  ok(
    "and missing services",
    await js(`${q(".choices.invalid")} !== null && !${q("#services-error")}.hidden`),
  );
  ok("the title is focused", await js(`document.activeElement.name === "title"`));
  await type("[name=title]", "Planned work");
  await click("[name=service_ids]");
  ok("choosing a service clears the mark", await js(`!${q(".choices.invalid")}`));
  const ends = () => value("[name=ends_at]");
  const starts = () => value("[name=starts_at]");
  const minutes = async () => (new Date(await ends()) - new Date(await starts())) / 60_000;
  await click("[name=impact][value=maintenance]");
  const filled = await starts();
  ok("maintenance starts now", Math.abs(new Date(filled) - Date.now()) < 120_000);
  ok("and ends 15 minutes later", (await minutes()) === 15);
  await click("[name=impact][value=minor_outage]");
  ok("an outage has neither filled in", (await starts()) === "");
  await click("[name=impact][value=maintenance]");
  await type("[name=ends_at]", "");
  ok("maintenance's end can't be empty", (await minutes()) === 15);
  await type("[name=starts_at]", "");
  ok("nor its start", (await starts()) !== "" && (await minutes()) >= 15);
  await type("[name=starts_at]", "2027-01-05T10:00");
  ok("an empty end is filled in", (await ends()) === "2027-01-05T10:15");
  await type("[name=ends_at]", "2027-01-05T10:05");
  ok("a short window is extended", (await ends()) === "2027-01-05T10:15");
  await type("[name=ends_at]", "2027-01-05T12:00");
  await type("[name=starts_at]", "2027-01-05T11:00");
  ok("a long window is left alone", (await ends()) === "2027-01-05T12:00");
  await type("[name=starts_at]", "2027-01-05T11:50");
  ok("the end moves with the start", (await ends()) === "2027-01-05T12:05");
  await click("main form button[type=submit]");
  ok(
    "it goes to the dashboard",
    await until(`location.pathname === "/admin" && ${q(".incident")}`),
  );
  ok("with a confirmation", await until(toastIs("Incident created.")));

  // Updates on the dashboard
  const [first, second] = ids;
  const a = await api("POST", "/incidents", {
    ...{ title: "Outage A", impact: "minor_outage", service_ids: [first] },
  });
  const b = await api("POST", "/incidents", {
    ...{ title: "Outage B", impact: "major_outage", service_ids: [second] },
  });
  await go("/admin");
  const composer = (incident) => `form.composer[data-api$="${incident.id}/updates"]`;
  const [A, B] = [composer(a), composer(b)];
  await js(`${q(`${A} textarea`)}.focus()`);
  await click(`${A} button[type=submit]`);
  ok("an empty update is marked", (await text(`${A} .field-error`)) === "Write what's happening.");
  await click(`${A} [value=ended]`);
  ok("but not for Ended", await js(`!${q(`${A} [aria-invalid=true]`)}`));
  await click(`${A} [value=identified]`);
  await type(`${B} textarea`, "draft for B");
  await type(`${A} textarea`, "Looking **into** it");
  await js(
    `{ const f = document.querySelector(${JSON.stringify(A)}); f.requestSubmit(); f.requestSubmit(); }`,
  );
  ok("an update is shown", await until(mainHas("Looking into it")));
  ok("with a confirmation", await until(toastIs("Update posted.")));
  ok("without a page load", await same());
  ok(
    "once, though submitted twice",
    (await js(`${q("main")}.textContent.split("Looking into it").length`)) === 2,
  );
  ok("a draft in another form is kept", (await value(`${B} textarea`)) === "draft for B");
  ok("the form is empty again", (await value(`${A} textarea`)) === "");
  ok("the title is the same", (await js("document.title")).startsWith("Dashboard ·"));

  // The Markdown editor
  await type(`${A} textarea`, "some *text*");
  await js(`[...document.querySelectorAll(${JSON.stringify(`${A} .md-tabs button`)})][1].click()`);
  ok("a preview", await until(`${q(`${A} .md-preview em`)}?.textContent === "text"`));
  await js(`[...document.querySelectorAll(${JSON.stringify(`${A} .md-tabs button`)})][0].click()`);
  await sleep(50);
  await js(`{ const t = ${q(`${A} textarea`)}; t.focus(); t.setSelectionRange(0, 4); }`);
  await click(`${A} .md-tool`);
  ok("the toolbar", (await value(`${A} textarea`)) === "**some** *text*");

  // Errors from the server
  await js(`${q(`${A} textarea`)}.removeAttribute("maxlength")`);
  await type(`${A} textarea`, "x".repeat(6000));
  await click(`${A} button[type=submit]`);
  ok("a server error is shown", await until(`!${q(`${A} > .error`)}.hidden`));
  ok("and the form can be used", await js(`!${q(`${A} button[type=submit]`)}.disabled`));
  await type(`${A} textarea`, "");

  // Changes made elsewhere
  await api("POST", `/incidents/${a.id}/updates`, { status: "update", body: "From elsewhere" });
  await poll();
  await sleep(1000);
  ok("a draft survives them", (await value(`${B} textarea`)) === "draft for B");
  await type(`${B} textarea`, "");
  await poll();
  ok("they are shown", await until(mainHas("From elsewhere")));
  ok("without a page load", await same());

  // An incident's page
  await go(`/admin/incidents/${a.id}`);
  const rows = await js(`document.querySelectorAll(".update-summary").length`);
  await click("[data-action=delete][data-api*='/updates/']");
  await click("[data-confirm]");
  ok(
    "an update is deleted",
    await until(`document.querySelectorAll(".update-summary").length === ${rows - 1}`),
  );
  await type("[name=title]", "Outage A renamed");
  await click("main form.form-card button[type=submit]");
  ok(
    "a new title is shown",
    await until(`${q("h1")}.textContent === "Outage A renamed" &&
      document.title.startsWith("Outage A renamed ·")`),
  );
  ok("without a page load", await same());
  await go("/admin/activity");
  ok("the activity is listed", await until(mainHas("edited the title")));
  await go(`/admin/incidents/${a.id}`);
  await click(".danger-zone [data-action=delete]");
  await click("[data-confirm]");
  ok(
    "deleting it goes to the dashboard",
    await until(`location.pathname === "/admin" && !${mainHas("Outage A renamed")}`),
  );

  // Navigating, with unsaved changes
  await go("/admin");
  await click('a[href="/admin/incidents/new"]');
  ok("links don't load the page", (await until(`${q("[name=title]")}`)) && (await same()));
  ok("the heading is focused", await js(`document.activeElement === ${q("h1")}`));
  await click("[name=impact][value=maintenance]");
  await type("[name=starts_at]", "2027-02-01T10:00");
  await click(".presets button:nth-child(3)");
  ok("a duration preset", (await ends()) === "2027-02-01T12:00");
  await screenshot("new-incident");
  await click('nav a[href="/admin/services"]');
  ok("leaving unsaved changes asks", await until(q("dialog[open]")));
  await screenshot("dialog");
  await js(`${q("dialog .actions button")}.click()`);
  ok(
    "and can be cancelled",
    (await js("location.pathname")) === "/admin/incidents/new" && (await ends()) !== "",
  );
  await js("history.back()");
  ok("so does Back", await until(q("dialog[open]")));
  ok("which stays meanwhile", await until(`location.pathname === "/admin/incidents/new"`));
  await click("[data-confirm]");
  ok("and then goes back", await until(`location.pathname === "/admin" && ${q(".admin-banner")}`));
  await js("history.forward()");
  ok("Forward works too", await until(`${q("[name=title]")}?.value === ""`));

  // Someone else editing the same incident
  await go(`/admin/incidents/${b.id}`);
  await type("[name=title]", "My title");
  await api("PATCH", `/incidents/${b.id}`, { impact: "minor_outage" });
  await poll();
  ok("their change is noticed", await until(q("[data-stale]")));
  ok("mine is kept", (await value("[name=title]")) === "My title");
  await screenshot("incident");
  await click("main form.form-card button[type=submit]");
  await until(`${q("h1")}.textContent === "My title"`);
  const merged = await (await fetch(`${BASE}/api/v1/incidents/${b.id}`)).json();
  ok("and both are stored", merged.title === "My title" && merged.impact === "minor_outage");

  // Not reachable, and a narrow screen
  await cdp("Network.emulateNetworkConditions", {
    ...{ offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
  });
  await poll();
  ok("being offline is shown", await until(q(".offline")));
  await latency(0);
  await poll();
  ok("until it's back", await until(`!${q(".offline")}`));
  await go("/admin");
  await screenshot("dashboard");
  await cdp("Emulation.setDeviceMetricsOverride", {
    ...{ width: 375, height: 800, deviceScaleFactor: 1, mobile: true },
  });
  for (const path of ["", "/services", "/activity", "/incidents/new", `/incidents/${b.id}`]) {
    await go(`/admin${path}`);
    const wide = await js("document.documentElement.scrollWidth > innerWidth");
    ok(`/admin${path.replace(b.id, ":id")} fits a phone`, !wide);
  }
  ok(
    "so does the navigation",
    await js(`${q(".admin-bar nav")}.scrollWidth <= ${q(".admin-bar nav")}.clientWidth`),
  );
  await screenshot("phone");
  await cdp("Emulation.clearDeviceMetricsOverride");

  // The public page
  await api("POST", "/publish", {});
  await go("/");
  const times = await js(`[...document.querySelectorAll("time")].map((t) => t.textContent).join()`);
  ok("times are in English", times.length > 0 && !/ za |před|tuto|příští/.test(`,${times}`));
  await api("POST", `/incidents/${b.id}/updates`, { status: "update", body: "Public news" });
  await poll();
  ok("the public page refreshes", await until(mainHas("Public news")));
  ok("without a page load", await same());

  // Maintenance starts soon, once nothing else is going on
  const inMinutes = (n) => new Date(Date.now() + n * 60_000).toISOString();
  const upgrade = await api("POST", "/incidents", {
    ...{ title: "Database upgrade", impact: "maintenance", service_ids: [first] },
    ...{ starts_at: inMinutes(4), ends_at: inMinutes(70) },
  });
  await poll();
  await sleep(1000);
  ok("an outage comes first", !(await text(".hero h1")).includes("soon"));
  await api("POST", `/incidents/${b.id}/updates`, { status: "ended", body: "" });
  await poll();
  ok(
    "maintenance soon is announced",
    await until(`${q(".hero.starts-soon h1")}?.textContent.trim() === "Maintenance starts soon"`),
  );
  ok(
    "with a gradient",
    await js(`getComputedStyle(${q(".hero")}).backgroundImage.startsWith("linear-gradient")`),
  );
  await js("scrollTo(0, 0)");
  await screenshot("soon");
  await go("/admin");
  ok("and in the admin", (await text(".admin-banner.starts-soon")).includes("starts soon"));
  await api("PATCH", `/incidents/${upgrade.id}`, {
    ...{ starts_at: inMinutes(-60), ends_at: inMinutes(4) },
  });
  await poll();
  ok(
    "its end too, in the admin",
    await until(`${q(".admin-banner.ends-soon")}?.textContent.includes("Maintenance ends soon")`),
  );
  await go("/");
  ok("and on the public page", (await text(".hero.ends-soon h1")) === "Maintenance ends soon");
  await screenshot("ends-soon");

  ok(`no script errors ${problems.join("; ")}`, problems.length === 0);
}

try {
  await run();
} catch (err) {
  failed++;
  console.error(err);
  const { result } = await cdp("Page.captureScreenshot", { format: "png" });
  const file = join(tmpdir(), "simple-status-browser-test.png");
  if (result?.data) writeFileSync(file, Buffer.from(result.data, "base64"));
  console.error(`Screenshot: ${file}`);
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
