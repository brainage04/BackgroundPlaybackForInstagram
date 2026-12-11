import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { openBrowser, type BrowserApp, type BrowserPage } from "./tear-browser.js";

const root = resolve(import.meta.dir, "..");
const source = (name: string) => readFileSync(resolve(root, name), "utf8");
const MAX_STEPS = 12;
const actions = [
  "feed",
  "dm",
  "story",
  "reels",
  "rapid",
  "pop",
  "card",
  "close",
  "next",
  "prev",
  "play",
  "pause",
  "hover",
  "clip",
  "scroll",
  "action",
  "background",
  "foreground"
] as const;
type Op = (typeof actions)[number];
type Action = { op: Op };
type App = {
  context: BrowserApp["context"];
  page: BrowserPage;
  errors: string[];
  blocked: string[];
  expectedClicks: number;
  expectedStory: boolean;
  expectedOverlay: boolean;
  listenerCount: number;
  other: BrowserPage | null;
};
const browserHost = host<
  App,
  Action,
  null,
  { violations: string[]; background: boolean; blocked: string[] }
>({
  async open(ctx) {
    if (!process.env.CHROME_BIN)
      throw new Error(
        "Set CHROME_BIN to a Chromium or Chrome executable for the offline Tear suite"
      );
    const { context, page, errors, blocked } = await openBrowser();
    try {
      await page.goto("https://offline.test/");
      await page.evaluate(() => {
        const add = EventTarget.prototype.addEventListener;
        const remove = EventTarget.prototype.removeEventListener;
        const listeners: {
          target: EventTarget;
          type: string;
          callback: EventListenerOrEventListenerObject | null;
          capture: boolean;
        }[] = [];
        EventTarget.prototype.addEventListener = function (type, callback, options) {
          const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
          if (
            (this === window || this === document || this === document.documentElement) &&
            !listeners.some(
              (item) =>
                item.target === this &&
                item.type === type &&
                item.callback === callback &&
                item.capture === capture
            )
          ) {
            listeners.push({ target: this, type, callback, capture });
            document.documentElement.dataset.tearListeners = String(listeners.length);
          }
          return add.call(this, type, callback, options);
        };
        EventTarget.prototype.removeEventListener = function (type, callback, options) {
          const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
          const index = listeners.findIndex(
            (item) =>
              item.target === this &&
              item.type === type &&
              item.callback === callback &&
              item.capture === capture
          );
          if (index >= 0) listeners.splice(index, 1);
          document.documentElement.dataset.tearListeners = String(listeners.length);
          return remove.call(this, type, callback, options);
        };
        const attachShadow = Element.prototype.attachShadow;
        Element.prototype.attachShadow = function (options) {
          this.setAttribute("data-tear-shadow", "");
          return attachShadow.call(this, { ...options, mode: "open" });
        };
      });
      await page.addScriptTag({ content: source("src/keep-visible.js") });
      await page.addScriptTag({ content: source("src/media-source-registry.js") });
      let controls = source("src/player-controls.js");
      if (ctx.bug === "outside-click")
        controls = controls.replace("pointer-events: none;", "pointer-events: auto;");
      await page.addScriptTag({ content: controls });
      await page.addScriptTag({ content: source("scripts/tear-fixture.js") });
      await page.evaluate("offline.start()");
      const listenerCount = await page.evaluate(() =>
        Number(document.documentElement.dataset.tearListeners)
      );
      return {
        context,
        page,
        errors,
        blocked,
        expectedClicks: 0,
        expectedStory: false,
        expectedOverlay: false,
        listenerCount,
        other: null
      };
    } catch (error) {
      await context.close();
      throw error;
    }
  },
  async act(app, { op }) {
    const { page } = app;
    app.expectedStory = op === "card";
    app.expectedOverlay = op === "hover";
    switch (op) {
      case "feed":
      case "dm":
      case "story":
      case "reels":
        await page.evaluate(`offline.route(${JSON.stringify(op)})`);
        break;
      case "rapid":
        await page.evaluate(
          'Promise.all([offline.route("dm"), offline.route("story"), offline.route("reels")])'
        );
        break;
      case "pop":
        await page.evaluate(
          'history.replaceState({}, "", "/"); window.dispatchEvent(new PopStateEvent("popstate"))'
        );
        break;
      case "card":
        await page.evaluate('offline.route("dm")');
        await page.evaluate("offline.settle()");
        await page.mouse.move(140, 435);
        await page.evaluate("offline.settle()");
        await page.mouse.click(140, 435);
        break;
      case "close":
        await page.mouse.click(770, 30);
        break;
      case "next":
      case "prev": {
        const y = await page.evaluate(() => {
          const box = document.querySelector("section")?.getBoundingClientRect();
          if (!box) throw new Error("Offline carousel viewport is missing");
          return (Math.max(box.top, 0) + Math.min(box.bottom, innerHeight)) / 2;
        });
        await page.mouse.move(op === "next" ? 430 : 170, y);
        await page.mouse.down();
        await page.mouse.move(op === "next" ? 170 : 430, y, { steps: 3 });
        await page.mouse.up();
        break;
      }
      case "play":
        await page.evaluate("offline.play()");
        break;
      case "pause":
        await page.evaluate("offline.pause()");
        break;
      case "hover": {
        const y = await page.evaluate(() => {
          const box = document.querySelector("section")?.getBoundingClientRect();
          if (!box) throw new Error("Offline video viewport is missing");
          return (Math.max(box.top, 0) + Math.min(box.bottom, innerHeight)) / 2;
        });
        await page.mouse.move(299, y);
        await page.mouse.move(300, y);
        break;
      }
      case "clip":
        await page.evaluate("offline.clip()");
        break;
      case "scroll":
        await page.evaluate("offline.scroll()");
        break;
      case "action":
        app.expectedClicks++;
        await page.mouse.click(300, 485);
        break;
      case "background":
        app.other = await app.context.newPage();
        await app.other.bringToFront();
        await page.evaluate("offline.background()");
        break;
      case "foreground":
        await page.bringToFront();
        await app.other?.close();
        app.other = null;
        await page.evaluate("offline.foreground()");
        break;
    }
    if (!app.other) await page.evaluate("offline.settle()");
    return null;
  },
  async observe(app) {
    const violations = await app.page.evaluate(() => {
      const failures: string[] = [];
      if (document.hidden || document.visibilityState !== "visible" || !document.hasFocus())
        failures.push("always-visible");
      const hosts = [...document.querySelectorAll<HTMLElement>("[data-tear-shadow]")];
      if (hosts.length > 1) failures.push("single-overlay");
      const video = document.querySelector("#current-video");
      for (const host of hosts) {
        if (host.style.display === "none") continue;
        if (!video?.isConnected) failures.push("no-ghost-overlay");
        const box = video?.getBoundingClientRect();
        const hostBox = host.getBoundingClientRect();
        if (box && (hostBox.left !== box.left || hostBox.top !== box.top))
          failures.push("overlay-follows-current-video");
        const container = document.querySelector("section")?.getBoundingClientRect();
        if (container && hostBox.bottom > container.bottom)
          failures.push("overlay-clipped-to-container");
        const outside = document.elementFromPoint(300, 485);
        if (outside !== document.querySelector("#action"))
          failures.push("action-row-click-through");
        const transparent = document.elementFromPoint(hostBox.left + 200, hostBox.top + 100);
        if (transparent === host) failures.push("outside-click-through");
      }
      return failures;
    });
    const snapshot: unknown = await app.page.evaluate("offline.snapshot()");
    if (
      !snapshot ||
      typeof snapshot !== "object" ||
      !("paused" in snapshot) ||
      !("expectedPlaying" in snapshot) ||
      !("frames" in snapshot) ||
      !("route" in snapshot) ||
      !("clicks" in snapshot)
    )
      throw new Error("Invalid offline fixture snapshot");
    if (snapshot.paused === snapshot.expectedPlaying) violations.push("playback-preserved");
    if (snapshot.route === "story" && Array.isArray(snapshot.frames)) {
      const entered = snapshot.frames.indexOf("/stories/offline/1/");
      if (
        entered >= 0 &&
        snapshot.frames.slice(entered).some((frame) => frame !== "/stories/offline/1/")
      ) {
        violations.push("no-story-snapback");
      }
    }
    if (app.expectedStory && snapshot.route !== "story") violations.push("story-card-opens");
    if (snapshot.clicks !== app.expectedClicks) violations.push("action-row-delivered");
    if (app.expectedOverlay) {
      const visible = await app.page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("[data-tear-shadow]")].some(
          (host) => host.style.display === "block"
        )
      );
      if (visible !== (snapshot.route !== "dm")) violations.push("hover-controls-match-route");
    }
    const listenerCount = await app.page.evaluate(() =>
      Number(document.documentElement.dataset.tearListeners)
    );
    if (listenerCount > app.listenerCount) violations.push("no-stale-global-listeners");
    if (app.errors.length) violations.push(...app.errors.map((error) => `page-error:${error}`));
    if (app.blocked.length) violations.push("no-network-attempts");
    const nativeHidden = await app.page.evaluate(() => {
      const getter = Object.getOwnPropertyDescriptor(Document.prototype, "hidden")?.get;
      if (!getter) throw new Error("Chromium Document.hidden getter is unavailable");
      return getter.call(document);
    });
    if (nativeHidden !== Boolean(app.other)) violations.push("native-tab-visibility");
    return { violations, background: Boolean(app.other), blocked: app.blocked };
  },
  async close(app) {
    await app.context.close();
  }
});
export default test<Action, Record<string, never>, { extension: typeof browserHost }>({
  id: "offline-extension",
  bug: "outside-click",
  maxSteps: MAX_STEPS,
  hosts: { extension: browserHost },
  state: () => ({}),
  choices(world): Choice<Action>[] {
    return world.snapshots.extension.background
      ? [choice<Action>({ op: "foreground" })]
      : actions.map((op) => choice<Action>({ op }));
  },
  act(world, action) {
    world.hosts.extension.send(action);
  },
  check(world) {
    for (const violation of world.snapshots.extension.violations)
      assert(false, violation, JSON.stringify(world.snapshots.extension));
  }
});
