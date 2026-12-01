/** What's stored, as types only: shared by the Worker (db.ts) and the admin app. */
import type { Impact, UpdateStatus } from "./status";

export interface Service {
  id: string;
  name: string;
  description: string;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface Incident {
  id: string;
  title: string;
  body: string;
  impact: Impact;
  starts_at: string;
  ends_at: string | null;
  service_ids: string[];
  /** Newest first. */
  updates: IncidentUpdate[];
  /** Who created it. Admin only: incidentJson leaves it out of everything published. */
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface IncidentUpdate {
  id: string;
  status: UpdateStatus;
  body: string;
  /** Who posted it. Admin only, like Incident.created_by. */
  created_by: string | null;
  created_at: string;
}

export const ACTIONS = [
  "incident.created",
  "incident.edited",
  "incident.deleted",
  "update.posted",
  "update.deleted",
  "service.created",
  "service.edited",
  "service.deleted",
  "services.reordered",
  "site.republished",
] as const;
export type Action = (typeof ACTIONS)[number];

export interface ActivityDetails {
  /** The incident's title or the service's name, so entries read well after deletion. */
  name?: string;
  /** Fields changed by an edit. */
  changed?: string[];
  /** An update's status. */
  status?: string;
}

export interface Activity {
  id: number;
  at: string;
  actor: string;
  action: Action;
  subject_id: string | null;
  details: ActivityDetails;
}
