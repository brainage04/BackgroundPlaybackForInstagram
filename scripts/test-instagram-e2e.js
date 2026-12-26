// End-to-end check of the real unpacked extension (manifest.json, both content scripts, no
// stand-in script) in headless Chromium, against an Instagram-shaped single-page app served
// at www.instagram.com. The app routes with history.pushState like Instagram does, so a
// click on a link navigates in place and the checks run after the navigation settles.
// Real mouse input goes through Input.dispatchMouseEvent. Nothing here reaches the network.
//
// The app is a stand-in. It has none of Instagram's markup, React or player controller, so
// a pass here does not prove a change on instagram.com itself. See
// .omp/skills/verify-instagram-playback/SKILL.md for the live check that remains.
const CDP = require("chrome-remote-interface");
const { delay, pageHelpers, startChrome, testPage } = require("./lib/browser");

const APP_ORIGIN = "https://www.instagram.com";
// The same app on a host the extension does not match, to see what a page does without it.
const CONTROL_ORIGIN = "https://control.example";

const STORY_PATH = "/stories/brainage97/4040966977253707541";
const STORY_HREF = `${APP_ORIGIN}${STORY_PATH}?reel_id=archiveDay%3A1`;
const DM_PATH = "/direct/t/17845001/";

const SETTLE_MS = 1500;
// Longer than the one second between frames in a background tab.
const BACKGROUND_FRAME_WAIT_MS = 2500;
const SLIDE_MS = 400;
const MIN_PLAYED_SECONDS = 0.3;
// Long enough for an unheld media fetch chain to finish.
const MEDIA_FETCH_WAIT_MS = 600;

// Runs inside the app. Each route lays out absolutely positioned boxes at fixed sizes, so
// the checks can name coordinates in the 1600 x 900 window.
const shell = `<!doctype html>
<body style="margin: 0; background: #111; overflow: hidden">
<div id="app"></div>
<script>
  window.clicks = {};
  window.nav = [];
  window.listened = { visibilitychange: 0, blur: 0 };
  const count = (id) => (window.clicks[id] = (window.clicks[id] || 0) + 1);

  // What Instagram does when the tab goes to the background.
  document.addEventListener("visibilitychange", () => {
    window.listened.visibilitychange++;
    if (document.hidden) document.querySelectorAll("video").forEach((video) => video.pause());
  });
  window.addEventListener("blur", () => window.listened.blur++);

  function startVideo(video) {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    setInterval(() => context.fillRect(0, 0, 1, 1), 50);
    video.srcObject = canvas.captureStream(20);
    video.muted = true;
    video.play();
  }

  const box = (id, left, top, width, height, extra = "") =>
    '<div id="' + id + '" style="position: absolute; left: ' + left + 'px; top: ' + top +
    'px; width: ' + width + 'px; height: ' + height + 'px; ' + extra + '"></div>';
  const video = (id, style) =>
    '<video id="' + id + '" style="' + style + ' background: #345"></video>';

  const routes = {
    // A feed post: the video element is taller than the frame an overflow-hidden ancestor
    // shows, inside a link to the post, with the like row and the caption under the frame.
    feed: () =>
      '<a href="/p/post1/" id="post-link" style="position: absolute; left: 100px; top: 50px; width: 468px; height: 500px; display: block">' +
      '<div style="position: absolute; inset: 0; overflow: hidden">' +
      video("video", "position: absolute; left: 0; top: 0; width: 468px; height: 585px;") +
      '</div></a>' +
      box("like", 100, 555, 40, 40, "background: #c33") +
      box("comment", 150, 555, 40, 40, "background: #3c3") +
      box("share", 200, 555, 40, 40, "background: #33c") +
      box("save", 528, 555, 40, 40, "background: #cc3") +
      box("caption", 100, 605, 300, 30, "background: #666"),
    // A carousel: slides in a strip inside an overflow-hidden viewport. Slides 1 and 2
    // hold videos, and a drag or the next button moves to the next slide.
    carousel: () =>
      '<div id="viewport" style="position: absolute; left: 100px; top: 50px; width: 468px; height: 585px; overflow: hidden">' +
      '<div id="strip" style="display: flex; width: 1404px; height: 100%"></div></div>' +
      box("like", 100, 645, 60, 40, "background: #c33") +
      box("caption", 100, 690, 300, 30, "background: #666"),
    // The reels viewer: a solid layer over the feed, the reel in it and its action column.
    reel: () =>
      '<main>' + video("feed-video", "position: absolute; left: 100px; top: 50px; width: 468px; height: 585px;") + '</main>' +
      '<div style="position: fixed; inset: 0; background: rgb(12 16 20)">' +
      video("video", "position: absolute; left: 636px; top: 1px; width: 419px; height: 748px;") +
      box("like", 1070, 400, 40, 40, "background: #c33") +
      '</div>',
    // A direct message thread: a shared story is a card that links to the story.
    dm: () =>
      box("header", 400, 0, 600, 60, "background: #222") +
      '<a id="story-card" href="${STORY_HREF}" style="position: absolute; left: 600px; top: 200px; width: 220px; height: 390px; display: block">' +
      video("video", "width: 100%; height: 100%; display: block;") +
      '</a>',
    story: () =>
      '<div style="position: fixed; inset: 0; background: #000">' +
      '<section style="position: absolute; left: 580px; top: 100px; width: 400px; height: 700px">' +
      video("video", "width: 100%; height: 100%; display: block;") +
      '<button id="close" style="position: absolute; left: 8px; top: 8px; width: 40px; height: 40px"></button>' +
      '<textarea id="reply" style="position: absolute; left: 16px; right: 16px; bottom: 16px; height: 44px"></textarea>' +
      '</section></div>'
  };

  const routeFor = (pathname) => {
    if (pathname.startsWith("/stories/")) return "story";
    if (pathname.startsWith("/direct/")) return "dm";
    if (pathname.startsWith("/reels/")) return "reel";
    if (pathname === "/p/carousel/") return "carousel";
    return "feed";
  };

  function render() {
    document.getElementById("app").innerHTML = routes[routeFor(location.pathname)]();
    window.route = routeFor(location.pathname);
    document.querySelectorAll("video").forEach(startVideo);
    if (window.route === "carousel") mountCarousel();
    for (const id of ["like", "comment", "share", "save", "caption"]) {
      document.getElementById(id)?.addEventListener("click", () => count(id));
    }
    document.getElementById("close")?.addEventListener("click", () => {
      window.nav.push("back");
      history.back();
    });
  }

  // Instagram's own link handling: a click that nothing stopped on a link navigates in place.
  document.addEventListener("click", (event) => {
    const link = event.defaultPrevented ? null : event.target.closest?.("a[href]");
    if (link) {
      event.preventDefault();
      window.nav.push(link.href);
      history.pushState({}, "", link.href);
      render();
    }
  });
  window.addEventListener("popstate", render);

  function mountCarousel() {
    const strip = document.getElementById("strip");
    const viewport = document.getElementById("viewport");
    const hasVideo = [false, true, true];
    window.shown = 1;
    const mount = (index) => {
      if (strip.children[index].firstChild) return;
      strip.children[index].innerHTML = hasVideo[index]
        ? '<video style="width: 468px; height: 585px; background: #345; display: block"></video>' +
          '<div style="position: absolute; right: 12px; bottom: 12px; width: 28px; height: 28px"></div>'
        : '<div style="width: 468px; height: 585px; background: #543"></div>';
      strip.children[index].querySelectorAll("video").forEach(startVideo);
    };
    for (let i = 0; i < 3; i++) {
      const slide = document.createElement("div");
      slide.style.cssText = "position: relative; flex: none; width: 468px; height: 585px";
      strip.append(slide);
    }
    window.goTo = (index) => {
      window.shown = Math.min(Math.max(index, 0), 2);
      [window.shown - 1, window.shown, window.shown + 1].filter((i) => i >= 0 && i < 3).forEach(mount);
      strip.style.transform = "translateX(" + -468 * window.shown + "px)";
      setTimeout(() => {
        [...strip.children].forEach((slide, i) => {
          if (Math.abs(i - window.shown) > 1) slide.innerHTML = "";
        });
      }, ${SLIDE_MS} + 50);
    };
    window.goTo(1);
    strip.style.transition = "none";
    strip.offsetWidth;
    strip.style.transition = "transform ${SLIDE_MS}ms linear";
    let startX = null;
    viewport.addEventListener("pointerdown", (event) => (startX = event.clientX));
    viewport.addEventListener("pointerup", (event) => {
      if (startX !== null && Math.abs(event.clientX - startX) > 60) {
        window.goTo(window.shown + (event.clientX < startX ? 1 : -1));
      }
      startX = null;
    });
  }

  render();
</script>`;

// Where an element's middle is, in page coordinates.
const centerOf = (id) => {
  const { left, top, width, height } = document.getElementById(id).getBoundingClientRect();
  return [left + width / 2, top + height / 2];
};

const readState = () => ({
  path: location.pathname,
  route: window.route,
  nav: window.nav,
  clicks: window.clicks
});

const playedSeconds = (id) =>
  new Promise((resolve) => {
    const video = document.getElementById(id);
    const start = video.currentTime;
    setTimeout(() => resolve(video.currentTime - start), 600);
  });

const pointAt = (id, fx, fy) => {
  const { left, top, width, height } = document.getElementById(id).getBoundingClientRect();
  return [left + width * fx, top + height * fy];
};

// The points of the shared story card that a user can press: its middle, near its top, and
// the bottom strip where the player controls sit while the pointer is over the video.
const CARD_POINTS = [
  ["middle", 0.5, 0.5],
  ["top", 0.5, 0.1],
  ["bottom centre", 0.5, 0.97],
  ["bottom left", 0.1, 0.95],
  ["bottom right", 0.9, 0.95]
];

const cases = [
  ...CARD_POINTS.map(([where, fx, fy]) => ({
    name: `a shared story in a direct message opens and stays open when clicked at its ${where}`,
    url: `${APP_ORIGIN}${DM_PATH}`,
    run: async (page) => {
      const point = await page.evaluate(pointAt, "story-card", fx, fy);
      await page.hover(point);
      await page.click(point);
      await delay(SETTLE_MS);
      // The pointer moves a little over the story, as a hand does after a click.
      await page.mouse("mouseMoved", [point[0] + 4, point[1] + 3]);
      await delay(SETTLE_MS);
      return page.evaluate(readState);
    },
    expected: { path: STORY_PATH, route: "story", nav: [STORY_HREF], clicks: {} }
  })),
  {
    name: "feed video: like, comment, share, save and the caption under the frame take their clicks",
    url: `${APP_ORIGIN}/`,
    run: async (page) => {
      await page.hover(await page.evaluate(pointAt, "post-link", 0.5, 0.9));
      const shown = await page.host();
      for (const id of ["like", "comment", "share", "save", "caption"]) {
        await page.click(await page.evaluate(centerOf, id));
      }
      return {
        controlsAboveRow: shown.top + shown.height <= 555,
        ...(await page.evaluate(readState))
      };
    },
    expected: {
      controlsAboveRow: true,
      path: "/",
      route: "feed",
      nav: [],
      clicks: { like: 1, comment: 1, share: 1, save: 1, caption: 1 }
    }
  },
  {
    name: "feed video: the controls pause and resume it without opening the post",
    url: `${APP_ORIGIN}/`,
    run: async (page) => {
      await page.hover(await page.evaluate(pointAt, "post-link", 0.5, 0.9));
      await page.click(await page.control(".play"));
      const paused = await page.evaluate(() => document.getElementById("video").paused);
      await page.click(await page.control(".play"));
      const resumed = await page.evaluate(() => !document.getElementById("video").paused);
      return { paused, resumed, ...(await page.evaluate(readState)) };
    },
    expected: { paused: true, resumed: true, path: "/", route: "feed", nav: [], clicks: {} }
  },
  {
    name: "carousel: after a swipe the controls follow the new video and the like button works",
    url: `${APP_ORIGIN}/p/carousel/`,
    run: async (page) => {
      await page.hover([450, 300]);
      await page.mouse("mousePressed", [450, 300], 1);
      await page.mouse("mouseMoved", [300, 300], 1);
      await page.mouse("mouseMoved", [150, 300], 1);
      await page.mouse("mouseReleased", [150, 300]);
      await delay(SLIDE_MS + 300);
      await page.hover([160, 300]);
      const shown = await page.host();
      await page.click(await page.evaluate(centerOf, "like"));
      return {
        shown: await page.evaluate(() => window.shown),
        controlsOnViewport: shown.display === "block" && shown.left === 100 && shown.width === 468,
        controlsAboveRow: shown.top + shown.height <= 635,
        clicks: (await page.evaluate(readState)).clicks
      };
    },
    expected: { shown: 2, controlsOnViewport: true, controlsAboveRow: true, clicks: { like: 1 } }
  },
  {
    name: "reel: plays, gets the controls, pauses from them, and its action button takes a click",
    url: `${APP_ORIGIN}/reels/abc/`,
    run: async (page) => {
      const played = await page.evaluate(playedSeconds, "video");
      await page.hover(await page.evaluate(pointAt, "video", 0.5, 0.5));
      const shown = await page.host();
      await page.click(await page.control(".play"));
      const paused = await page.evaluate(() => document.getElementById("video").paused);
      await page.click(await page.evaluate(centerOf, "like"));
      return {
        playing: played > MIN_PLAYED_SECONDS,
        controlsOnReel: shown.display === "block" && shown.width === 419,
        paused,
        clicks: (await page.evaluate(readState)).clicks
      };
    },
    expected: { playing: true, controlsOnReel: true, paused: true, clicks: { like: 1 } }
  },
  {
    name: "a tab in the background keeps the page visible, focused and its video playing",
    url: `${APP_ORIGIN}/`,
    background: true,
    run: async (page, { sendToBackground, bringBack }) => {
      await page.click(
        await page.evaluate(pointAt, "post-link", 0.5, 0.3).then(([x, y]) => [x, y + 150])
      );
      await page.evaluate(() => (window.nav.length = 0));
      await sendToBackground();
      await delay(SETTLE_MS);
      const state = await page.evaluate(() => ({
        hidden: document.hidden,
        visibilityState: document.visibilityState,
        hasFocus: document.hasFocus(),
        listened: window.listened,
        paused: document.getElementById("video").paused
      }));
      await bringBack();
      return state;
    },
    expected: {
      hidden: false,
      visibilityState: "visible",
      hasFocus: true,
      listened: { visibilitychange: 0, blur: 0 },
      paused: false
    }
  },
  {
    name: "animation frames requested in a background tab run there, except cancelled ones",
    url: `${APP_ORIGIN}/`,
    background: true,
    run: async (page, { sendToBackground, bringBack }) => {
      await sendToBackground();
      await delay(SETTLE_MS);
      await page.evaluate(() => {
        window.frames = { ran: 0, cancelledRan: 0, afterReturn: 0 };
        for (let i = 0; i < 20; i++) {
          requestAnimationFrame(() => window.frames.ran++);
        }
        cancelAnimationFrame(requestAnimationFrame(() => window.frames.cancelledRan++));
        cancelAnimationFrame(String(requestAnimationFrame(() => window.frames.cancelledRan++)));
      });
      await delay(BACKGROUND_FRAME_WAIT_MS);
      const { ran, cancelledRan } = await page.evaluate(() => window.frames);
      await page.evaluate(() => {
        requestAnimationFrame(() => window.frames.afterReturn++);
      });
      await bringBack();
      await delay(SETTLE_MS);
      const { afterReturn } = await page.evaluate(() => window.frames);
      return { ran, cancelledRan, afterReturn };
    },
    expected: { ran: 20, cancelledRan: 0, afterReturn: 1 }
  },
  {
    name: "media fetches wait in a background tab with nothing playing and run once it is shown",
    url: `${APP_ORIGIN}/`,
    background: true,
    run: async (page, { sendToBackground, bringBack }) => {
      await page.evaluate(() =>
        document.querySelectorAll("video").forEach((video) => video.pause())
      );
      await sendToBackground();
      await delay(SETTLE_MS);
      const hidden = await page.evaluate(
        () =>
          new Promise((resolve) => {
            window.mediaSteps = 0;
            window.apiDone = false;
            window.aborted = "";
            const chain = (left) => {
              if (left === 0) return Promise.resolve();
              return fetch("/reel/media.mp4").then(() => {
                window.mediaSteps++;
                return chain(left - 1);
              });
            };
            chain(5);
            fetch("/api/ping").then(() => (window.apiDone = true));
            const controller = new AbortController();
            fetch("/reel/media.mp4", { signal: controller.signal }).catch((error) => {
              window.aborted = error.name;
            });
            controller.abort();
            setTimeout(
              () =>
                resolve({
                  mediaSteps: window.mediaSteps,
                  apiDone: window.apiDone,
                  aborted: window.aborted
                }),
              600
            );
          })
      );
      await bringBack();
      await delay(SETTLE_MS);
      const shown = await page.evaluate(() => window.mediaSteps);
      return { ...hidden, shown };
    },
    expected: { mediaSteps: 0, apiDone: true, aborted: "AbortError", shown: 5 }
  },
  {
    name: "media fetches still run in a background tab while a video plays",
    url: `${APP_ORIGIN}/`,
    background: true,
    run: async (page, { sendToBackground, bringBack }) => {
      await page.click(
        await page.evaluate(pointAt, "post-link", 0.5, 0.3).then(([x, y]) => [x, y + 150])
      );
      await delay(400);
      await sendToBackground();
      await delay(SETTLE_MS);
      const hidden = await page.evaluate(
        () =>
          new Promise((resolve) => {
            window.mediaSteps = 0;
            const chain = (left) => {
              if (left === 0) return Promise.resolve();
              return fetch("/reel/media.mp4").then(() => {
                window.mediaSteps++;
                return chain(left - 1);
              });
            };
            chain(3);
            setTimeout(() => {
              const video = document.querySelector("video");
              resolve({
                mediaSteps: window.mediaSteps,
                playing: !video.paused && video.readyState >= 1
              });
            }, 600);
          })
      );
      await bringBack();
      return hidden;
    },
    expected: { mediaSteps: 3, playing: true }
  },
  {
    name: "a video that has not loaded still holds media fetches in a background tab",
    url: `${APP_ORIGIN}/`,
    background: true,
    run: async (page, { sendToBackground, bringBack }) => {
      await page.evaluate(() =>
        document.querySelectorAll("video").forEach((video) => video.pause())
      );
      await sendToBackground();
      await delay(SETTLE_MS);
      const hidden = await page.evaluate(
        (wait) =>
          new Promise((resolve) => {
            const unloaded = document.createElement("video");
            unloaded.muted = true;
            unloaded.src = "/reel/unloaded.mp4";
            document.body.append(unloaded);
            unloaded.play().catch(() => {});
            window.mediaSteps = 0;
            const chain = (left) => {
              if (left === 0) return Promise.resolve();
              return fetch("/reel/media.mp4").then(() => {
                window.mediaSteps++;
                return chain(left - 1);
              });
            };
            chain(5);
            setTimeout(
              () =>
                resolve({
                  paused: unloaded.paused,
                  readyState: unloaded.readyState,
                  mediaSteps: window.mediaSteps
                }),
              wait
            );
          }),
        MEDIA_FETCH_WAIT_MS
      );
      await bringBack();
      await delay(SETTLE_MS);
      const shown = await page.evaluate(() => window.mediaSteps);
      return { ...hidden, shown };
    },
    expected: { paused: false, readyState: 0, mediaSteps: 0, shown: 5 }
  },
  {
    name: "starting playback in a background tab releases held media fetches",
    url: `${APP_ORIGIN}/`,
    background: true,
    run: async (page, { sendToBackground, bringBack }) => {
      await page.click(
        await page.evaluate(pointAt, "post-link", 0.5, 0.3).then(([x, y]) => [x, y + 150])
      );
      await delay(SETTLE_MS);
      await page.evaluate(() =>
        document.querySelectorAll("video").forEach((video) => video.pause())
      );
      await sendToBackground();
      await delay(SETTLE_MS);
      const hidden = await page.evaluate(
        (wait) =>
          new Promise((resolve) => {
            window.mediaSteps = 0;
            const chain = (left) => {
              if (left === 0) return Promise.resolve();
              return fetch("/reel/media.mp4").then(() => {
                window.mediaSteps++;
                return chain(left - 1);
              });
            };
            chain(5);
            setTimeout(() => {
              const held = window.mediaSteps;
              const video = document.querySelector("video");
              video.muted = false;
              video.play().catch(() => {});
              setTimeout(
                () =>
                  resolve({
                    held,
                    released: window.mediaSteps,
                    playing: !video.paused && !video.ended && video.readyState >= 1
                  }),
                wait
              );
            }, wait);
          }),
        MEDIA_FETCH_WAIT_MS
      );
      await bringBack();
      return hidden;
    },
    expected: { held: 0, released: 5, playing: true }
  },
  {
    name: "the same app without the extension sees the tab hidden and pauses its video",
    url: `${CONTROL_ORIGIN}/`,
    background: true,
    run: async (page, { sendToBackground, bringBack }) => {
      await sendToBackground();
      await delay(SETTLE_MS);
      const state = await page.evaluate(() => ({
        hidden: document.hidden,
        paused: document.getElementById("video").paused
      }));
      await bringBack();
      return state;
    },
    expected: { hidden: true, paused: true }
  }
];

async function runCase(browser, client, testCase) {
  const { Page, Runtime } = client;
  const errors = [];
  const unsubscribeErrors = Runtime.exceptionThrown(({ exceptionDetails }) => {
    errors.push((exceptionDetails.exception?.description || exceptionDetails.text).split("\n")[0]);
  });
  try {
    const loaded = Page.loadEventFired();
    await Page.navigate({ url: testCase.url });
    await loaded;
    await delay(400);
    const page = testPage(client, errors, () => {});
    const actual = await testCase.run(page, {
      async sendToBackground() {
        browser.other = await CDP({
          port: browser.port,
          target: (await CDP.New({ port: browser.port, url: "about:blank" })).id
        });
        await browser.other.Page.bringToFront();
      },
      async bringBack() {
        await Page.bringToFront();
        await browser.other.close();
      }
    });
    return { actual, errors };
  } finally {
    unsubscribeErrors();
  }
}

async function main() {
  const { port, stop } = await startChrome();
  const browser = { port };
  let client;
  let failed = 0;
  const refused = [];
  try {
    client = await CDP({ port, target: (await CDP.List({ port })).find((t) => t.type === "page") });
    const body = Buffer.from(shell.replace("${STORY_HREF}", STORY_HREF)).toString("base64");
    // Every request is answered here. Those to the app hosts get the app, anything else is
    // refused, so a run can never reach the real instagram.com or any other host.
    client.Fetch.requestPaused(({ requestId, request }) => {
      const url = new URL(request.url);
      const host = `${url.protocol}//${url.host}`;
      if (host === APP_ORIGIN || host === CONTROL_ORIGIN) {
        // A media load that never finishes, for a video that stays at readyState 0.
        if (url.pathname === "/reel/unloaded.mp4") {
          return;
        }
        const media = url.pathname.endsWith(".mp4");
        return client.Fetch.fulfillRequest({
          requestId,
          responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: media ? "video/mp4" : "text/html" }],
          body: media ? "" : body
        });
      }
      refused.push(request.url);
      return client.Fetch.failRequest({ requestId, errorReason: "BlockedByClient" });
    });
    await Promise.all([
      client.Page.enable(),
      client.Runtime.enable(),
      client.Page.addScriptToEvaluateOnNewDocument({ source: pageHelpers }),
      client.Fetch.enable({ patterns: [{ urlPattern: "http*" }] })
    ]);
    for (const testCase of cases) {
      const { actual, errors } = await runCase(browser, client, testCase);
      const ok = JSON.stringify(actual) === JSON.stringify(testCase.expected) && !errors.length;
      failed += ok ? 0 : 1;
      console.log(`${ok ? "ok  " : "FAIL"} ${testCase.name}`);
      if (!ok) {
        console.log(`     expected ${JSON.stringify(testCase.expected)}`);
        console.log(`     actual   ${JSON.stringify(actual)}`);
        if (errors.length) {
          console.log(`     page errors ${JSON.stringify(errors)}`);
        }
      }
    }
    if (refused.length) {
      failed += 1;
      console.log(`FAIL requests left the app hosts: ${JSON.stringify(refused)}`);
    }
  } finally {
    await client?.close();
    await stop();
  }
  if (failed) {
    console.error(`${failed} of ${cases.length} failed`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
