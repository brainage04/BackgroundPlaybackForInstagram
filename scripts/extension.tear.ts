import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

const root = resolve(import.meta.dir, "..");
const source = (name: string) => readFileSync(resolve(root, name), "utf8");
const MAX_STEPS = 12;
const actions = ["feed", "dm", "story", "reels", "rapid", "pop", "card", "close", "next", "prev", "play", "pause", "hover", "clip", "scroll", "action", "background", "foreground"] as const;
type Op = typeof actions[number];
type Action = { op: Op };
type App = { browser: Browser; context: BrowserContext; page: Page; errors: string[]; blocked: string[] };
const browserHost = host<App, Action, null, { violations: string[] }>({
  async open(ctx) {
    const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || "/run/current-system/sw/bin/google-chrome", headless: true, args: ["--autoplay-policy=no-user-gesture-required", "--disable-background-networking", "--disable-component-update", "--no-first-run"] });
    const context = await browser.newContext({ viewport: { width: 1000, height: 700 }, serviceWorkers: "block" });
    const blocked: string[] = [];
    await context.route("**/*", async (route) => {
      if (route.request().url() === "https://offline.test/") await route.fulfill({ contentType: "text/html", body: "<!doctype html><html><head></head><body></body></html>" });
      else { blocked.push(route.request().url()); await route.abort(); }
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("https://offline.test/");
    await page.evaluate(() => {
      const attachShadow = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (options) {
        this.setAttribute("data-tear-shadow", "");
        return attachShadow.call(this, { ...options, mode: "open" });
      };
    });
    await page.addScriptTag({ content: source("src/keep-visible.js") });
    await page.addScriptTag({ content: source("src/media-source-registry.js") });
    let controls = source("src/player-controls.js");
    if (ctx.bug === "outside-click") controls = controls.replace("pointer-events: none;", "pointer-events: auto;");
    await page.addScriptTag({ content: controls });
    await page.addScriptTag({ content: source("scripts/tear-fixture.js") });
    await page.evaluate("offline.start()");
    return { browser, context, page, errors, blocked };
  },
  async act(app, { op }) {
    const { page } = app;
    switch (op) {
      case "feed": case "dm": case "story": case "reels": await page.evaluate(`offline.route(${JSON.stringify(op)})`); break;
      case "rapid": await page.evaluate('Promise.all([offline.route("dm"), offline.route("story"), offline.route("reels")])'); break;
      case "pop": await page.evaluate('history.replaceState({}, "", "/"); window.dispatchEvent(new PopStateEvent("popstate"))'); break;
      case "card": await page.mouse.click(620, 160); break;
      case "close": await page.mouse.click(770, 30); break;
      case "next": await page.evaluate("offline.swipe(1)"); break;
      case "prev": await page.evaluate("offline.swipe(-1)"); break;
      case "play": await page.evaluate("offline.play()"); break;
      case "pause": await page.evaluate("offline.pause()"); break;
      case "hover": await page.mouse.move(300, 160); break;
      case "clip": await page.evaluate("offline.clip()"); break;
      case "scroll": await page.evaluate("offline.scroll()"); break;
      case "action": await page.mouse.click(300, 485); break;
      case "background": await page.evaluate("offline.background()"); break;
      case "foreground": await page.evaluate("offline.foreground()"); break;
    }
    await page.evaluate("offline.settle()");
    return null;
  },
  async observe(app) {
    const violations = await app.page.evaluate(() => {
      const failures: string[] = [];
      if (document.hidden || document.visibilityState !== "visible" || !document.hasFocus()) failures.push("always-visible");
      const hosts = [...document.querySelectorAll<HTMLElement>("[data-tear-shadow]")];
      if (hosts.length > 1) failures.push("single-overlay");
      const video = document.querySelector("video");
      for (const host of hosts) {
        if (host.style.display === "none") continue;
        if (!video?.isConnected) failures.push("no-ghost-overlay");
        const box = video?.getBoundingClientRect();
        const hostBox = host.getBoundingClientRect();
        if (box && (hostBox.left !== box.left || hostBox.top !== box.top)) failures.push("overlay-follows-current-video");
        const container = video?.parentElement?.getBoundingClientRect();
        if (container && hostBox.bottom > container.bottom) failures.push("overlay-clipped-to-container");
        const outside = document.elementFromPoint(300, 485);
        if (outside !== document.querySelector("#action")) failures.push("action-row-click-through");
        const transparent = document.elementFromPoint(hostBox.left + 200, hostBox.top + 100);
        if (transparent === host) failures.push("outside-click-through");
      }
      return failures;
    });
    const snapshot: unknown = await app.page.evaluate("offline.snapshot()");
    if (!snapshot || typeof snapshot !== "object" || !("paused" in snapshot) || !("expectedPlaying" in snapshot) || !("frames" in snapshot) || !("route" in snapshot)) throw new Error("Invalid offline fixture snapshot");
    if (snapshot.paused === snapshot.expectedPlaying) violations.push("playback-preserved");
    if (snapshot.route === "story" && Array.isArray(snapshot.frames) && snapshot.frames.some(frame => frame !== "/stories/offline/1/")) violations.push("no-story-snapback");
    if (app.errors.length) violations.push(...app.errors.map(error => `page-error:${error}`));
    if (app.blocked.length) violations.push("no-network-attempts");
    return { violations };
  },
  async close(app) { await app.context.close(); await app.browser.close(); }
});
export default test<Action, Record<string, never>, { extension: typeof browserHost }>({
  id: "offline-extension",
  bug: "outside-click",
  maxSteps: MAX_STEPS,
  hosts: { extension: browserHost },
  state: () => ({}),
  choices: (): Choice<Action>[] => actions.map(op => choice<Action>({ op })),
  act(world, action) { world.hosts.extension.send(action); },
  check(world) { for (const violation of world.snapshots.extension.violations) assert(false, violation); }
});
