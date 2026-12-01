// Admin pages: submit forms as JSON to the admin API, the action buttons, inline
// editing, drag-and-drop ordering of services, and the Markdown editor.
// Inputs of type datetime-local are in the admin's local time; the API gets UTC.

// The page's language (SITE_LANG), not the browser's: the text around isn't translated.
const lang = document.documentElement.lang || "en";
const absolute = new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" });

// The page's content: replaced as a whole by refresh(). What's set up per element is in
// functions in `setups`, run on load and again on the new content.
const main = document.querySelector("main");
const setups = [];
const enhance = () => {
  for (const setup of setups) setup();
};

setups.push(() => {
  for (const el of main.querySelectorAll("time[datetime]")) {
    el.textContent = absolute.format(new Date(el.dateTime));
  }
});

function toLocalInputValue(iso) {
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

setups.push(() => {
  for (const input of main.querySelectorAll("input[data-utc]")) {
    // As the default too, so an unchanged time isn't sent (and rounded to the minute).
    if (input.dataset.utc) input.defaultValue = input.value = toLocalInputValue(input.dataset.utc);
  }
});

// Fields marked data-maintenance-only are shown (and sent) only while the impact is
// maintenance. Disabled fields are left out of the request, so the stored value stays.
setups.push(() => {
  for (const form of main.querySelectorAll("form")) {
    const fields = form.querySelectorAll("[data-maintenance-only]");
    if (fields.length === 0) continue;
    const sync = () => {
      const maintenance = form.querySelector("input[name=impact]:checked")?.value === "maintenance";
      for (const field of fields) {
        field.hidden = !maintenance;
        for (const input of field.querySelectorAll("input")) input.disabled = !maintenance;
      }
    };
    form.addEventListener("change", (event) => {
      if (event.target.name === "impact") sync();
    });
    sync();
  }
});

// A maintenance window is at least 15 minutes: an end that's empty or too soon moves to
// 15 minutes after the start; a longer window is left alone. Applied on leaving a field
// (not on every keystroke, when a half-typed date is already a date) and before Enter
// submits. Stored times that weren't edited, and maintenance that has ended (it may have
// ended early), stay as they are.
const MIN_WINDOW = 15 * 60_000;
setups.push(() => {
  for (const end of main.querySelectorAll("[data-maintenance-only] input[name=ends_at]")) {
    const form = end.form;
    const start = form.elements.namedItem("starts_at");
    const ended = end.dataset.utc && new Date(end.dataset.utc) <= new Date();
    const sync = () => {
      if (end.disabled || ended) return;
      if (start.value === start.defaultValue && end.value === end.defaultValue) return;
      if (!start.value && !end.value) return;
      // An empty start isn't sent: it means the stored time, or now (up to the full minute).
      const from = start.value || start.defaultValue;
      const begins = from ? new Date(from).getTime() : Math.ceil(Date.now() / 60_000) * 60_000;
      const earliest = begins + MIN_WINDOW;
      if (!end.value || new Date(end.value).getTime() < earliest)
        end.value = toLocalInputValue(earliest);
    };
    for (const input of [start, end]) {
      input.addEventListener("blur", sync);
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") sync();
      });
    }
    form.addEventListener("change", (event) => {
      if (event.target.name === "impact") sync();
    });
  }
});

function formToJson(form) {
  const data = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === "checkbox") {
      data[el.name] ??= [];
      if (el.checked) data[el.name].push(el.value);
    } else if (el.type === "radio") {
      if (el.checked) data[el.name] = el.value;
    } else if (el.type === "datetime-local") {
      // Left out when empty (a new incident starts now) or unchanged (the server keeps
      // the stored time, which has seconds the input can't show).
      if (el.value && el.value !== el.defaultValue)
        data[el.name] = new Date(el.value).toISOString();
    } else {
      data[el.name] = el.value;
    }
  }
  return data;
}

/** Requests that are running: refresh() waits for them, so it doesn't show old data. */
const pending = new Set();

/** Sends a request to the admin API. Returns an error message, or null on success. */
async function send(method, url, body) {
  const request = sendRequest(method, url, body);
  pending.add(request);
  try {
    return await request;
  } finally {
    pending.delete(request);
  }
}

async function sendRequest(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
    });
  } catch {
    return "The request failed. Your session may have expired: reload the page and try again.";
  }
  if (res.ok) return null;
  try {
    const problem = await res.json();
    const lines = [problem.detail ?? problem.title];
    for (const e of problem.errors ?? [])
      lines.push(e.path ? `${e.path}: ${e.message}` : e.message);
    return lines.join("\n");
  } catch {
    return `${res.status} ${res.statusText}`;
  }
}

function showError(message, scope) {
  const output = scope?.querySelector(".error");
  if (output) {
    output.textContent = message;
    output.hidden = false;
  } else {
    alert(message);
  }
}

// Feedback: the button shows a loader (and tells screen readers what it's doing, from
// data-busy) until the next page is there, which then confirms what was done (data-done)
// in a toast.

/** Shows the button as busy. Returns a function that puts it back. */
function busy(button, label) {
  const before = button.getAttribute("aria-label");
  button.disabled = true;
  button.classList.add("busy");
  button.setAttribute("aria-busy", "true");
  if (label) button.setAttribute("aria-label", label);
  return () => {
    button.disabled = false;
    button.classList.remove("busy");
    button.removeAttribute("aria-busy");
    if (before === null) button.removeAttribute("aria-label");
    else button.setAttribute("aria-label", before);
  };
}

const TOAST_KEY = "toast";
const toast = document.querySelector("[data-toast]");
let toastTimers = [];

function showToast(message) {
  if (!message || !toast) return;
  for (const timer of toastTimers) clearTimeout(timer);
  toast.textContent = "";
  // A moment later: screen readers announce changes, not what's there from the start.
  toastTimers = [
    setTimeout(() => (toast.textContent = message), 100),
    setTimeout(() => (toast.textContent = ""), 5000),
  ];
}

try {
  showToast(sessionStorage.getItem(TOAST_KEY));
  sessionStorage.removeItem(TOAST_KEY);
} catch {
  // Storage is blocked: no toast.
}

// Refreshing without a page load: fetches this page again and swaps in its content.

/** The forms just sent: what's typed in them is done with, so it isn't carried over. */
const sent = new Set();
/** What the admin pages showed when this content was fetched (see the check below). */
let loadedVersion;

const isChoice = (el) => el.type === "checkbox" || el.type === "radio";
const isDirty = (el) =>
  isChoice(el) ? el.checked !== el.defaultChecked : el.value !== el.defaultValue;

async function fetchVersion() {
  const res = await fetch(main.dataset.versionUrl, { redirect: "error" });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()).version;
}

async function fetchMain() {
  const res = await fetch(location.href, { headers: { Accept: "text/html" }, redirect: "error" });
  if (!res.ok) throw new Error(String(res.status));
  const page = new DOMParser().parseFromString(await res.text(), "text/html");
  const content = page.querySelector("main[data-version-url]");
  if (!content) throw new Error("Not an admin page");
  return content;
}

/** Finds an element's counterpart after the content is replaced. */
function counterpart(el) {
  const key = (e) =>
    [
      e.tagName,
      e.closest("form")?.dataset.api,
      e.closest("[data-id]")?.dataset.id,
      e.dataset.api,
      e.dataset.patch,
      e.getAttribute("href"),
      e.name,
      isChoice(e) ? e.value : e.className,
    ].join("|");
  const wanted = key(el);
  return () => [...main.querySelectorAll(el.tagName)].find((e) => key(e) === wanted);
}

/** What's typed, chosen or reported in the forms, to be put back with the result. */
function keepDrafts() {
  const restore = [];
  for (const form of main.querySelectorAll("form[data-api]")) {
    if (sent.has(form.dataset.api)) continue;
    const error = form.querySelector(".error");
    if (error && !error.hidden) {
      const find = counterpart(form);
      const text = error.textContent;
      restore.push(() => {
        const target = find();
        if (target) showError(text, target);
      });
    }
    for (const el of form.querySelectorAll("input, textarea")) {
      if (!isDirty(el)) continue;
      const find = counterpart(el);
      const { value, checked } = el;
      restore.push(() => {
        const target = find();
        if (!target) return;
        if (isChoice(target)) target.checked = checked;
        else target.value = value;
        target.form.classList.remove("collapsed");
        target.dispatchEvent(new Event("input", { bubbles: true }));
        target.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
  }
  const active = document.activeElement;
  if (main.contains(active) && !sent.has(active.closest("form")?.dataset.api)) {
    const find = counterpart(active);
    const { selectionStart, selectionEnd } = active;
    restore.push(() => {
      const target = find();
      target?.focus({ preventScroll: true });
      if (target?.matches("textarea")) target.setSelectionRange(selectionStart, selectionEnd);
    });
  }
  return () => {
    for (const step of restore) step();
  };
}

async function refresh() {
  let version;
  let content;
  do {
    // An inline field is saved on leaving it: do that first.
    if (document.activeElement?.matches("input[data-patch]")) document.activeElement.blur();
    while (pending.size > 0 || main.querySelector(".dragging")) {
      await Promise.allSettled(pending);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    // The version first: a change in between then means one refresh more, not one missed.
    version = await fetchVersion();
    content = await fetchMain();
  } while (
    pending.size > 0 ||
    main.querySelector(".dragging") ||
    document.activeElement?.matches("input[data-patch]")
  );
  const restoreDrafts = keepDrafts();
  main.replaceChildren(...content.childNodes);
  document.title = `${main.querySelector("h1").textContent} · ${document.title.split(" · ").at(-1)}`;
  loadedVersion = version;
  enhance();
  restoreDrafts();
}

/**
 * After a request that succeeded: shows the result in place if it's on this page, or goes
 * to the page it's on (also if refreshing fails, e.g. because the session expired).
 */
async function finish(redirect, done, api) {
  if (new URL(redirect, location.href).pathname === location.pathname) {
    sent.add(api);
    try {
      await refresh();
      showToast(done);
      // The button that had the focus is gone. Ready for the next service, or at the top.
      if (document.activeElement === document.body) {
        const heading = main.querySelector("h1");
        heading.tabIndex = -1;
        const next = main.querySelector("form.add-service input") ?? heading;
        next.focus({ preventScroll: true });
      }
      return;
    } catch {
      // Load the page instead.
    } finally {
      sent.delete(api);
    }
  }
  try {
    if (done) sessionStorage.setItem(TOAST_KEY, done);
  } catch {
    // Storage is blocked: no toast.
  }
  location.assign(redirect);
}

// Coming back with the Back button can restore the page as it was left: still busy.
window.addEventListener("pageshow", (event) => {
  if (event.persisted && document.querySelector("button.busy")) location.reload();
});

// Groups of checkboxes with data-require-one need at least one checked. Marked invalid on
// submitting, or on unchecking the last one; cleared as soon as one is checked.
function checkGroup(group) {
  const valid = group.querySelector("input:checked") !== null;
  group.classList.toggle("invalid", !valid);
  group.querySelector(".field-error").hidden = valid;
  for (const input of group.querySelectorAll("input")) {
    if (valid) input.removeAttribute("aria-invalid");
    else input.setAttribute("aria-invalid", "true");
  }
  return valid;
}

/** Checks a form's groups, and moves to the first invalid one. */
function checkGroups(form) {
  const groups = [...form.querySelectorAll("[data-require-one]")];
  const invalid = groups.filter((group) => !checkGroup(group))[0];
  if (!invalid) return true;
  invalid.scrollIntoView({ block: "center" });
  invalid.querySelector("input")?.focus({ preventScroll: true });
  return false;
}

// Text that can't be blank: required inputs (the browser accepts spaces), and the message
// of an update unless it's "Ended" (data-required-unless: a status). Marked invalid on
// submitting; cleared as soon as it's filled in, or no longer needed.
const REQUIRED_TEXT = "input[required]:not([type]), textarea[data-required-unless]";

function checkField(field) {
  const unless = field.dataset.requiredUnless;
  const status = field.form.querySelector("input[name=status]:checked")?.value;
  const valid = field.value.trim() !== "" || (unless !== undefined && status === unless);
  let output = field.fieldError;
  if (!valid && !output) {
    output = document.createElement("span");
    output.className = "field-error";
    output.id = `field-error-${document.querySelectorAll(".field-error").length}`;
    output.setAttribute("role", "alert");
    (field.closest(".md-editor") ?? field).after(output);
    field.fieldError = output;
  }
  if (!output) return true; // Never was invalid.
  // The text is set last, so that it's announced; emptied, so the next time is too.
  output.hidden = valid;
  output.textContent = valid ? "" : field.dataset.blank;
  if (valid) {
    field.removeAttribute("aria-invalid");
    field.removeAttribute("aria-describedby");
  } else {
    field.setAttribute("aria-invalid", "true");
    field.setAttribute("aria-describedby", output.id);
  }
  return valid;
}

/** Checks a form's text fields, and moves to the first invalid one. */
function checkFields(form) {
  const invalid = [...form.querySelectorAll(REQUIRED_TEXT)].filter((f) => !checkField(f))[0];
  invalid?.focus();
  return !invalid;
}

setups.push(() => {
  for (const form of main.querySelectorAll("form[data-api]")) {
    // Also on choosing another status. Only fields already marked: not while first typing.
    const recheck = () => {
      for (const field of form.querySelectorAll("[aria-invalid=true]")) {
        if (field.matches(REQUIRED_TEXT)) checkField(field);
      }
    };
    form.addEventListener("input", recheck);
    form.addEventListener("change", recheck);
  }

  for (const group of main.querySelectorAll("[data-require-one]")) {
    group.addEventListener("change", () => checkGroup(group));
  }

  for (const form of main.querySelectorAll("form[data-api]")) {
    // Ctrl+Enter (⌘+Enter) in a text box submits, as in most comment boxes.
    form.addEventListener("keydown", (event) => {
      if (
        event.key === "Enter" &&
        (event.ctrlKey || event.metaKey) &&
        event.target.matches("textarea")
      ) {
        event.preventDefault();
        form.requestSubmit();
      }
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = form.querySelector("button[type=submit]");
      if (button.disabled) return; // Already sending (Ctrl+Enter again).
      const output = form.querySelector(".error");
      if (output) output.hidden = true;
      // Both, to mark everything at once; the text comes first on the page, so it's focused.
      const groupsValid = checkGroups(form);
      if (!checkFields(form) || !groupsValid) return;
      const data = formToJson(form);
      const reset = busy(button, form.dataset.busy);
      form.inert = true; // What's typed from here on would be lost.
      const { method, api, redirect, done } = form.dataset;
      const error = await send(method, api, data);
      if (!error) return finish(redirect, done, api);
      form.inert = false;
      reset();
      showError(error, form);
    });
  }

  for (const button of main.querySelectorAll("button[data-action]")) {
    button.addEventListener("click", async () => {
      if (button.dataset.confirm && !confirm(button.dataset.confirm)) return;
      const isDelete = button.dataset.action === "delete";
      const reset = busy(button, isDelete ? "Deleting…" : "Working…");
      const error = isDelete
        ? await send("DELETE", button.dataset.api)
        : await send("POST", button.dataset.api, {});
      if (!error) return finish(button.dataset.redirect, isDelete ? "Deleted." : "Done.");
      reset();
      showError(error, button.closest("form"));
    });
  }
});

// Inline editing: fields with data-patch are saved when they change.

let statusTimer;
function announce(message, isError = false) {
  const saveStatus = main.querySelector("[data-save-status]");
  if (!saveStatus) return;
  clearTimeout(statusTimer);
  saveStatus.textContent = message;
  saveStatus.classList.toggle("error", isError);
  if (!isError) statusTimer = setTimeout(() => (saveStatus.textContent = ""), 2500);
}

setups.push(() => {
  for (const input of main.querySelectorAll("input[data-patch]")) {
    input.addEventListener("change", async () => {
      const blank = input.required && input.value.trim() === "";
      input.setCustomValidity(blank ? "Enter a name." : "");
      if (!input.reportValidity()) return;
      const error = await send("PATCH", input.dataset.patch, { [input.name]: input.value });
      if (error) {
        announce(error, true);
      } else {
        input.defaultValue = input.value;
        announce("Saved.");
      }
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") input.blur();
      if (event.key === "Escape") {
        input.value = input.defaultValue;
        input.blur();
      }
    });
  }
});

// Drag-and-drop ordering. Uses pointer events, so it works with a mouse, touch and pen;
// the handle also responds to the arrow keys.

setups.push(() => {
  const sortable = main.querySelector("[data-sortable]");
  if (!sortable) return;
  const orderOf = () => [...sortable.children].map((row) => row.dataset.id);
  let saved = orderOf().join();

  // Saves run one after another, so quick moves can't arrive out of order.
  let queue = Promise.resolve();
  const saveOrder = () => (queue = queue.then(saveCurrentOrder));

  async function saveCurrentOrder() {
    const ids = orderOf();
    if (ids.join() === saved) return;
    const error = await send("PUT", sortable.dataset.sortable, { ids });
    if (error) {
      announce(error, true);
    } else {
      saved = ids.join();
      if (!moved) announce("Order saved.");
    }
  }

  // Says where a row went, for screen readers (and as confirmation for everyone).
  let moved = false;
  function announceMove(row) {
    const rows = [...sortable.children];
    const name = row.querySelector("input[name=name]")?.value ?? "Service";
    announce(`${name} moved to position ${rows.indexOf(row) + 1} of ${rows.length}.`);
    moved = true;
    clearTimeout(announceMove.timer);
    announceMove.timer = setTimeout(() => (moved = false), 1000);
  }

  let dragged = null;

  sortable.addEventListener("pointerdown", (event) => {
    const handle = event.target.closest(".drag-handle");
    if (!handle || event.button !== 0) return;
    dragged = handle.closest("li");
    dragged.classList.add("dragging");
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  });

  sortable.addEventListener("pointermove", (event) => {
    if (!dragged) return;
    // Put the row before the first other row whose middle is below the pointer.
    const before = [...sortable.children].find((row) => {
      if (row === dragged) return false;
      const box = row.getBoundingClientRect();
      return event.clientY < box.top + box.height / 2;
    });
    if (before !== dragged.nextElementSibling) sortable.insertBefore(dragged, before ?? null);
  });

  function drop() {
    if (!dragged) return;
    dragged.classList.remove("dragging");
    announceMove(dragged);
    dragged = null;
    saveOrder();
  }
  sortable.addEventListener("pointerup", drop);
  sortable.addEventListener("pointercancel", drop);

  sortable.addEventListener("keydown", (event) => {
    const handle = event.target.closest(".drag-handle");
    if (!handle || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    const row = handle.closest("li");
    if (event.key === "ArrowUp" && row.previousElementSibling) {
      sortable.insertBefore(row, row.previousElementSibling);
    } else if (event.key === "ArrowDown" && row.nextElementSibling) {
      sortable.insertBefore(row.nextElementSibling, row);
    }
    handle.focus();
    announceMove(row);
    saveOrder();
  });
});

// Markdown editor: a small toolbar, keyboard shortcuts and a Write / Preview switch
// on textareas with data-markdown (the preview endpoint). The preview is rendered by
// the server, exactly as the public page will show it.

const TOOLS = [
  { label: "Bold", text: "B", key: "b", apply: (t) => wrap(t, "**", "**", "bold text") },
  { label: "Italic", text: "I", key: "i", apply: (t) => wrap(t, "_", "_", "italic text") },
  { label: "Link", text: "Link", key: "k", apply: (t) => link(t) },
  { label: "Code", text: "</>", apply: (t) => wrap(t, "`", "`", "code") },
  { label: "Bulleted list", text: "•", apply: (t) => prefixLines(t, () => "- ") },
  { label: "Numbered list", text: "1.", apply: (t) => prefixLines(t, (n) => `${n + 1}. `) },
];

/** Replaces the selection, keeping the browser's undo history where it can. */
function insert(textarea, text, selectFrom, selectTo) {
  const start = textarea.selectionStart;
  textarea.focus();
  if (!document.execCommand?.("insertText", false, text)) {
    textarea.setRangeText(text, start, textarea.selectionEnd, "end");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }
  textarea.setSelectionRange(start + selectFrom, start + selectTo);
}

function selection(textarea) {
  return textarea.value.slice(textarea.selectionStart, textarea.selectionEnd);
}

function wrap(textarea, before, after, placeholder) {
  const text = selection(textarea) || placeholder;
  insert(textarea, before + text + after, before.length, before.length + text.length);
}

function link(textarea) {
  const text = selection(textarea) || "link text";
  insert(textarea, `[${text}](https://)`, text.length + 3, text.length + 11);
}

function prefixLines(textarea, prefix) {
  // Extend the selection to whole lines.
  const value = textarea.value;
  const start = value.lastIndexOf("\n", textarea.selectionStart - 1) + 1;
  let end = value.indexOf("\n", textarea.selectionEnd);
  if (end === -1) end = value.length;
  textarea.setSelectionRange(start, end);
  const lines = value.slice(start, end).split("\n");
  const text = lines.map((line, n) => prefix(n) + line).join("\n");
  insert(textarea, text, text.length, text.length);
}

function autosize(textarea) {
  textarea.style.height = "auto";
  textarea.style.height = `${textarea.scrollHeight + 2}px`;
}

setups.push(() => {
  for (const textarea of main.querySelectorAll("textarea[data-markdown]")) {
    const toolbar = document.createElement("div");
    toolbar.className = "md-toolbar";
    toolbar.setAttribute("role", "toolbar");
    toolbar.setAttribute("aria-label", "Formatting");

    for (const tool of TOOLS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "md-tool";
      button.textContent = tool.text;
      button.title = tool.key ? `${tool.label} (Ctrl+${tool.key.toUpperCase()})` : tool.label;
      button.setAttribute("aria-label", tool.label);
      button.addEventListener("click", () => tool.apply(textarea));
      toolbar.append(button);
    }

    const tabs = document.createElement("span");
    tabs.className = "md-tabs";
    const write = document.createElement("button");
    const preview = document.createElement("button");
    for (const [button, text] of [
      [write, "Write"],
      [preview, "Preview"],
    ]) {
      button.type = "button";
      button.textContent = text;
      tabs.append(button);
    }
    write.setAttribute("aria-pressed", "true");
    preview.setAttribute("aria-pressed", "false");
    toolbar.append(tabs);

    const output = document.createElement("div");
    output.className = "md-preview body";
    output.hidden = true;
    output.setAttribute("aria-live", "polite");

    const editor = document.createElement("div");
    editor.className = "md-editor";
    textarea.replaceWith(editor);
    editor.append(toolbar, textarea, output);

    const showPreview = async (on) => {
      write.setAttribute("aria-pressed", String(!on));
      preview.setAttribute("aria-pressed", String(on));
      for (const button of toolbar.querySelectorAll(".md-tool")) button.disabled = on;
      textarea.hidden = on;
      output.hidden = !on;
      if (!on) {
        textarea.focus();
        return;
      }
      if (!textarea.value.trim()) {
        output.replaceChildren(
          Object.assign(document.createElement("p"), {
            className: "empty",
            textContent: "Nothing to preview.",
          }),
        );
        return;
      }
      output.textContent = "Loading preview…";
      try {
        const res = await fetch(textarea.dataset.markdown, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body: textarea.value }),
          redirect: "error",
        });
        if (!res.ok) throw new Error(String(res.status));
        const { html } = await res.json();
        // Rendered by the server's Markdown renderer, which escapes HTML.
        const doc = new DOMParser().parseFromString(html, "text/html");
        output.replaceChildren(...doc.body.childNodes);
      } catch {
        output.textContent = "Couldn't load the preview.";
      }
    };
    write.addEventListener("click", () => showPreview(false));
    preview.addEventListener("click", () => showPreview(true));
    // Back to writing before submitting, so the textarea's value is what's seen.
    textarea.form?.addEventListener("submit", () => showPreview(false), { capture: true });

    textarea.addEventListener("keydown", (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const tool = TOOLS.find((t) => t.key === event.key.toLowerCase());
      if (tool) {
        event.preventDefault();
        tool.apply(textarea);
      }
    });
    textarea.addEventListener("input", () => autosize(textarea));
    autosize(textarea);
  }
});

// Update composer: a one-line box until it's used, like a comment box. It closes again
// when empty and you click or tab outside it, or press Escape. (Not on every focus
// change: clicking a status pill moves focus out of the textarea for a moment.)
function collapse(form) {
  if (!form.querySelector("textarea").value.trim()) form.classList.add("collapsed");
}
document.addEventListener("pointerdown", (event) => {
  for (const form of main.querySelectorAll("form.composer")) {
    if (!form.contains(event.target)) collapse(form);
  }
});

setups.push(() => {
  for (const form of main.querySelectorAll("form.composer")) {
    const textarea = form.querySelector("textarea");
    form.classList.add("collapsed");
    form.addEventListener("focusin", () => {
      if (!form.classList.contains("collapsed")) return;
      form.classList.remove("collapsed");
      autosize(textarea);
    });
    form.addEventListener("focusout", (event) => {
      // Tabbing to something outside the form; a click is handled above.
      if (event.relatedTarget && !form.contains(event.relatedTarget)) collapse(form);
    });
    form.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !textarea.value.trim()) {
        document.activeElement?.blur();
        form.classList.add("collapsed");
      }
    });
  }
});

// Publishing progress on the dashboard: checks every few seconds while pages are queued.
// The bar's fill glides to each new value (CSS transition).
let publishTimer;
setups.push(() => {
  clearInterval(publishTimer);
  const publishStatus = main.querySelector("[data-publish-status]");
  if (!publishStatus || publishStatus.hidden) return;
  const perMinute = Number(publishStatus.dataset.perMinute) || 25;
  const heading = publishStatus.querySelector(".publish-head strong");
  const detail = publishStatus.querySelector(".publish-head .hint");
  const bar = publishStatus.querySelector("[role=progressbar]");
  const fill = bar.querySelector("span");
  const show = (done, total) => {
    bar.setAttribute("aria-valuemax", String(Math.max(total, 1)));
    bar.setAttribute("aria-valuenow", String(done));
    fill.style.width = `${(100 * done) / Math.max(total, 1)}%`;
  };
  const describe = (queued) => {
    const minutes = Math.ceil(queued / perMinute);
    const pages = queued === 1 ? "1 page left" : `${queued} pages left`;
    return `${pages}, about ${minutes === 1 ? "a minute" : `${minutes} minutes`}`;
  };
  show(Number(bar.getAttribute("aria-valuenow")), Number(bar.getAttribute("aria-valuemax")));

  const timer = (publishTimer = setInterval(async () => {
    if (document.hidden) return;
    try {
      const res = await fetch(publishStatus.dataset.publishStatus, { redirect: "error" });
      if (!res.ok) return;
      const { queued, total } = await res.json();
      if (queued === 0) {
        clearInterval(timer);
        show(1, 1);
        heading.textContent = "The public site is up to date";
        detail.textContent = "";
        publishStatus.classList.add("done");
        return;
      }
      show(total - queued, total);
      detail.textContent = describe(queued);
    } catch {
      // Try again next time.
    }
  }, 5000));
});

enhance();

// Keep the page current: check every 15 s (and when the tab is shown again) whether
// anything changed, and refresh if so. While the admin is editing, a notice is shown
// instead, so the page doesn't change under them; it refreshes once they're done.
if (main.dataset.versionUrl) {
  let checking = false;

  const isEditing = () =>
    document.activeElement?.matches("main :is(input, textarea, select)") ||
    main.querySelector(".dragging, button[type=submit]:disabled, button[data-action]:disabled") ||
    [...main.querySelectorAll("input, textarea")].some(isDirty);

  const check = async () => {
    if (document.hidden || checking) return;
    checking = true;
    try {
      const version = await fetchVersion();
      loadedVersion ??= version;
      const changed = version !== loadedVersion;
      const editing = changed && isEditing();
      main.querySelector("[data-stale]").hidden = !editing;
      // If it can't be refreshed (the incident was deleted, say), loading it shows why.
      if (changed && !editing) await refresh().catch(() => location.reload());
    } catch {
      // Offline, or the session expired: try again next time.
    } finally {
      checking = false;
    }
  };
  check(); // What this page shows.
  setInterval(check, 15_000);
  document.addEventListener("visibilitychange", check);
}

// The user menu closes on a click elsewhere, or Escape.
const userMenu = document.querySelector("details.user-menu");
if (userMenu) {
  document.addEventListener("click", (event) => {
    if (!userMenu.contains(event.target)) userMenu.open = false;
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && userMenu.open) {
      userMenu.open = false;
      userMenu.querySelector("summary").focus();
    }
  });
}
