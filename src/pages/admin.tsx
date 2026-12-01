import { type Context, Hono } from "hono";
import { getIncident } from "../db";
import { PUBLISH_PER_RUN } from "../publish";
import type { AppEnv } from "../types";
import { langOf, Layout } from "./layout";

/**
 * The admin is an app (admin/, built to public/static/admin.js): every page is this
 * shell, and the app shows what's at the address, with data from /admin/api/v1.
 */
const shell = (c: Context<AppEnv>) =>
  c.html(
    <Layout
      title="Admin"
      lang={langOf(c.env)}
      siteName={`${c.env.SITE_NAME} admin`}
      script="/static/admin.js"
    >
      <div
        id="app"
        data-site-name={c.env.SITE_NAME}
        data-site-url={c.env.SITE_URL.replace(/\/+$/, "")}
        data-admin={c.var.admin}
        data-per-minute={PUBLISH_PER_RUN}
      />
      <noscript>
        <p class="wrap">The admin needs JavaScript.</p>
      </noscript>
    </Layout>,
  );

export const adminPages = new Hono<AppEnv>()
  .get("/", shell)
  .get("/services", shell)
  .get("/activity", shell)
  .get("/incidents/new", shell)
  .get("/incidents/:id", async (c) =>
    (await getIncident(c.env.DB, c.req.param("id"))) ? shell(c) : c.notFound(),
  );
