"use client";
/**
 * Undo/redo for the whole project document.
 *
 * This is a plain value stack, not a patch system: each entry is a complete
 * `Project`. That sounds wasteful until you notice every timeline operation
 * already returns a structurally-shared copy — the unchanged clips, assets and
 * LUT buffers are the same objects in every snapshot, so an entry costs a few
 * hundred bytes of fresh spine, not a copy of the edit. In exchange, undo can
 * never drift out of sync with the document, which is the failure mode that
 * makes patch-based undo miserable to debug.
 *
 * The one piece of real logic is coalescing: pushes carrying the same label
 * within 500 ms collapse into one entry, so dragging a slider is a single
 * undo step instead of two hundred.
 */
import { useCallback, useMemo, useState } from "react";

export const COALESCE_MS = 500;

export type History<T> = {
  readonly present: T;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** Labels of the entries behind the present, oldest first. */
  readonly labels: string[];
  /** Commits a new value. Returns it, for chaining. */
  push(next: T, label?: string): T;
  /** Swaps the present without touching the stack — for live drags. */
  replace(next: T): T;
  undo(): T | null;
  redo(): T | null;
  /** Forgets everything and starts again from `value`. */
  reset(value: T): T;
  /** Prevents the next push from coalescing with the last one. */
  seal(): void;
};

type Entry<T> = { value: T; label: string; at: number };

export function createHistory<T>(initial: T, limit = 120): History<T> {
  let past: Entry<T>[] = [];
  let present: Entry<T> = { value: initial, label: "open", at: 0 };
  let future: Entry<T>[] = [];

  const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

  const api: History<T> = {
    get present() {
      return present.value;
    },
    get canUndo() {
      return past.length > 0;
    },
    get canRedo() {
      return future.length > 0;
    },
    get labels() {
      return past.map((e) => e.label);
    },
    push(next, label = "edit") {
      if (Object.is(next, present.value)) return present.value;
      future = [];
      const t = now();
      // Same gesture, still warm: overwrite rather than stack another entry.
      const coalesce = label !== "" && label === present.label && t - present.at < COALESCE_MS;
      if (!coalesce) {
        past.push(present);
        if (past.length > limit) past = past.slice(past.length - limit);
      }
      present = { value: next, label, at: t };
      return next;
    },
    replace(next) {
      present = { value: next, label: present.label, at: present.at };
      return next;
    },
    undo() {
      const prev = past.pop();
      if (!prev) return null;
      future.unshift(present);
      present = { ...prev, at: 0 };
      return present.value;
    },
    redo() {
      const next = future.shift();
      if (!next) return null;
      past.push(present);
      present = { ...next, at: 0 };
      return present.value;
    },
    reset(value) {
      past = [];
      future = [];
      present = { value, label: "reset", at: 0 };
      return value;
    },
    seal() {
      present = { ...present, label: "", at: 0 };
    },
  };
  return api;
}

/* ---------------------------------------------------------------------------
   React binding
--------------------------------------------------------------------------- */

export type UseHistory<T> = {
  state: T;
  /** Commits one undo step. Pass a label so a drag coalesces. */
  set(next: T | ((prev: T) => T), label?: string): void;
  /** Updates without a history entry — for the live part of a drag. */
  replace(next: T | ((prev: T) => T)): void;
  /** Throws away the stack and starts from `next`. */
  reset(next: T): void;
  undo(): void;
  redo(): void;
  /** Ends the current coalescing window, e.g. on pointerup. */
  commit(): void;
  canUndo: boolean;
  canRedo: boolean;
  labels: string[];
};

/** What the component actually renders from; re-read after every change. */
type Snapshot<T> = { state: T; canUndo: boolean; canRedo: boolean; labels: string[] };

function snapshot<T>(h: History<T>): Snapshot<T> {
  return { state: h.present, canUndo: h.canUndo, canRedo: h.canRedo, labels: h.labels };
}

export function useHistory<T>(initial: T, limit = 120): UseHistory<T> {
  // Lazily created once and kept in state rather than a ref, because the
  // render reads `canUndo`/`labels` off it.
  const [history] = useState(() => createHistory(initial, limit));
  const [snap, setSnap] = useState<Snapshot<T>>(() => snapshot(history));

  const resolve = useCallback(
    (next: T | ((prev: T) => T)): T =>
      typeof next === "function" ? (next as (prev: T) => T)(history.present) : next,
    [history],
  );

  const set = useCallback(
    (next: T | ((prev: T) => T), label = "edit") => {
      history.push(resolve(next), label);
      setSnap(snapshot(history));
    },
    [history, resolve],
  );

  const replace = useCallback(
    (next: T | ((prev: T) => T)) => {
      history.replace(resolve(next));
      setSnap(snapshot(history));
    },
    [history, resolve],
  );

  const reset = useCallback(
    (next: T) => {
      history.reset(next);
      setSnap(snapshot(history));
    },
    [history],
  );

  const undo = useCallback(() => {
    if (history.undo() !== null) setSnap(snapshot(history));
  }, [history]);

  const redo = useCallback(() => {
    if (history.redo() !== null) setSnap(snapshot(history));
  }, [history]);

  const commit = useCallback(() => history.seal(), [history]);

  return useMemo(
    () => ({
      state: snap.state,
      set,
      replace,
      reset,
      undo,
      redo,
      commit,
      canUndo: snap.canUndo,
      canRedo: snap.canRedo,
      labels: snap.labels,
    }),
    [snap, set, replace, reset, undo, redo, commit],
  );
}
