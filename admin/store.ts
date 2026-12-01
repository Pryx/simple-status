import { useEffect, useState } from "preact/hooks";

/** A value shared by the whole app; components using it render again when it changes. */
export interface Store<T> {
  get(): T;
  set(value: T): void;
  subscribe(listener: () => void): () => void;
}

export function store<T>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function useStore<T>(s: Store<T>): T {
  const [, render] = useState({});
  useEffect(
    () =>
      s.subscribe(() => {
        render({});
      }),
    [s],
  );
  return s.get();
}

/**
 * A draft: state whose latest value event handlers can read and change straight away
 * (a blur or a submit can follow a change before the component has rendered again).
 */
export function useDraft<T extends object>(initial: T) {
  const [draft] = useState(() => ({ current: initial }));
  const [, render] = useState({});
  const change = (patch: Partial<T>) => {
    draft.current = { ...draft.current, ...patch };
    render({});
  };
  return [draft, change] as const;
}
