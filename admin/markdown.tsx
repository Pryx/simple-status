import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { messageOf, request } from "./api";

/** Replaces the selection, keeping the browser's undo history where it can. */
function insert(textarea: HTMLTextAreaElement, text: string, from: number, to: number) {
  const start = textarea.selectionStart;
  textarea.focus();
  // Deprecated, but the only way to keep undo working.
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  if (!document.execCommand("insertText", false, text)) {
    textarea.setRangeText(text, start, textarea.selectionEnd, "end");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }
  textarea.setSelectionRange(start + from, start + to);
}

const selection = (t: HTMLTextAreaElement) => t.value.slice(t.selectionStart, t.selectionEnd);

const wrap = (mark: string, placeholder: string) => (t: HTMLTextAreaElement) => {
  const text = selection(t) || placeholder;
  insert(t, mark + text + mark, mark.length, mark.length + text.length);
};

function link(t: HTMLTextAreaElement) {
  const text = selection(t) || "link text";
  insert(t, `[${text}](https://)`, text.length + 3, text.length + 11);
}

/** Prefixes each selected line (extending the selection to whole lines). */
const prefixLines = (prefix: (n: number) => string) => (t: HTMLTextAreaElement) => {
  const { value } = t;
  const start = value.lastIndexOf("\n", t.selectionStart - 1) + 1;
  const newline = value.indexOf("\n", t.selectionEnd);
  const end = newline === -1 ? value.length : newline;
  t.setSelectionRange(start, end);
  const lines = value.slice(start, end).split("\n");
  const text = lines.map((line, n) => prefix(n) + line).join("\n");
  insert(t, text, text.length, text.length);
};

const TOOLS = [
  { label: "Bold", text: "B", key: "b", apply: wrap("**", "bold text") },
  { label: "Italic", text: "I", key: "i", apply: wrap("_", "italic text") },
  { label: "Link", text: "Link", key: "k", apply: link },
  { label: "Code", text: "</>", apply: wrap("`", "code") },
  { label: "Bulleted list", text: "•", apply: prefixLines(() => "- ") },
  { label: "Numbered list", text: "1.", apply: prefixLines((n) => `${String(n + 1)}. `) },
];

/**
 * A Markdown textarea with a toolbar, shortcuts and a Write / Preview switch. The preview
 * is rendered by the server, exactly as the public page will show it.
 */
export function MarkdownField(props: {
  name: string;
  label: string;
  value: string;
  onValue: (value: string) => void;
  rows: number;
  maxLength: number;
  placeholder?: string;
  /** Its message's id, when it's invalid. */
  errorId?: string;
}) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [preview, setPreview] = useState(false);
  const [html, setHtml] = useState<string>();
  const invalid = props.errorId !== undefined;

  useLayoutEffect(() => {
    const t = textarea.current;
    if (!t || t.hidden) return;
    t.style.height = "auto";
    t.style.height = `${String(t.scrollHeight + 2)}px`;
  }, [props.value, preview]);

  // Back to writing, to show what's wrong; and once it's been sent.
  useEffect(() => {
    if (invalid || props.value === "") setPreview(false);
  }, [invalid, props.value]);

  const showPreview = async () => {
    setPreview(true);
    setHtml(undefined);
    try {
      const body = props.value;
      setHtml((await request<{ html: string }>("POST", "/preview", { body })).html);
    } catch (err) {
      setHtml(`<p class="empty"></p>`);
      console.error(messageOf(err));
    }
  };
  const write = () => {
    setPreview(false);
    requestAnimationFrame(() => textarea.current?.focus());
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const t = textarea.current;
    if (!t || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    if (event.key === "Enter") {
      event.preventDefault();
      t.form?.requestSubmit();
      return;
    }
    const tool = TOOLS.find((x) => x.key === event.key.toLowerCase());
    if (!tool) return;
    event.preventDefault();
    tool.apply(t);
  };

  return (
    <div class="md-editor">
      <div class="md-toolbar" role="toolbar" aria-label="Formatting">
        {TOOLS.map((tool) => (
          <button
            key={tool.label}
            type="button"
            class="md-tool"
            title={tool.key ? `${tool.label} (Ctrl+${tool.key.toUpperCase()})` : tool.label}
            aria-label={tool.label}
            disabled={preview}
            onClick={() => {
              if (textarea.current) tool.apply(textarea.current);
            }}
          >
            {tool.text}
          </button>
        ))}
        <span class="md-tabs">
          <button type="button" aria-pressed={!preview} onClick={write}>
            Write
          </button>
          <button
            type="button"
            aria-pressed={preview}
            disabled={!preview && !props.value.trim()}
            onClick={() => void showPreview()}
          >
            Preview
          </button>
        </span>
      </div>
      <textarea
        ref={textarea}
        name={props.name}
        rows={props.rows}
        maxLength={props.maxLength}
        placeholder={props.placeholder}
        aria-label={props.label}
        aria-invalid={invalid}
        aria-describedby={props.errorId}
        hidden={preview}
        value={props.value}
        onInput={(event) => {
          props.onValue(event.currentTarget.value);
        }}
        onKeyDown={onKeyDown}
      />
      {preview &&
        (html === undefined ? (
          <div class="md-preview body">Loading preview…</div>
        ) : (
          // Rendered by the server, which escapes HTML.
          <div class="md-preview body" dangerouslySetInnerHTML={{ __html: html }} />
        ))}
    </div>
  );
}
