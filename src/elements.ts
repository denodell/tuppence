interface Running {
  el: Element;
  tag: string;
}

const running: Running[] = [];

export function labelFor(el: Element): string {
  const ctor = el.constructor as CustomElementConstructor;
  const registered =
    typeof customElements !== "undefined" && typeof customElements.getName === "function"
      ? customElements.getName(ctor)
      : null;
  return registered ?? el.localName;
}

/** The component whose shadow root the element is in. */
export function hostLabel(el: Element): string | null {
  const root = el.getRootNode();
  return typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot ? labelFor(root.host) : null;
}

/** Runs one of an element's updates or callbacks, so changes it makes to other elements can be traced to it. */
export function runAs<T>(el: Element, tag: string, fn: () => T): T {
  running.push({ el, tag });
  try {
    return fn();
  } finally {
    running.pop();
  }
}

/** The nearest other element whose update or callback is running. */
export function causeOf(el: Element): string | null {
  for (let i = running.length - 1; i >= 0; i--) {
    if (running[i].el !== el) return running[i].tag;
  }
  return null;
}
