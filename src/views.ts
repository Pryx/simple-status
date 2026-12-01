/** What the admin app's pages show: the JSON of /admin/api/v1/views/…, types only. */
import type { Activity, Incident, Service } from "./models";
import type { Banner, State, Status } from "./status";

interface View {
  /** Changes when what the admin pages show does; /admin/api/v1/version has the latest. */
  version: string;
}

/** An entry of an incident's timeline. */
export interface ViewEntry {
  label: string;
  iso: string;
  /** The message, rendered from Markdown by the server (which escapes any HTML in it). */
  html: string;
  future: boolean;
  by: string | null;
}

export interface ViewIncident extends Incident {
  state: State;
  entries: ViewEntry[];
}

export interface DashboardView extends View {
  overall: Status;
  banner: Banner;
  services: Service[];
  current: ViewIncident[];
  past: PastPage;
  queue: { queued: number; total: number };
}

export interface PastPage {
  incidents: Pick<Incident, "id" | "title" | "impact" | "starts_at">[];
  /** The cursor of the next (older) page. */
  next: string | null;
}

export interface IncidentView extends View {
  incident: ViewIncident;
  services: Service[];
  activity: Activity[];
}

export interface ServicesView extends View {
  services: (Service & { status: Status })[];
}

export interface ActivityView extends View {
  entries: Activity[];
  /** Older entries are those before this id. */
  next: number | null;
}
