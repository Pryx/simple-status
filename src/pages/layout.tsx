import { raw } from "hono/html";
import type { Child } from "hono/jsx";
import { type Status, STATUS_LABELS } from "../status";

/**
 * SITE_LANG as a language tag for <html lang>, which the scripts format times in (not the
 * browser's language: the text around them isn't translated). English if it's not valid.
 */
export function langOf(env: { SITE_LANG: string }): string {
  try {
    return Intl.getCanonicalLocales(env.SITE_LANG.trim())[0] ?? "en";
  } catch {
    return "en";
  }
}

export function Layout(props: {
  title: string;
  lang: string;
  siteName: string;
  script: string;
  /** Extra elements for <head>. */
  head?: Child;
  children: Child;
}) {
  return (
    <>
      {raw("<!doctype html>")}
      <html lang={props.lang}>
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          {props.head}
          <title>
            {props.title === props.siteName ? props.title : `${props.title} · ${props.siteName}`}
          </title>
          {/* Not deferred: applies the saved theme before the first paint. */}
          <script src="/static/site.js" />
          <link rel="stylesheet" href="/static/style.css" />
          <script src={props.script} defer />
        </head>
        <body>{props.children}</body>
      </html>
    </>
  );
}

/** Cycles auto → light → dark. CSS shows the icon for the current choice. */
export function ThemeToggle() {
  return (
    <button
      type="button"
      class="theme-toggle"
      data-theme-toggle
      title="Switch theme (auto, light, dark)"
      aria-label="Switch theme"
    >
      <svg class="icon-auto" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2" />
        <path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" />
      </svg>
      <svg class="icon-light" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="4" fill="currentColor" />
        <path
          d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
        />
      </svg>
      <svg class="icon-dark" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" fill="currentColor" />
      </svg>
    </button>
  );
}

/** A UTC time, shown relative and in the viewer's time zone once the script runs. */
export function Time(props: { iso: string }) {
  return <time datetime={props.iso}>{props.iso.slice(0, 16).replace("T", " ")} UTC</time>;
}

/**
 * A status label in its colour. `live` (something going on now) adds a softly pulsing
 * dot, so it's clear at a glance what is happening right now.
 */
export function StatusBadge(props: { status: Status; live?: boolean }) {
  return (
    <span class={`chip impact status-${props.status}${props.live ? " live" : ""}`}>
      {STATUS_LABELS[props.status]}
    </span>
  );
}
