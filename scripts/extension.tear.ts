import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { FIXTURE_URL, openBrowser, type BrowserApp, type BrowserPage } from "./tear-browser.js";

const ROOT_DIR = resolve(import.meta.dir, "..");
const MAX_STEPS = 12;
const SLIDE_COUNT = 3;
const PHOTO_SLIDE = 0;
const DEFAULT_FEED_SLIDE = 1;
const POINTER_JITTER_PX = 1;
const SWIPE_STEPS = 3;
const EXTENSION_READY_TIMEOUT_MS = 5_000;
const EXTENSION_READY_POLL_MS = 25;
const IN_FLIGHT_DEFER_MS = 30;
const RAPID_MID_DEFER_MS = 5;
const FOREGROUND_CHOICE_WEIGHT = 3;
const BOX_TOLERANCE_PX = 1;
const OUTSIDE_PROBE_VERTICAL_RATIO = 0.25;

const ROUTE_PATHS = {
  feed: "/",
  story: "/stories/offline/1/",
  reels: "/reels/offline/",
  profile: "/offline/profile/"
} as const;

type Route = keyof typeof ROUTE_PATHS;

type Op =
  | "feed"
  | "story"
  | "reels"
  | "profile"
  | "rapid"
  | "pop"
  | "close"
  | "next"
  | "prev"
  | "play"
  | "pause"
  | "hover"
  | "scroll"
  | "action"
  | "hover-during-route"
  | "swipe-during-route"
  | "background"
  | "foreground";

type Action = { op: Op };

type BoxMetrics = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  swipeLeftX: number;
  swipeRightX: number;
};

type FixtureGeometry = {
  section: BoxMetrics;
  video: BoxMetrics | null;
  action: BoxMetrics;
  close: BoxMetrics | null;
};

type FixtureSnapshot = {
  route: Route;
  pathname: string;
  slide: number;
  hasVideo: boolean;
  videoId: number | null;
  clicks: number;
  expectedPlaying: boolean;
  paused: boolean | null;
  currentTime: number | null;
  activeStreams: number;
};

type ObserveSnapshot = {
  violations: string[];
  background: boolean;
  route: Route;
  slide: number;
  hasVideo: boolean;
  clicks: number;
  blocked: string[];
};

type App = {
  context: BrowserApp["context"];
  page: BrowserPage;
  errors: string[];
  blocked: string[];
  expectedRoute: Route;
  expectedSlide: number;
  expectedPlaying: boolean;
  expectedClicks: number;
  expectHiddenOverlay: boolean;
  lastOp: Op | null;
  lastPlayedVideoId: number | null;
  lastPlayedTime: number | null;
  listenerCount: number;
  other: BrowserPage | null;
};

const INIT_SCRIPT = `(() => {
  const add = EventTarget.prototype.addEventListener;
  const remove = EventTarget.prototype.removeEventListener;
  const listeners = [];
  const syncCount = () => {
    if (document.documentElement) {
      document.documentElement.dataset.tearListeners = String(listeners.length);
    }
  };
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
      syncCount();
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
    if (index >= 0) {
      listeners.splice(index, 1);
      syncCount();
    }
    return remove.call(this, type, callback, options);
  };
  const hosts = [];
  window.__tearHosts = hosts;
  const attachShadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (options) {
    this.setAttribute("data-tear-shadow", "");
    hosts.push(this);
    return attachShadow.call(this, { ...options, mode: "open" });
  };
})();`;

function source(relativePath: string): string {
  return readFileSync(resolve(ROOT_DIR, relativePath), "utf8");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isRoute(value: unknown): value is Route {
  return value === "feed" || value === "story" || value === "reels" || value === "profile";
}

function routeHasVideo(route: Route, slide: number): boolean {
  if (route === "profile") {
    return false;
  }
  if (route === "feed" && slide === PHOTO_SLIDE) {
    return false;
  }
  return true;
}

function parseBox(value: unknown, label: string): BoxMetrics {
  if (
    !isRecord(value) ||
    typeof value.left !== "number" ||
    typeof value.top !== "number" ||
    typeof value.right !== "number" ||
    typeof value.bottom !== "number" ||
    typeof value.width !== "number" ||
    typeof value.height !== "number" ||
    typeof value.centerX !== "number" ||
    typeof value.centerY !== "number" ||
    typeof value.swipeLeftX !== "number" ||
    typeof value.swipeRightX !== "number"
  ) {
    throw new Error(`Invalid geometry box for ${label}`);
  }
  return {
    left: value.left,
    top: value.top,
    right: value.right,
    bottom: value.bottom,
    width: value.width,
    height: value.height,
    centerX: value.centerX,
    centerY: value.centerY,
    swipeLeftX: value.swipeLeftX,
    swipeRightX: value.swipeRightX
  };
}

function parseGeometry(value: unknown): FixtureGeometry {
  if (!isRecord(value)) {
    throw new Error("Invalid offline fixture geometry");
  }
  return {
    section: parseBox(value.section, "section"),
    video: value.video === null ? null : parseBox(value.video, "video"),
    action: parseBox(value.action, "action"),
    close: value.close === null ? null : parseBox(value.close, "close")
  };
}

function parseSnapshot(value: unknown): FixtureSnapshot {
  if (
    !isRecord(value) ||
    !isRoute(value.route) ||
    typeof value.pathname !== "string" ||
    typeof value.slide !== "number" ||
    typeof value.hasVideo !== "boolean" ||
    (value.videoId !== null && typeof value.videoId !== "number") ||
    typeof value.clicks !== "number" ||
    typeof value.expectedPlaying !== "boolean" ||
    (value.paused !== null && typeof value.paused !== "boolean") ||
    (value.currentTime !== null && typeof value.currentTime !== "number") ||
    typeof value.activeStreams !== "number"
  ) {
    throw new Error("Invalid offline fixture snapshot");
  }
  return {
    route: value.route,
    pathname: value.pathname,
    slide: value.slide,
    hasVideo: value.hasVideo,
    videoId: value.videoId,
    clicks: value.clicks,
    expectedPlaying: value.expectedPlaying,
    paused: value.paused,
    currentTime: value.currentTime,
    activeStreams: value.activeStreams
  };
}

async function readGeometry(page: BrowserPage): Promise<FixtureGeometry> {
  return parseGeometry(await page.evaluate("offline.geometry()"));
}

async function hoverBox(page: BrowserPage, box: BoxMetrics): Promise<void> {
  await page.mouse.move(box.centerX - POINTER_JITTER_PX, box.centerY);
  await page.mouse.move(box.centerX, box.centerY);
}

async function swipeSection(page: BrowserPage, box: BoxMetrics, delta: 1 | -1): Promise<void> {
  const startX = delta === 1 ? box.swipeRightX : box.swipeLeftX;
  const endX = delta === 1 ? box.swipeLeftX : box.swipeRightX;
  await page.mouse.move(startX, box.centerY);
  await page.mouse.down();
  await page.mouse.move(endX, box.centerY, { steps: SWIPE_STEPS });
  await page.mouse.up();
}

async function waitForExtensionReady(page: BrowserPage): Promise<void> {
  const deadline = Date.now() + EXTENSION_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const ready = await page.evaluate(
      "Array.isArray(window.__tearHosts) && window.__tearHosts.length > 0"
    );
    if (ready === true) {
      return;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, EXTENSION_READY_POLL_MS));
  }
  throw new Error(
    `Extension player-controls.js did not initialize within ${EXTENSION_READY_TIMEOUT_MS}ms`
  );
}

const browserHost = host<App, Action, null, ObserveSnapshot>({
  async open(ctx) {
    const { context, page, errors, blocked } = await openBrowser({
      bug: ctx.bug,
      initScript: INIT_SCRIPT
    });
    try {
      await page.goto(FIXTURE_URL);
      await waitForExtensionReady(page);
      await page.addScriptTag({ content: source("scripts/tear-fixture.js") });
      await page.evaluate("offline.start()");
      const rawListeners: unknown = await page.evaluate(
        "Number(document.documentElement.dataset.tearListeners || 0)"
      );
      if (typeof rawListeners !== "number" || !Number.isFinite(rawListeners)) {
        throw new Error("Invalid baseline listener count");
      }
      return {
        context,
        page,
        errors,
        blocked,
        expectedRoute: "feed",
        expectedSlide: DEFAULT_FEED_SLIDE,
        expectedPlaying: false,
        expectedClicks: 0,
        expectHiddenOverlay: true,
        lastOp: null,
        lastPlayedVideoId: null,
        lastPlayedTime: null,
        listenerCount: rawListeners,
        other: null
      };
    } catch (error) {
      await context.close();
      throw error;
    }
  },
  async act(app, { op }) {
    const { page } = app;
    app.lastOp = op;
    switch (op) {
      case "feed":
        app.expectedRoute = "feed";
        app.expectedSlide = DEFAULT_FEED_SLIDE;
        app.expectHiddenOverlay = true;
        await page.evaluate('offline.route("feed")');
        break;
      case "story":
      case "reels":
      case "profile":
        app.expectedRoute = op;
        app.expectHiddenOverlay = true;
        await page.evaluate(`offline.route(${JSON.stringify(op)})`);
        break;
      case "rapid":
        app.expectedRoute = "reels";
        app.expectHiddenOverlay = true;
        await page.evaluate(
          `Promise.all([offline.route("story", { deferMs: ${IN_FLIGHT_DEFER_MS / 2} }), offline.route("profile", { deferMs: ${RAPID_MID_DEFER_MS} }), offline.route("reels")])`
        );
        break;
      case "pop":
        app.expectedRoute = "feed";
        app.expectedSlide = DEFAULT_FEED_SLIDE;
        app.expectHiddenOverlay = true;
        await page.evaluate(
          'history.replaceState({}, "", "/"); window.dispatchEvent(new PopStateEvent("popstate"))'
        );
        break;
      case "close": {
        const geometry = await readGeometry(page);
        if (!geometry.close) {
          throw new Error("Close button is missing on story route");
        }
        app.expectedRoute = "profile";
        app.expectHiddenOverlay = true;
        await page.mouse.click(geometry.close.centerX, geometry.close.centerY);
        break;
      }
      case "next":
      case "prev": {
        const delta: 1 | -1 = op === "next" ? 1 : -1;
        app.expectedSlide = (app.expectedSlide + delta + SLIDE_COUNT) % SLIDE_COUNT;
        app.expectHiddenOverlay = true;
        if (app.other) {
          await page.evaluate(`offline.swipe(${delta})`);
        } else {
          const geometry = await readGeometry(page);
          await swipeSection(page, geometry.section, delta);
        }
        break;
      }
      case "play":
        app.expectedPlaying = true;
        await page.evaluate("offline.play()");
        break;
      case "pause":
        app.expectedPlaying = false;
        await page.evaluate("offline.pause()");
        break;
      case "hover": {
        const geometry = await readGeometry(page);
        await hoverBox(page, geometry.section);
        app.expectHiddenOverlay = !routeHasVideo(app.expectedRoute, app.expectedSlide);
        break;
      }
      case "scroll":
        await page.evaluate("offline.scroll()");
        break;
      case "action": {
        const geometry = await readGeometry(page);
        app.expectedClicks++;
        await page.mouse.click(geometry.action.centerX, geometry.action.centerY);
        break;
      }
      case "hover-during-route": {
        const geometry = await readGeometry(page);
        await hoverBox(page, geometry.section);
        await page.evaluate(`void offline.route("profile", { deferMs: ${IN_FLIGHT_DEFER_MS} })`);
        await hoverBox(page, geometry.section);
        app.expectedRoute = "profile";
        app.expectHiddenOverlay = true;
        break;
      }
      case "swipe-during-route": {
        const geometry = await readGeometry(page);
        const startX = geometry.section.swipeRightX;
        const endX = geometry.section.swipeLeftX;
        await page.mouse.move(startX, geometry.section.centerY);
        await page.mouse.down();
        await page.evaluate('offline.beginDeferredRoute("profile", { keepOldDuringDefer: true })');
        await page.mouse.move(endX, geometry.section.centerY, { steps: SWIPE_STEPS });
        await page.mouse.up();
        const marker: unknown = await page.evaluate("offline.commitDeferredRoute()");
        const observedEvents =
          typeof marker === "object" && marker !== null && "observedEvents" in marker
            ? Number((marker as { observedEvents: unknown }).observedEvents)
            : 0;
        if (!(observedEvents > 0)) {
          throw new Error(
            `swipe-during-route did not overlap deferred route transition (observedEvents=${observedEvents})`
          );
        }
        app.expectedRoute = "profile";
        app.expectHiddenOverlay = true;
        break;
      }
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
      default: {
        const exhaustive: never = op;
        throw new Error(`Unhandled action: ${String(exhaustive)}`);
      }
    }
    await page.evaluate(`offline.settle(${Boolean(app.other)})`);
    return null;
  },
  async observe(app) {
    const isBackground = Boolean(app.other);
    const snapshot = parseSnapshot(await app.page.evaluate("offline.snapshot()"));
    const expectedHasVideo = routeHasVideo(app.expectedRoute, app.expectedSlide);

    const domCheck: unknown = await app.page.evaluate(
      (
        bg: boolean,
        route: Route,
        hasVideo: boolean,
        expectHiddenOverlay: boolean,
        checkHover: boolean,
        tolerance: number,
        probeRatio: number
      ) => {
        const failures: string[] = [];
        if (document.hidden || document.visibilityState !== "visible" || !document.hasFocus()) {
          failures.push("always-visible");
        }
        const getter = Object.getOwnPropertyDescriptor(Document.prototype, "hidden")?.get;
        if (!getter) {
          throw new Error("Chromium Document.hidden getter is unavailable");
        }
        if (getter.call(document) !== bg) {
          failures.push("native-tab-visibility");
        }

        const hosts = (
          Array.isArray(window.__tearHosts) ? window.__tearHosts : []
        ) as HTMLElement[];
        if (hosts.length > 1) {
          failures.push("single-overlay");
        }

        if (!bg) {
          const visibleHosts = hosts.filter(
            (item) => item.isConnected && item.style.display !== "none"
          );
          const video = document.querySelector<HTMLVideoElement>("#current-video");
          const actionEl = document.querySelector<HTMLElement>("#action");
          const cornerEl = document.querySelector<HTMLElement>("#corner-mute");

          if (!hasVideo && visibleHosts.length > 0) {
            failures.push("no-ghost-overlay");
          }
          if (expectHiddenOverlay && visibleHosts.length > 0) {
            failures.push("no-ghost-overlay");
          }
          if (checkHover && (visibleHosts.length === 1) !== hasVideo) {
            failures.push("hover-controls-match-route");
          }

          for (const hostEl of visibleHosts) {
            if (!video || !video.isConnected) {
              failures.push("no-ghost-overlay");
              continue;
            }
            const videoBox = video.getBoundingClientRect();
            const hostBox = hostEl.getBoundingClientRect();
            const alignedEdges =
              Math.abs(hostBox.left - videoBox.left) <= tolerance &&
              Math.abs(hostBox.top - videoBox.top) <= tolerance &&
              Math.abs(hostBox.width - videoBox.width) <= tolerance;
            if (!alignedEdges) {
              failures.push("overlay-follows-current-video");
            }
            if (route === "story") {
              if (!(hostBox.bottom < videoBox.bottom - tolerance)) {
                failures.push("story-footer-clearance");
              }
            } else if (Math.abs(hostBox.height - videoBox.height) > tolerance) {
              failures.push("overlay-follows-current-video");
            }

            if (actionEl) {
              const actionBox = actionEl.getBoundingClientRect();
              const hitAction = document.elementFromPoint(
                actionBox.left + actionBox.width / 2,
                actionBox.top + actionBox.height / 2
              );
              if (hitAction !== actionEl) {
                failures.push("action-row-click-through");
              }
            }

            const visibleTop = Math.max(hostBox.top, 0);
            const visibleBottom = Math.min(hostBox.bottom, innerHeight);
            const probeX = hostBox.left + hostBox.width / 2;
            const probeY = visibleTop + (visibleBottom - visibleTop) * probeRatio;
            if (document.elementFromPoint(probeX, probeY) === hostEl) {
              failures.push("outside-click-through");
            }

            if (cornerEl && !cornerEl.hasAttribute("data-igbp-hidden")) {
              failures.push("corner-button-hidden");
            }
          }

          if (
            visibleHosts.length === 0 &&
            document.querySelectorAll("[data-igbp-hidden]").length > 0
          ) {
            failures.push("corner-buttons-restored");
          }
        }

        const listenerCount = Number(document.documentElement.dataset.tearListeners || 0);
        return { failures, listenerCount };
      },
      isBackground,
      app.expectedRoute,
      expectedHasVideo,
      app.expectHiddenOverlay,
      app.lastOp === "hover",
      BOX_TOLERANCE_PX,
      OUTSIDE_PROBE_VERTICAL_RATIO
    );

    if (
      !isRecord(domCheck) ||
      !Array.isArray(domCheck.failures) ||
      !domCheck.failures.every((item): item is string => typeof item === "string") ||
      typeof domCheck.listenerCount !== "number"
    ) {
      throw new Error("Invalid DOM observation payload");
    }

    const violations = [...domCheck.failures];
    if (snapshot.route !== app.expectedRoute) {
      violations.push("route-matches-model");
    }
    if (snapshot.pathname !== ROUTE_PATHS[app.expectedRoute]) {
      violations.push("pathname-matches-model");
    }
    if (app.expectedRoute === "feed" && snapshot.slide !== app.expectedSlide) {
      violations.push("slide-matches-model");
    }
    if (snapshot.hasVideo !== expectedHasVideo) {
      violations.push("video-presence-matches-model");
    }
    if (snapshot.hasVideo) {
      if (snapshot.paused === app.expectedPlaying) {
        violations.push("playback-preserved");
      }
      if (app.expectedPlaying) {
        if (snapshot.currentTime === null || !(snapshot.currentTime > 0)) {
          violations.push("playback-advances");
        } else if (
          app.lastPlayedVideoId === snapshot.videoId &&
          app.lastPlayedTime !== null &&
          !(snapshot.currentTime > app.lastPlayedTime)
        ) {
          violations.push("playback-advances");
        }
        app.lastPlayedVideoId = snapshot.videoId;
        app.lastPlayedTime = snapshot.currentTime;
      } else {
        app.lastPlayedVideoId = null;
        app.lastPlayedTime = null;
      }
    } else {
      app.lastPlayedVideoId = null;
      app.lastPlayedTime = null;
    }
    if (snapshot.activeStreams > (snapshot.hasVideo ? 1 : 0)) {
      violations.push("no-stream-leaks");
    }
    if (snapshot.clicks !== app.expectedClicks) {
      violations.push("action-row-delivered");
    }
    if (domCheck.listenerCount > app.listenerCount) {
      violations.push("no-stale-global-listeners");
    }
    if (app.errors.length > 0) {
      violations.push(...app.errors.map((error) => `page-error:${error}`));
    }
    if (app.blocked.length > 0) {
      violations.push("no-network-attempts");
    }

    return {
      violations: [...new Set(violations)],
      background: isBackground,
      route: snapshot.route,
      slide: snapshot.slide,
      hasVideo: snapshot.hasVideo,
      clicks: snapshot.clicks,
      blocked: [...app.blocked]
    };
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
    const snap = world.snapshots.extension;
    if (snap.background) {
      const hiddenOps: Op[] = ["foreground", "feed", "story", "reels", "profile", "pop", "rapid"];
      if (snap.route === "feed") {
        hiddenOps.push("next", "prev");
      }
      if (snap.hasVideo) {
        hiddenOps.push("play", "pause");
      }
      return hiddenOps.map((op) =>
        choice<Action>({ op }, op === "foreground" ? FOREGROUND_CHOICE_WEIGHT : 1)
      );
    }

    const foregroundOps: Op[] = [
      "feed",
      "story",
      "reels",
      "profile",
      "rapid",
      "pop",
      "hover",
      "scroll",
      "action",
      "background"
    ];
    if (snap.route === "feed") {
      foregroundOps.push("next", "prev", "swipe-during-route");
    }
    if (snap.route === "story") {
      foregroundOps.push("close");
    }
    if (snap.hasVideo) {
      foregroundOps.push("play", "pause", "hover-during-route");
    }
    return foregroundOps.map((op) => choice<Action>({ op }));
  },
  act(world, action) {
    world.hosts.extension.send(action);
  },
  check(world) {
    for (const violation of world.snapshots.extension.violations) {
      assert(false, violation, JSON.stringify(world.snapshots.extension));
    }
  }
});
