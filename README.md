# Tuppence

Tuppence adds tracks to the Chrome DevTools Performance panel that show each update to your web components, what caused it, and how long it took.

![Tuppence's Scheduler and Components tracks in Chrome DevTools after a click in the demo, with a demo-counter bar selected and its changed count property listed in the Summary tab.](.github/images/devtools-lit.png)

It works like the [performance tracks](https://react.dev/reference/dev-tools/react-performance-tracks) React 19.2 added, but for Lit, Stencil and other custom elements, and uses the same names and colors. It also points out renders where nothing changed.

You can [try the demo](https://denodell.github.io/tuppence/) in Chrome without installing anything.

I wrote about how and why I built it here: https://calendar.perfplanet.com/2026/tuppence-devtools-web-components/

## Install

```sh
npm install tuppence
```

## Quick start

Import it at the top of your app's entry file, before any components load:

```js
import "tuppence/register";
```

Record a profile in the [Performance panel](https://developer.chrome.com/docs/devtools/performance/overview) and you'll see a **Web Components · Tuppence** group with your components in it. If it's missing, enable **Show custom tracks** in the panel's capture settings.

Tuppence is a development tool. Production builds use an empty version of the package, so none of it ships to your users. See [Production builds](#production-builds).

## What you see

**Scheduler** shows each update as a row of steps, like React's Scheduler track. The steps follow Lit's [update lifecycle](https://lit.dev/docs/components/lifecycle/):

| Bar | What it shows |
| --- | --- |
| **Event: click** | The event handler that caused the update. Key presses and other input show up here too. |
| **Update** | The time between the change and Lit starting the update. Shown as **Update Blocked** when it's over 5 ms. |
| **Render** | `shouldUpdate`, `willUpdate` and `render`. |
| **Commit** | Writing to the DOM, then `firstUpdated` and `updated`. |
| **Cascading Update** | Red. The component changed its own properties after rendering, usually in `updated()`, so Lit had to update it again. |

**Components** shows which component did the work, like React's Components track:

| Bar | What it shows |
| --- | --- |
| **my-element** (blue) | The render. Click it to see **Changed Props** with old and new values, how many **Changes batched** into the update, and **Triggered by**, the parent whose update caused it. If the change came from somewhere else, such as a `fetch` that finished later, you'll see **Parent** instead, which is the component it's rendered inside. The function stack underneath shows the line of code that made the change. |
| **my-element (no changes)** | The component rendered, but nothing had changed. A property got a new array, object or date with the same values, often from passing `[...]` or `{...}` inline. Yellow when the render takes 0.5 ms or more. |
| **my-element** (purple) | `firstUpdated()` and `updated()`. |
| **Mount** | A component's first update. |
| **my-element connected** | Lifecycle callbacks: `connected`, `disconnected`, `attributeChanged` and `adopted`. |
| **my-element set items** | A property setter that didn't render, when it takes 0.05 ms or more. Only for elements that don't use Lit or Stencil. |

**Upgrade** shows each [`customElements.define`](https://developer.mozilla.org/en-US/docs/Web/API/CustomElementRegistry/define) call. Click one of its bars to see how many elements already on the page were upgraded.

Bars get darker the longer they take, using React's thresholds. Errors show as red bars with the error message.

## Plain custom elements

Plain custom elements get the same details when you set one of their properties: the parent, the old and new values, and the line of code that made the change. It works for properties with a setter, whether the element renders right away or later on.

Tuppence times the render if it's in a method called `render()`. If yours has another name, add it to the [`renderMethods` setting](#settings).

## Tracking specific elements

If you'd rather not track everything, skip the one-line setup and use these instead:

```js
import { define } from "tuppence";
import { trackLitUpdates } from "tuppence/lit";

// Instead of customElements.define:
define("my-card", MyCard);

// In a Lit element's constructor:
class MyCounter extends LitElement {
  constructor() {
    super();
    trackLitUpdates(this);
  }
}
```

`trackElement(MyCard)` adds the lifecycle and property bars without defining the element. Call it before `customElements.define`.

## Tracking your own code

`track` adds a bar for any piece of work, such as an event handler. It's useful for components that do most of their work outside Lit or Stencil:

```js
import { track } from "tuppence";

input.addEventListener("input", () => {
  track("Filter list", () => filterList(input.value));
});
```

The bar goes on a **Your code** track, and `track` returns whatever the function returns. If the function throws, the bar is red and shows the error message.

An optional third argument sets the bar's `track`, `color`, `tooltip` and the `properties` shown when it's selected:

```js
track("Filter list", () => filterList(input.value), { track: "Search", color: "secondary" });
```

## Sharing components with other apps

If you publish components for other apps to use, you can enable Tuppence in your base class. In every app that uses your components, they then show up in DevTools in a group of their own:

```js
import { LitElement } from "lit";
import { trackLitUpdates } from "tuppence/lit";
import { assignTrackGroup } from "tuppence";

export class NettleElement extends LitElement {
  constructor() {
    super();
    trackLitUpdates(this);
  }
}

assignTrackGroup(NettleElement, "Nettle Components");
```

Components that extend `NettleElement` show up under **Nettle Components**, separate from the app's own tracks.

Or match them by tag prefix:

```js
assignTrackGroup("nettle-", "Nettle Components");
```

## Stencil

Stencil records its own timings in dev builds and in builds made with [`stencil build --profile`](https://stenciljs.com/docs/cli). Call this once at startup to show them on the same tracks:

```js
import { observeStencilProfile } from "tuppence/stencil";

observeStencilProfile();
```

With `tuppence/register` imported too, clicking a component's bar shows the property change behind the render. Stencil's timings give the component's name but not which element it was, so if Tuppence can't tell them apart it leaves the change out. A component's own `@State` changes only show up in `dist-custom-elements` builds.

Stencil times rendering and DOM updates together, so each update shows as a single **Render and Commit** bar. A **Loading** track shows the app starting up and each component's code loading.

### Publishing Stencil components

A normal `stencil build` leaves Stencil's timings out, so apps using your published package don't get render bars unless it's a `dist-custom-elements` build. You can publish a second build with the timings in, and use the `"development"` [export condition](https://nodejs.org/api/packages.html#conditional-exports) so bundlers pick it in development:

```js
// stencil.profile.config.ts: your normal config, built into its own folder
import { config as base } from "./stencil.config";

export const config = {
  ...base,
  outputTargets: base.outputTargets.map((target) => ({ ...target, dir: "components-profile" })),
};
```

```sh
stencil build
stencil build --prod --profile --config stencil.profile.config.ts
```

```json
"exports": {
  ".": {
    "types": "./components/index.d.ts",
    "development": "./components-profile/index.js",
    "default": "./components/index.js"
  }
},
"files": ["components", "components-profile"]
```

Vite and webpack pick the profile build in development and the normal one in production. In apps that call `observeStencilProfile()`, your components' renders then show up by name.

## Production builds

The package includes an empty version with the same API. Bundlers pick it for production builds:

| Tool | Production build |
| --- | --- |
| Vite | Empty version, automatically |
| webpack (`mode: "production"`) | Empty version, automatically |
| esbuild | Empty version with `--conditions=production` |
| Rollup | Empty version with `exportConditions: ["production"]` in `@rollup/plugin-node-resolve` |

This works with any tool that supports the `"production"` [export condition](https://nodejs.org/api/packages.html#conditional-exports). Without a bundler, use `configure({ enabled: false })`.

Vite and webpack decide based on `NODE_ENV`, so a dev server started with `NODE_ENV=production` won't show any tracks.

## Settings

```js
import { configure } from "tuppence";

configure({
  trackGroup: "My App",   // rename the group in DevTools
  minDuration: 0,         // render even the shortest callbacks (default 0.05 ms)
  strategy: "timestamp",  // lighter bars, name and color only
  exclude: ["sp-icon-", /-skeleton$/], // leave these elements out
  renderMethods: ["render", "update"], // methods that render plain elements (default ["render"])
  properties: false,      // leave out property changes on plain and Stencil elements
  enabled: false,         // disable it completely
});
```

Call `configure` before your elements are defined. `getConfig()` returns the current settings.

`exclude` leaves out elements you don't need to see, such as icons. A string matches the start of a tag name, and a regular expression is tested against the whole name. Excluded elements get no bars at all.

`strategy` controls how bars are rendered:

- `"auto"` (default) uses [`performance.measure`](https://developer.mozilla.org/en-US/docs/Web/API/Performance/measure) and clears each entry from the performance buffer right away.
- `"measure"` keeps entries in the buffer, so test scripts can read them.
- `"timestamp"` uses `console.timeStamp`. It's lighter, but bars have no details.

All three use Chrome's [Performance panel extensibility API](https://developer.chrome.com/docs/devtools/performance/extension).

## Demo

```sh
npm install
npm run demo
```

Open `http://localhost:5173/demo/web-components/`, start recording in the Performance panel, click a few buttons, then stop.

`npm run demo:react` runs a second demo, a React app using a small library of Lit components, at `http://localhost:5174/`.

Both are also online, at [denodell.github.io/tuppence](https://denodell.github.io/tuppence/) and [denodell.github.io/tuppence/react](https://denodell.github.io/tuppence/react/). `npm run demo:build` builds that site into `site/`, and it's deployed on each push to `main`.

## Limitations

- Tracks only show up in Chrome and Edge. Other browsers ignore them.
- Anything under 0.1 ms is too short to render.
- Only synchronous work is timed.
- Other libraries that build custom elements only get render bars if they render in a method listed in `renderMethods`. You can use `track` for the rest.
- Lit components update one at a time, so their bars appear side by side instead of nested like React's. **Triggered by** shows which parent caused a child's update.

## Development

`npm test` runs the tests. They need Chrome or Chromium; set `CHROME_PATH` if it isn't found automatically. `npm run coverage` reports test coverage.

## License

MIT

## The name

Tuppence is named after Tuppence Beresford, the Agatha Christie detective with a habit of getting to the bottom of things. This library helps you get to the bottom of why your web components update.
