import type { ComponentChildren } from "preact";
import type { Activity } from "../src/models";
import { UPDATE_STATUS_LABELS, type UpdateStatus } from "../src/status";
import { Time } from "./ui";

const FIELD_NAMES: Record<string, string> = {
  title: "title",
  body: "description",
  impact: "impact",
  starts_at: "start time",
  ends_at: "end time",
  service_ids: "services",
  name: "name",
  description: "description",
  position: "position",
};

const list = (items: string[]) =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`;

/** What an entry did, as a phrase after the actor's name. */
function describe(entry: Activity, withSubject: boolean): ComponentChildren {
  const { name = "", changed = [], status = "" } = entry.details;
  const fields = list(changed.map((f) => FIELD_NAMES[f] ?? f));
  const label = UPDATE_STATUS_LABELS[status as UpdateStatus] as string | undefined;
  const update = label ? `${/^[AEIOU]/.test(label) ? "an" : "a"} ${label} update` : "an update";
  // Which incident, on the Activity page.
  const on = (word: string) =>
    withSubject && (
      <>
        {" "}
        {word}{" "}
        {entry.subject_id ? <a href={`/admin/incidents/${entry.subject_id}`}>{name}</a> : name}
      </>
    );
  switch (entry.action) {
    case "incident.created":
      return <>created the incident{on("")}</>;
    case "incident.edited":
      return (
        <>
          edited the {fields}
          {on("of")}
        </>
      );
    case "incident.deleted":
      return <>deleted the incident “{name}”</>;
    case "update.posted":
      return (
        <>
          posted {update}
          {on("on")}
        </>
      );
    case "update.deleted":
      return (
        <>
          deleted {update}
          {on("on")}
        </>
      );
    case "service.created":
      return <>added the service “{name}”</>;
    case "service.edited":
      return (
        <>
          edited the {fields} of the service “{name}”
        </>
      );
    case "service.deleted":
      return <>deleted the service “{name}”</>;
    case "services.reordered":
      return "reordered the services";
    case "site.republished":
      return "republished the public site";
  }
}

/** Who did what and when, newest first. */
export function ActivityList(props: { entries: Activity[]; withSubject: boolean }) {
  if (props.entries.length === 0) return <p class="empty">Nothing yet.</p>;
  return (
    <ol class="card rows activity">
      {props.entries.map((e) => (
        <li key={e.id}>
          <span class="activity-text">
            <strong>{e.actor}</strong> {describe(e, props.withSubject)}
          </span>
          <Time iso={e.at} short />
        </li>
      ))}
    </ol>
  );
}
