import { useCallback, useEffect, useRef, useState } from 'react';

interface HistoryOptions {
  maxEntries?: number;
  /** Minimum ms between consecutive rapid slider updates before pushing a separate undo step */
  coalesceMs?: number;
}

/**
 * Lightweight Undo / Redo state hook with automatic rapid-drag coalescing
 * so moving a range slider pushes one clean undo step instead of 40 micro-steps.
 */
export function useHistoryState<T>(
  initial: T | (() => T),
  options: HistoryOptions = {}
) {
  const maxEntries = options.maxEntries ?? 30;
  const coalesceMs = options.coalesceMs ?? 450;

  const [state, setState] = useState<T>(initial);
  const pastRef = useRef<T[]>([]);
  const futureRef = useRef<T[]>([]);
  const lastPushAtRef = useRef<number>(0);
  const [, bumpMeta] = useState(0);

  const setWithHistory = useCallback(
    (updater: T | ((prev: T) => T)) => {
      setState((prev) => {
        const next =
          typeof updater === 'function' ? (updater as (p: T) => T)(prev) : updater;
        if (Object.is(prev, next)) return prev;

        const now = Date.now();
        if (now - lastPushAtRef.current >= coalesceMs || pastRef.current.length === 0) {
          pastRef.current = [...pastRef.current.slice(-(maxEntries - 1)), prev];
        }
        lastPushAtRef.current = now;
        futureRef.current = [];
        return next;
      });
      bumpMeta((v) => v + 1);
    },
    [coalesceMs, maxEntries]
  );

  const replaceWithoutHistory = useCallback((updater: T | ((prev: T) => T)) => {
    setState(updater);
  }, []);

  const undo = useCallback(() => {
    if (pastRef.current.length === 0) return;
    const previous = pastRef.current[pastRef.current.length - 1];
    pastRef.current = pastRef.current.slice(0, -1);
    setState((current) => {
      futureRef.current = [current, ...futureRef.current.slice(0, maxEntries - 1)];
      return previous;
    });
    lastPushAtRef.current = 0;
    bumpMeta((v) => v + 1);
  }, [maxEntries]);

  const redo = useCallback(() => {
    if (futureRef.current.length === 0) return;
    const next = futureRef.current[0];
    futureRef.current = futureRef.current.slice(1);
    setState((current) => {
      pastRef.current = [...pastRef.current.slice(-(maxEntries - 1)), current];
      return next;
    });
    lastPushAtRef.current = 0;
    bumpMeta((v) => v + 1);
  }, [maxEntries]);

  const clearHistory = useCallback(() => {
    pastRef.current = [];
    futureRef.current = [];
    lastPushAtRef.current = 0;
    bumpMeta((v) => v + 1);
  }, []);

  const reset = useCallback((next: T | ((prev: T) => T)) => {
    pastRef.current = [];
    futureRef.current = [];
    lastPushAtRef.current = 0;
    setState(next);
    bumpMeta((v) => v + 1);
  }, []);

  return {
    value: state,
    set: setWithHistory,
    replaceSilent: replaceWithoutHistory,
    reset,
    undo,
    redo,
    clearHistory,
    canUndo: pastRef.current.length > 0,
    canRedo: futureRef.current.length > 0,
    undoCount: pastRef.current.length,
    redoCount: futureRef.current.length,
  };
}

/**
 * Registers Ctrl+Z / Cmd+Z (undo) and Ctrl+Shift+Z / Ctrl+Y (redo) scoped to a visible container ref.
 * Safe with persistent CSS `hidden` tabs (`containerRef.current.offsetParent !== null`).
 */
export function useScopedUndoRedoShortcuts(
  containerRef: { current: HTMLElement | null },
  undo: () => void,
  redo: () => void,
  canUndo: boolean,
  canRedo: boolean
) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (!containerRef.current || containerRef.current.offsetParent === null) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey && canUndo) {
        e.preventDefault();
        undo();
      } else if (((key === 'z' && e.shiftKey) || key === 'y') && canRedo) {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [containerRef, undo, redo, canUndo, canRedo]);
}
