import {
  ADDED,
  REMOVED,
  Tracks,
  createTaskHere,
  emit,
  isEnabled,
  isExcluded,
  minDuration,
  now,
  preview,
  propertySettings,
  renderColor,
  withError,
  type ConsoleTask,
  type EmitOptions,
  type Properties,
} from "./emit.js";
import { causeOf, hostLabel, labelFor, runAs } from "./elements.js";
import { groupFor } from "./groups.js";

type Method = (...args: unknown[]) => unknown;
type Changed = Map<string, [old: unknown, value: unknown]>;

export interface Change {
  at: number;
  count: number;
  changed: Changed;
  triggeredBy: string | null;
  task: ConsoleTask | null;
}

const PATCHED = Symbol.for("tuppence.properties");
const UNREADABLE = Symbol("unreadable");

const pending = new WeakMap<Element, Change>();
const rendering = new WeakSet<Element>();

/** Times property setters and render methods on a class and the classes it extends. Returns a function that undoes it. */
export function instrumentProperties(ctor: CustomElementConstructor): () => void {
  const undo: Array<() => void> = [];
  const undoAll = () => undo.forEach((fn) => fn());
  const { properties, renderMethods } = propertySettings();
  // Lit elements have their own adapter.
  if (typeof HTMLElement === "undefined" || "performUpdate" in ctor.prototype) return undoAll;

  let proto = ctor.prototype as object;
  for (; proto instanceof HTMLElement; proto = Object.getPrototypeOf(proto)) {
    const target = proto;
    if (Object.prototype.hasOwnProperty.call(target, PATCHED)) continue;
    const own = Object.getOwnPropertyDescriptors(target) as Record<string, PropertyDescriptor>;
    Object.defineProperty(target, PATCHED, { value: true, configurable: true });
    undo.push(() => Reflect.deleteProperty(target, PATCHED));
    for (const [name, d] of Object.entries(own)) {
      if (!d.configurable) continue;
      let patched: PropertyDescriptor;
      if (d.set && properties) patched = { ...d, set: wrapSetter(name, d.get, d.set) };
      else if (typeof d.value === "function" && renderMethods.includes(name)) patched = { ...d, value: wrapRender(d.value) };
      else continue;
      Object.defineProperty(target, name, patched);
      undo.push(() => Object.defineProperty(target, name, d));
    }
  }
  return undoAll;
}

function read(el: Element, get: (() => unknown) | undefined): unknown {
  try {
    return get ? get.call(el) : UNREADABLE;
  } catch {
    return UNREADABLE;
  }
}

function wrapSetter(name: string, get: (() => unknown) | undefined, set: (value: unknown) => void) {
  return function (this: HTMLElement, value: unknown): void {
    const tag = labelFor(this);
    if (!isEnabled() || isExcluded(tag)) return set.call(this, value);
    const old = read(this, get);
    if (Object.is(old, value)) return set.call(this, value);

    const change = noteChange(this, name, old, value);
    try {
      timed(this, tag, `${tag} set ${name}`, () => set.call(this, value), () =>
        // A render that ran inside the setter has already shown this change. Stencil's setters only schedule one.
        pending.get(this) === change && !isStencil(this)
          ? { task: null, rows: describe(this, change.triggeredBy, 1, new Map([[name, [old, value]]])) }
          : null,
      );
    } catch (error) {
      pending.delete(this);
      throw error;
    }
    if (pending.get(this) !== change) return;

    if (queue && isStencil(this)) {
      if (Object.is(read(this, get), old)) pending.delete(this);
      else if (change.count === 1) queue.push({ el: this, tag, change });
    } else if (!propertySettings().renderMethods.some((method) => method in this)) {
      pending.delete(this);
      return;
    }
    // The render comes later, when this code is no longer on the stack.
    if (!change.triggeredBy && this.isConnected) change.task ??= createTaskHere(`Set ${name}`);
  };
}

function wrapRender(render: Method): Method {
  return function (this: HTMLElement, ...args: unknown[]): unknown {
    const tag = labelFor(this);
    const change = pending.get(this);
    if (!isEnabled() || isExcluded(tag) || (queue && isStencil(this))) return render.apply(this, args);
    pending.delete(this);
    // When a subclass calls its base class's render, the outer one draws the bar.
    if (rendering.has(this)) return render.apply(this, args);

    const triggeredBy = change ? change.triggeredBy : causeOf(this);
    rendering.add(this);
    try {
      return timed(this, tag, tag, () => render.apply(this, args), () => ({
        task: change?.task ?? null,
        rows: describe(this, triggeredBy, change?.count ?? 0, change?.changed ?? null),
      }));
    } finally {
      rendering.delete(this);
    }
  };
}

function noteChange(el: Element, name: string, old: unknown, value: unknown): Change {
  let change = pending.get(el);
  if (!change) {
    change = { at: now(), count: 0, changed: new Map(), triggeredBy: causeOf(el), task: null };
    pending.set(el, change);
  }
  change.count++;
  const earlier = change.changed.get(name);
  change.changed.set(name, [earlier ? earlier[0] : old, value]);
  return change;
}

interface Details {
  task: ConsoleTask | null;
  rows: Properties;
}

function timed<T>(el: HTMLElement, tag: string, label: string, fn: () => T, details: () => Details | null): T {
  const start = now();
  let result: T | undefined;
  let error: unknown;
  let failed = true;
  try {
    result = runAs(el, tag, fn);
    failed = false;
  } catch (e) {
    error = e;
  }
  const end = now();
  if (failed || end - start >= minDuration()) {
    const shown = details();
    if (shown) {
      const options: EmitOptions = {
        track: Tracks.components,
        trackGroup: groupFor(tag, el.constructor),
        color: renderColor(end - start),
        task: shown.task,
        properties: shown.rows,
      };
      emit(label, start, end, failed ? withError(options, error) : options);
    }
  }
  if (failed) throw error;
  return result as T;
}

function describe(el: Element, triggeredBy: string | null, count: number, changed: Changed | null): Properties {
  const rows: Properties = [];
  const parent = count > 0 && !triggeredBy ? hostLabel(el) : null;
  if (triggeredBy) rows.push(["Triggered by", triggeredBy]);
  else if (parent) rows.push(["Parent", parent]);
  if (count > 1) rows.push(["Changes batched", String(count)]);
  if (changed) {
    rows.push(["Changed Props", ""]);
    for (const [name, [old, value]] of changed) {
      rows.push([REMOVED + name, old === UNREADABLE ? "(could not read)" : preview(old)], [ADDED + name, preview(value)]);
    }
  }
  return rows;
}

const isStencil = (el: Element) => "componentOnReady" in el || "__registerHost" in el;

interface Queued {
  el: Element;
  tag: string;
  change: Change;
}

let queue: Queued[] | null = null;

export function queueStencilChanges(on: boolean): void {
  queue = on ? [] : null;
}

const MAX_AGE_MS = 1000;

/**
 * Matches property changes to a round of Stencil renders of one component. Stencil's timings name the
 * component but not the element, so they're only matched, in order, when each render has exactly one change.
 */
export function matchStencilChanges(tag: string, renderStarts: number[]): Array<Details | null> {
  const last = renderStarts[renderStarts.length - 1];
  const changes: Queued[] = [];
  queue = (queue ?? []).filter((q) => {
    if (q.tag !== tag || q.change.at > last) return true;
    if (last - q.change.at < MAX_AGE_MS) changes.push(q);
    if (pending.get(q.el) === q.change) pending.delete(q.el);
    return false;
  });
  const matched = changes.length === renderStarts.length && changes.every((q, i) => q.change.at <= renderStarts[i]);
  return renderStarts.map((_, i) => {
    if (!matched) return null;
    const { el, change } = changes[i];
    return { task: change.task, rows: describe(el, change.triggeredBy, change.count, change.changed) };
  });
}
