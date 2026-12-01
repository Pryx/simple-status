import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ServicesView } from "../src/views";
import { messageOf, request, useAction, useView } from "./api";
import { useDraft } from "./store";
import {
  ActionButton,
  Button,
  ErrorText,
  FieldError,
  Loading,
  Page,
  StatusBadge,
  toast,
  useUnsaved,
} from "./ui";

type Row = ServicesView["services"][number];

/** A field that's saved on leaving it. Escape puts the saved value back. */
function InlineField(props: {
  service: Row;
  name: "name" | "description";
  onSaved: () => Promise<void>;
  onStatus: (text: string, isError?: boolean) => void;
}) {
  const { service, name } = props;
  const saved = service[name];
  const [draft, change] = useDraft<{ value: string | null }>({ value: null });
  const [invalid, setInvalid] = useState(false);
  const save = async (input: HTMLInputElement) => {
    const value = draft.current.value;
    if (value === null) return;
    if (value === saved) {
      change({ value: null });
      setInvalid(false);
      return;
    }
    if (name === "name" && !value.trim()) {
      setInvalid(true);
      props.onStatus("Enter a name.", true);
      return;
    }
    setInvalid(false);
    try {
      await request("PATCH", `/services/${service.id}`, { [name]: value });
      await props.onSaved();
      // Unless they've gone on typing meanwhile.
      if (draft.current.value === value && document.activeElement !== input)
        change({ value: null });
      props.onStatus("Saved.");
    } catch (err) {
      props.onStatus(messageOf(err), true);
    }
  };
  return (
    <input
      name={name}
      value={draft.current.value ?? saved}
      maxLength={name === "name" ? 100 : 500}
      placeholder={name === "name" ? "Name" : "Description (optional)"}
      aria-label={`${name === "name" ? "Name" : "Description"} of ${service.name}`}
      aria-invalid={invalid}
      onInput={(event) => {
        change({ value: event.currentTarget.value });
        setInvalid(false);
      }}
      onBlur={(event) => void save(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          const input = event.currentTarget;
          change({ value: null });
          setInvalid(false);
          input.value = saved;
          input.blur();
        }
      }}
    />
  );
}

/** Drag to reorder: pointer events, so a mouse, touch and pen; or the arrow keys. */
function ServiceList(props: { services: Row[]; load: () => Promise<void> }) {
  const { services, load } = props;
  const [order, setOrder] = useState<string[] | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [status, setStatus] = useState({ text: "", isError: false });
  const list = useRef<HTMLOListElement>(null);
  const focusHandle = useRef<string>(undefined);
  const saves = useRef(Promise.resolve());

  const byId = new Map(services.map((s) => [s.id, s]));
  const serverIds = services.map((s) => s.id);
  // A service added or deleted meanwhile: the server's order again.
  const valid = order?.length === serverIds.length && order.every((id) => byId.has(id));
  const ids = valid ? order : serverIds;
  const rows = ids.flatMap((id) => byId.get(id) ?? []);
  const latest = useRef(ids);
  latest.current = ids;

  const say = (text: string, isError = false) => {
    setStatus({ text, isError });
  };
  useEffect(() => {
    if (!status.text || status.isError) return;
    const timer = setTimeout(() => {
      say("");
    }, 2500);
    return () => {
      clearTimeout(timer);
    };
  }, [status]);

  // Moving a row in the page takes the focus off its handle.
  useLayoutEffect(() => {
    if (!focusHandle.current) return;
    const row = `[data-id="${focusHandle.current}"] .drag-handle`;
    list.current?.querySelector<HTMLElement>(row)?.focus();
    focusHandle.current = undefined;
  });

  // Saves run one after another, so quick moves can't arrive out of order.
  const save = (next: string[], moved: string) => {
    const at = `${String(next.indexOf(moved) + 1)} of ${String(next.length)}`;
    say(`${byId.get(moved)?.name ?? "Service"} moved to position ${at}.`);
    saves.current = saves.current.then(async () => {
      try {
        await request("PUT", "/services/order", { ids: next });
      } catch (err) {
        setOrder(null);
        say(messageOf(err), true);
      }
      await load();
    });
  };

  const startDrag = (event: PointerEvent, id: string) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const before = latest.current.join();
    setDragging(id);
    const move = (e: PointerEvent) => {
      const rest = latest.current.filter((x) => x !== id);
      // Before the first other row whose middle is below the pointer.
      const next = rest.findIndex((x) => {
        const box = list.current?.querySelector(`[data-id="${x}"]`)?.getBoundingClientRect();
        return box !== undefined && e.clientY < box.top + box.height / 2;
      });
      rest.splice(next === -1 ? rest.length : next, 0, id);
      if (rest.join() === latest.current.join()) return;
      latest.current = rest;
      setOrder(rest);
    };
    const end = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", end);
      removeEventListener("pointercancel", end);
      setDragging(null);
      if (latest.current.join() !== before) save(latest.current, id);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);
  };

  const onKeyDown = (event: KeyboardEvent, id: string) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (by === undefined) return;
    event.preventDefault();
    const next = [...latest.current];
    const from = next.indexOf(id);
    const to = from + by;
    if (to < 0 || to >= next.length) return;
    next.splice(from, 1);
    next.splice(to, 0, id);
    latest.current = next;
    focusHandle.current = id;
    setOrder(next);
    save(next, id);
  };

  return (
    <>
      <ol class="card sortable" ref={list}>
        {rows.map((s) => (
          <li key={s.id} data-id={s.id} class={dragging === s.id ? "dragging" : undefined}>
            <button
              type="button"
              class="drag-handle"
              aria-label={`Reorder ${s.name}`}
              aria-describedby="sort-hint"
              title="Drag to reorder"
              onPointerDown={(event) => {
                startDrag(event, s.id);
              }}
              onKeyDown={(event) => {
                onKeyDown(event, s.id);
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                {[9, 15].map((x) =>
                  [6, 12, 18].map((y) => (
                    <circle key={`${String(x)} ${String(y)}`} cx={x} cy={y} r="1.6" />
                  )),
                )}
              </svg>
            </button>
            <span class="service-fields">
              <InlineField service={s} name="name" onSaved={load} onStatus={say} />
              <InlineField service={s} name="description" onSaved={load} onStatus={say} />
            </span>
            <StatusBadge status={s.status} live={s.status !== "operational"} />
            <ActionButton
              class="danger"
              data-action="delete"
              label={`Delete ${s.name}`}
              busyLabel="Deleting…"
              question={{
                title: `Delete ${s.name}?`,
                text: "It disappears from the status page. Services that incidents refer to can't be deleted.",
                action: "Delete",
                danger: true,
              }}
              action={async () => {
                await request("DELETE", `/services/${s.id}`);
                await load();
                toast("Service deleted.");
              }}
            >
              Delete
            </ActionButton>
          </li>
        ))}
      </ol>
      <p
        class={status.isError ? "save-status error" : "save-status"}
        data-save-status
        role="status"
      >
        {status.text}
      </p>
    </>
  );
}

function AddService(props: { onDone: () => Promise<void> }) {
  const [draft, change] = useDraft({ name: "", description: "" });
  const [tried, setTried] = useState(false);
  const { busy, error, run } = useAction();
  const input = useRef<HTMLInputElement>(null);
  const { name, description } = draft.current;
  const invalid = tried && !name.trim();
  useUnsaved(name !== "" || description !== "");
  const submit = async () => {
    await run(async () => {
      await request("POST", "/services", draft.current);
      await props.onDone();
      change({ name: "", description: "" });
      setTried(false);
      toast("Service added.");
    });
    // Ready for the next one (or to try again), once the field is enabled again.
    requestAnimationFrame(() => input.current?.focus());
  };
  return (
    <form
      class="card form-card"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setTried(true);
        if (draft.current.name.trim()) void submit();
        else input.current?.focus();
      }}
    >
      <fieldset class="plain add-service" disabled={busy}>
        <input
          ref={input}
          name="name"
          maxLength={100}
          placeholder="Name"
          aria-label="Name"
          aria-invalid={invalid}
          aria-describedby="add-service-error"
          value={name}
          onInput={(event) => {
            change({ name: event.currentTarget.value });
          }}
        />
        <input
          name="description"
          maxLength={500}
          placeholder="Description (optional)"
          aria-label="Description"
          value={description}
          onInput={(event) => {
            change({ description: event.currentTarget.value });
          }}
        />
        <Button type="submit" busy={busy} busyLabel="Adding…">
          Add service
        </Button>
        <FieldError id="add-service-error" text={invalid && "Enter a name."} />
      </fieldset>
      <ErrorText text={error} />
    </form>
  );
}

export function ServicesPage(props: { siteName: string }) {
  const { data, error, load } = useView<ServicesView>("services");
  if (!data) return <Loading error={error} />;
  return (
    <Page title="Services" siteName={props.siteName}>
      {data.services.length > 0 ? (
        <>
          <p class="hint" id="sort-hint">
            Drag a service by its handle to reorder (or focus the handle and use the arrow keys).
            Names and descriptions are saved when you leave the field.
          </p>
          <ServiceList services={data.services} load={load} />
        </>
      ) : (
        <p class="hint">
          Services are what your status page is about: a website, an API, email. Add the first one.
        </p>
      )}
      <h2>Add a service</h2>
      <AddService onDone={load} />
    </Page>
  );
}
