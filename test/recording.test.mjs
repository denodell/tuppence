import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { configure, track } from "../dist/index.js";
// Internal pieces, tested directly.
import { recording } from "../dist/emit.js";
import { rerouteMeasures } from "../dist/reroute.js";
import { serve, findChrome, launch } from "./browser/harness.mjs";

const skip = findChrome() ? false : "no Chrome found; set CHROME_PATH to run browser tests";
const NB = "\u00a0";

const barNames = (traceEvents) =>
  traceEvents
    .filter((e) => e.cat === "blink.user_timing" && e.ph === "b" && e.args.detail?.includes('"devtools"'))
    .map((e) => e.name.replace(/^\u200b/, ""));

describe("a real recording, default settings", () => {
  let server, browser, page;

  before(async () => {
    if (skip) return;
    server = await serve();
    browser = await launch();
    page = await browser.newPage();
  });

  after(async () => {
    await browser?.close();
    server?.close();
  });

  const url = () => `${server.origin}/test/browser/recording.html?real`;
  const stop = async () => barNames(JSON.parse(Buffer.from(await page.tracing.stop()).toString()).traceEvents);

  // If this fails on a new Chrome, recording() can no longer tell that a recording is running.
  test("nothing is drawn or compared until a recording starts, and again after it stops", { skip, timeout: 60000 }, async () => {
    const counts = () => page.evaluate(() => [window.drawn, window.rowReads]);
    await page.goto(url());
    await page.waitForFunction("window.ready");
    await page.evaluate("update()");
    assert.deepEqual(await counts(), [0, 0], "before");

    await page.tracing.start();
    await new Promise((r) => setTimeout(r, 50));
    await page.evaluate("update()");
    const bars = await stop();
    for (const name of ["Render", "x-list (no changes)", "Own work"]) {
      assert.ok(bars.includes(name), `no ${name} bar; got ${bars}`);
    }
    const during = await counts();
    assert.ok(during[0] > 0 && during[1] > 0);

    await new Promise((r) => setTimeout(r, 50));
    await page.evaluate("update()");
    assert.deepEqual(await counts(), during, "after");
  });

  test("recording from page load catches the first definitions and mounts", { skip, timeout: 60000 }, async () => {
    await page.goto("about:blank");
    await page.tracing.start();
    await page.goto(url());
    await page.waitForFunction("window.ready");
    await page.evaluate("update()");
    const bars = await stop();
    for (const name of ["x-plain define", "x-plain connected", "x-list define", "Mount", "x-list"]) {
      assert.ok(bars.includes(name), `no ${name} bar; got ${bars}`);
    }
  });
});

for (const lit of ["3", "2"]) {
  describe(`recordings that start or stop partway, Lit ${lit}`, () => {
    let server, browser, page, results;

    before(async () => {
      if (skip) return;
      server = await serve();
      browser = await launch();
      page = await browser.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`${server.origin}/test/browser/recording.html?lit=${lit}`);
      await page.waitForFunction("window.__results", { timeout: 30000 });
      results = await page.evaluate("window.__results");
      assert.deepEqual(errors, [], "page errors");
    });

    after(async () => {
      await browser?.close();
      server?.close();
    });

    function result(name) {
      const r = results[name];
      assert.ok(r, `scenario ${name} missing`);
      assert.ok(r.ok, r.error);
      return r.value;
    }
    const changed = (name, from, to) => [["Changed Props", ""], [`-${NB}${name}`, from], [`+${NB}${name}`, to]];

    test("nothing is drawn while idle", { skip }, () => {
      assert.equal(result("idleDrawsNothing"), 0);
      assert.deepEqual(result("defineWhileIdle"), { defined: true, bars: 0 });
    });

    test("the first recorded update lists its own changes and nothing from before", { skip }, () => {
      const rows = changed("v", "0", "1");
      assert.deepEqual(result("firstRecordedUpdate"), { rows, triggered: true, childRows: rows });
    });

    test("an update requested just before the start shows its times and claims nothing else", { skip }, () => {
      const r = result("requestedBeforeStarting");
      assert.ok(r.first.includes("Render"), r.first.join());
      assert.ok(!r.first.some((n) => n.startsWith("Update")), r.first.join());
      assert.deepEqual(r.firstRows, []);
      assert.deepEqual(r.nextRows, changed("v", "1", "2"));
    });

    test("changes on both sides of the start are not half listed", { skip }, () => {
      assert.deepEqual(result("partlyRequestedBeforeStarting"), []);
      const r = result("stoppedAndStartedWhilePending");
      assert.deepEqual(r.rows, []);
      assert.ok(!r.names.some((n) => n.startsWith("Update")), r.names.join());
    });

    test("setting the same value before the start does not hide the next change", { skip }, () => {
      assert.deepEqual(result("unchangedValueBeforeStarting"), changed("v", "0", "1"));
    });

    test("changes from an earlier recording do not turn up in a later one", { skip }, () => {
      assert.deepEqual(result("stoppedBeforeUpdating"), changed("v", "2", "3"));
    });

    test("old values are let go when a recording stops", { skip }, async () => {
      const cdp = await page.createCDPSession();
      await cdp.send("HeapProfiler.collectGarbage");
      assert.equal(await page.evaluate(() => window.oldValue.deref() === undefined), true);
    });

    test("starting during a parent's update never blames the child", { skip }, () => {
      const r = result("startedDuringParentsUpdate");
      assert.ok(r.during.includes("child"), r.during.join());
      assert.ok(!r.during.some((n) => n.startsWith("Update")), r.during.join());
      assert.deepEqual(r.childRows, []);
      assert.deepEqual(r.parentAfter, changed("v", "2", "3"));
      assert.equal(r.triggeredAfter, true);
    });

    test("stopping during an update leaves the next recording clean", { skip }, () => {
      assert.deepEqual(result("stoppedDuringUpdate"), changed("v", "1", "2"));
      assert.equal(result("cascadeStoppedThenStarted"), false);
      assert.equal(result("stoppedAndStartedDuringUpdate"), true, "an update stays recorded until it ends");
    });

    test("an update caused before the start is not called a Cascading Update", { skip }, () => {
      assert.deepEqual(result("cascadeRequestedBeforeStarting"), { cascade: false, rows: [] });
    });

    test("an element created before the start and added after it gets all its bars", { skip }, () => {
      const r = result("createdBeforeAddedDuring");
      for (const name of ["Render", "Mount", r.tag]) assert.ok(r.names.includes(name), r.names.join());
      assert.deepEqual(r.wait, [["Component name", r.tag]]);
    });

    test("a callback already running at the start is not drawn in part", { skip }, () => {
      assert.deepEqual(result("startedInsideCallback"), { straddling: [], next: ["el connected"] });
    });

    test("a define being recorded counts every upgrade", { skip }, () => {
      assert.deepEqual(result("defineWhileRecording"), [["Elements upgraded", "3"]]);
    });

    test("the measure strategy draws whether or not anyone is recording", { skip }, () => {
      assert.equal(result("measureStrategyIgnoresIt"), 1);
    });
  });
}

// Runs `fn` with a fake clock and a `measure` that reads the probe as often as `reads` says.
function faked(reads, fn) {
  const { measure, now } = performance;
  const fake = { reads, time: 0, probes: 0, bars: [] };
  performance.now = () => fake.time;
  performance.measure = (name, { detail }) => {
    if (!detail.tuppence) return void fake.bars.push(name.slice(1));
    fake.probes++;
    if (fake.reads === "throws") { detail.tuppence.reads; throw new Error("no measures here"); }
    for (let i = 0; i < fake.reads; i++) detail.tuppence.reads;
  };
  faked.time = (faked.time ?? 1e6) + 1e6;
  fake.time = faked.time;
  try {
    return fn(fake);
  } finally {
    performance.measure = measure;
    performance.now = now;
  }
}

test("only exactly one read means nobody is recording", () => {
  for (const [reads, expected] of [[0, true], [1, false], [2, true], [3, true], ["throws", true]]) {
    assert.equal(faked(reads, () => recording()), expected, `${reads}`);
  }
});

test("asks at most once every 10 ms, and again straight away after a pause or if the clock goes back", () => {
  faked(1, (fake) => {
    for (let i = 0; i < 100; i++) recording();
    assert.equal(fake.probes, 1);
    fake.time += 9;
    recording();
    assert.equal(fake.probes, 1);
    fake.time += 1;
    fake.reads = 2;
    assert.equal(recording(), true);
    fake.time -= 500;
    fake.reads = 1;
    assert.equal(recording(), false);
    assert.equal(fake.probes, 3);
  });
});

test("only the measure strategy skips the question, and turning Tuppence off answers it", () => {
  faked(1, (fake) => {
    configure({ strategy: "measure" });
    assert.equal(recording(), true);
    configure({ enabled: false });
    assert.equal(recording(), false);
    assert.equal(fake.probes, 0);
    configure({ enabled: true, strategy: "timestamp" });
    assert.equal(recording(), false);
    configure({ strategy: "auto" });
  });
});

test("track runs its function the same way whether or not anyone is recording", () => {
  const error = new Error("mine");
  for (const reads of [1, 2]) {
    faked(reads, (fake) => {
      let calls = 0;
      assert.equal(track("ok", () => (calls++, fake.time++, "value")), "value");
      assert.throws(() => track("bad", () => { calls++; throw error; }), (e) => e === error);
      assert.equal(calls, 2);
      assert.deepEqual(fake.bars, reads === 1 ? [] : ["ok", "bad"]);
    });
  }
});

test("page code that wraps measure and copies its options does not hide a recording", () => {
  faked(2, () => {
    const inner = performance.measure;
    performance.measure = (name, options) => inner(name, { ...options, detail: { ...options.detail, app: "shop" } });
    assert.equal(recording(), true);
  });
});

test("existing measures are only looked into while someone is recording", async () => {
  const { measure } = performance;
  let on = false;
  performance.measure = function (name, options) {
    if (options.detail?.tuppence && on) options.detail.tuppence.reads;
    return measure.call(this, name, options);
  };
  const mapped = [];
  const stop = rerouteMeasures(/^look-(\w+)$/, (match) => (mapped.push(match[1]), null));
  const add = async (name) => {
    await new Promise((r) => setTimeout(r, 30));
    performance.measure(name, { start: 0, end: 1 });
    await new Promise((r) => setTimeout(r, 30));
  };
  await add("look-idle");
  on = true;
  await add("other");
  await add("look-recorded");
  stop();
  performance.measure = measure;
  assert.deepEqual(mapped, ["recorded"]);
});
