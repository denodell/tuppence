import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { serve, findChrome, launch } from "./browser/harness.mjs";

const skip = findChrome() ? false : "no Chrome found; set CHROME_PATH to run browser tests";

const CLICKS = ["v-define", "v-add", "v-attr", "l-one", "l-five", "l-heavy", "l-cascade", "s-cycle", "v-remove"];

async function recordDemo(query) {
  const server = await serve();
  const browser = await launch();
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cept-")), "trace.json");
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${server.origin}/demo/web-components/index.html${query}`, { waitUntil: "networkidle0" });
    await page.tracing.start({ path: file });
    for (const id of CLICKS) {
      await page.click(`#${id}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    await page.tracing.stop();
    assert.deepEqual(errors, [], "page errors");
  } finally {
    await browser.close();
    server.close();
  }

  const { analyzeEvents } = await import("@paulirish/trace_engine/analyze-trace.mjs");
  const { traceEvents } = JSON.parse(fs.readFileSync(file, "utf8"));
  const { parsedTrace } = await analyzeEvents(traceEvents);
  return parsedTrace.data?.ExtensionTraceData ?? parsedTrace.ExtensionTraceData;
}

const clean = (name) => name.replace(/^\u200b/, "");

function summarise(data) {
  const group = data.extensionTrackData.find((g) => g.name === "Web Components · Tuppence");
  assert.ok(group, `no "Web Components · Tuppence" group; got ${data.extensionTrackData.map((g) => g.name)}`);
  return group.entriesByTrack;
}

const props = (entry) => Object.fromEntries(entry.devtoolsObj?.properties ?? []);

for (const [mode, query] of [
  ["auto", ""],
  ["measure", "?strategy=measure"],
  ["timestamp", "?strategy=timestamp"],
]) {
  test(`DevTools draws the React-style tracks (${mode} mode)`, { skip, timeout: 120000 }, async () => {
    const data = await recordDemo(query);
    const tracks = summarise(data);
    assert.deepEqual(Object.keys(tracks).sort(), ["Components", "Scheduler", "Upgrade"]);
    const names = (t) => tracks[t].map((e) => clean(e.name));

    assert.deepEqual(names("Upgrade"), ["demo-card define"]);

    for (const name of [
      "demo-card connected",
      "demo-card attributeChanged",
      "demo-card disconnected",
      "demo-counter",
      "demo-badge",
      "fake-stencil-widget",
    ]) {
      assert.ok(names("Components").includes(name), `Components is missing ${name}`);
    }

    for (const name of ["Event: click", "Render", "Commit", "Cascading Update"]) {
      assert.ok(names("Scheduler").includes(name), `Scheduler is missing ${name}`);
    }

    const cascade = tracks.Scheduler.find((e) => clean(e.name) === "Cascading Update");
    const children = [...data.entryToNode.values()]
      .filter((node) => node.parent?.entry === cascade)
      .map((node) => clean(node.entry.name));
    assert.ok(children.includes("Render"), `Cascading Update contains ${children}`);

    const colors = new Set(Object.values(tracks).flat().map((e) => e.devtoolsObj?.color));
    for (const c of ["warning", "primary-dark", "secondary-dark", "error", "tertiary"]) {
      assert.ok(colors.has(c), `missing color ${c}; got ${[...colors]}`);
    }

    if (mode === "timestamp") {
      const withDetails = Object.values(tracks).flat().filter((e) => e.devtoolsObj?.properties?.length);
      assert.equal(withDetails.length, 0);
      return;
    }

    assert.deepEqual(props(tracks.Upgrade[0]), { "Elements upgraded": "20" });

    const counter = tracks.Components.filter((e) => clean(e.name) === "demo-counter");
    const five = counter.find((e) => props(e)["Changes batched"] === "5");
    assert.ok(five, "a demo-counter render that batched 5 changes");
    assert.deepEqual(five.devtoolsObj.properties, [
      ["Changes batched", "5"],
      ["Changed Props", ""],
      ["-\u00a0count", "1"],
      ["+\u00a0count", "6"],
    ]);

    const badge = tracks.Components.find((e) => clean(e.name) === "demo-badge");
    assert.equal(props(badge)["Triggered by"], "demo-counter");

    assert.deepEqual(props(cascade), {
      "Component name": "demo-counter",
      "Requested during": "updated()",
    });
  });
}

async function recordStacks(run) {
  const server = await serve();
  const browser = await launch();
  let trace;
  try {
    const page = await browser.newPage();
    await page.goto(`${server.origin}/demo/web-components/index.html`, { waitUntil: "networkidle0" });
    await page.tracing.start({
      categories: [
        "-*",
        "devtools.timeline",
        "blink.user_timing",
        "v8.execute",
        "disabled-by-default-devtools.timeline",
        "disabled-by-default-devtools.timeline.stack",
        "disabled-by-default-v8.cpu_profiler",
        "disabled-by-default-v8.inspector",
      ],
    });
    await page.evaluate(run);
    trace = JSON.parse(Buffer.from(await page.tracing.stop()).toString());
  } finally {
    await browser.close();
    server.close();
  }

  const { analyzeEvents } = await import("@paulirish/trace_engine/analyze-trace.mjs");
  const { get } = await import("@paulirish/trace_engine/models/trace/extras/StackTraceForEvent.js");
  const { parsedTrace } = await analyzeEvents(trace.traceEvents);
  const data = parsedTrace.data ?? parsedTrace;
  return (matches) => {
    const bar = summarise(data.ExtensionTraceData).Components.find((e) => matches(clean(e.name), props(e)));
    assert.ok(bar, "a bar for the change");
    const names = [];
    for (let s = get(bar, data); s; s = s.parent) names.push(s.description, ...s.callFrames.map((f) => f.functionName));
    return names;
  };
}

test("the stack shows the code that made the change, even if the element was created while recording", { skip, timeout: 120000 }, async () => {
  const stackOf = await recordStacks(async () => {
    const el = document.createElement("demo-counter");
    document.body.append(el);
    await el.updateComplete;
    await (async function loadCount() {
      await new Promise((r) => setTimeout(r, 20));
      el.count = 41;
    })();
    await el.updateComplete;
  });
  const names = stackOf((name, p) => p["+\u00a0count"] === "41");
  assert.ok(names.includes("Set count"), names.join());
  assert.ok(names.includes("loadCount"), names.join());
});

test("plain elements: the stack shows the code that made the change, even if the render comes later", { skip, timeout: 120000 }, async () => {
  const stackOf = await recordStacks(async () => {
    const { define } = await import("/dist/index.js");
    const work = () => { const end = performance.now() + 1; while (performance.now() < end) {} };
    define("later-el", class extends HTMLElement {
      get items() { return this.value; }
      set items(value) { this.value = value; setTimeout(() => this.render(), 5); }
      render() { work(); }
    });
    define("now-el", class extends HTMLElement {
      set items(value) { this.render(); }
      render() { work(); }
    });
    const [later, now] = ["later-el", "now-el"].map((tag) => document.body.appendChild(document.createElement(tag)));
    later.render();
    now.render();
    await (async function loadItems() {
      await new Promise((r) => setTimeout(r, 20));
      later.items = 1;
      now.items = 1;
    })();
    await new Promise((r) => setTimeout(r, 50));
  });
  for (const tag of ["later-el", "now-el"]) {
    const names = stackOf((name, p) => name === tag && p["+\u00a0items"] === "1");
    assert.ok(names.includes("loadItems"), `${tag}: ${names.join()}`);
  }
});
