// Loads the extension into headless Chromium, serves fixture pages at instagram.com URLs so
// the content scripts run, drives the pointer over them and checks what the controls do.
const CDP = require("chrome-remote-interface");
const { delay, pageHelpers, startChrome, testPage } = require("./lib/browser");

const PAGE_URL = "https://www.instagram.com/igbp-test/";
const STORY_URL = "https://www.instagram.com/stories/igbp-test/1/";

const videoStyle = (left, top, width, height) =>
  `position: absolute; left: ${left}px; top: ${top}px; width: ${width}px; height: ${height}px; background: #345;`;

const page = (body) => `<!doctype html>
<body style="margin: 0; background: #000">
  ${body}
</body>`;

const feedVideo = `<video id="video" style="${videoStyle(100, 50, 468, 585)}"></video>`;

// A playing video, muted as Instagram starts it, fed from a canvas instead of a file.
const playMuted = `<script>
  {
    const video = document.getElementById("video");
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    setInterval(() => context.fillRect(0, 0, 1, 1), 50);
    video.srcObject = canvas.captureStream(20);
    video.muted = true;
    video.addEventListener("playing", () => (window.playing = true));
    video.play();
  }
</script>`;

// Instagram's player controller where the extension finds it: in a React hook's state on
// the video's fiber. "without" leaves methods out, as a future Instagram build might.
const fakeController = (qualities, without = []) => `<script>
  {
    const video = document.getElementById("video");
    const controller = {
      getCurrentState: () => ({
        availableVideoQualities: ${JSON.stringify(qualities)},
        selectedVideoQuality: "notselected",
        currentVideoQuality: "${qualities[0]}"
      }),
      internal_getVideoElement: () => video,
      selectVideoQuality() {},
      seek: (seconds) => (video.currentTime = seconds),
      play: () => video.play(),
      pause: () => video.pause(),
      setMuted: (muted) => (video.muted = muted)
    };
    for (const name of ${JSON.stringify(without)}) {
      delete controller[name];
    }
    video.__reactFiber$test = { memoizedState: { memoizedState: controller, next: null } };
  }
</script>`;

// The reels viewer: a list of reels left in the page under the viewer's solid background,
// and the reel being watched on top of it.
const reelsViewer = page(`
  <main><video id="hidden" style="${videoStyle(100, 50, 468, 585)}"></video></main>
  <div style="position: fixed; inset: 0; background: rgb(12 16 20)">
    <video id="shown" style="${videoStyle(636, 1, 419, 748)}"></video>
  </div>`);

// A video under a half-transparent overlay, like Instagram's gradients, is still seen.
const dimmedVideo = page(`
  ${feedVideo}
  <div style="position: fixed; inset: 0; background: rgb(0 0 0 / 40%)"></div>`);

// Adds videos the way Instagram's player does: a MediaSource behind a blob: URL that is
// never revoked. The page keeps no reference to either.
const REMOVED_VIDEOS = 5;
// Longer than the controls stay up, and follow the pointer, after its last move.
const CONTROLS_GONE_MS = 3500;
const mediaSourcePage = page(`<script>
  window.addVideo = async () => {
    const video = document.createElement("video");
    const source = new MediaSource();
    video.src = URL.createObjectURL(source);
    document.body.append(video);
    await new Promise((resolve) => source.addEventListener("sourceopen", resolve, { once: true }));
    source.addSourceBuffer('video/webm; codecs="vp8"');
    return { video, source };
  };
</script>`);

const dialogOver = (left) =>
  page(`
  ${feedVideo}
  <div aria-modal="true" style="position: fixed; left: ${left}px; top: 100px; width: 500px; height: 500px; background: #fff"></div>`);

// A story with its reply box: a bordered pill around a borderless text box, 16 px above
// the bottom of the story.
const replyBox = `<div style="position: absolute; left: 16px; right: 16px; bottom: 16px; height: 44px; border: 1px solid #fff; border-radius: 22px">
  <textarea style="width: 200px; height: 20px; border: 0; background: transparent"></textarea>
</div>`;

const story = page(`
  <section style="position: absolute; left: 400px; top: 20px; width: 400px; height: 560px">
    <div id="wrap" style="position: absolute; inset: 0">
      <video id="video" style="width: 100%; height: 100%; background: #345"></video>
    </div>
    ${replyBox}
  </section>`);

const shortStory = page(`
  <section id="story" style="position: absolute; left: 400px; top: 100px; width: 300px; height: 180px">
    <video id="video" style="width: 100%; height: 100%; background: #345"></video>
  </section>`);

const hoverAndRead = (point) => async (page) => {
  await page.hover(point);
  return page.host();
};

// A video element larger than the frame Instagram shows, which an ancestor clips, with the
// like row and caption under the frame.
const croppedPost = (videoLeft, videoWidth) =>
  page(`
  <div style="position: absolute; left: 100px; top: 50px; width: 468px; height: 500px; overflow: hidden">
    <video id="video" style="position: absolute; left: ${videoLeft}px; top: 0; width: ${videoWidth}px; height: 585px; background: #345"></video>
  </div>
  <div id="like" style="position: absolute; left: 100px; top: 585px; width: 60px; height: 40px"></div>
  <div id="caption" style="position: absolute; left: 100px; top: 630px; width: 300px; height: 30px"></div>`);

// What is on top at the middle of the like button and the caption, by element id.
const topIds = () =>
  ["like", "caption"].map((id) => {
    const { left, top, width, height } = document.getElementById(id).getBoundingClientRect();
    return document.elementFromPoint(left + width / 2, top + height / 2).id || "other";
  });

const hoverThenHitTest = (point) => async (page) => {
  await page.hover(point);
  return { host: await page.host(), top: await page.evaluate(topIds) };
};

// A carousel like Instagram's: slides in a row inside an overflow-hidden viewport, moved
// with a transform, mounted when they are next to the one shown and unmounted later. Slides
// 1 and 2 hold videos with Instagram's mute button in the bottom-right corner.
const NEXT_BUTTON = [545, 335];
// Where the slid-away video's full screen button sits, just left of the frame.
const CONTROLS_LEFT_OF_FRAME = [72, 611];
const SLIDE_MS = 500;
const SLOW_SLIDE_MS = 1000;
const LEFT_EDGE_OF_FRAME = [110, 300];
const FOLLOW_WINDOW_MS = 2500;

const carouselSlidingFor = (slideMs) =>
  page(`
  <div id="viewport" style="position: absolute; left: 100px; top: 50px; width: 468px; height: 585px; overflow: hidden">
    <div id="strip" style="display: flex; width: 1404px; height: 100%; transition: transform ${slideMs}ms linear"></div>
    <button id="next" style="position: absolute; right: 8px; top: 270px; width: 30px; height: 30px"></button>
  </div>
  <div id="like" style="position: absolute; left: 100px; top: 645px; width: 60px; height: 40px"></div>
  <div id="caption" style="position: absolute; left: 100px; top: 690px; width: 300px; height: 30px"></div>
  <script>
    const strip = document.getElementById("strip");
    const hasVideo = [false, true, true];
    let shown = 0;
    function mount(index) {
      if (strip.children[index].firstChild) return;
      strip.children[index].innerHTML = hasVideo[index]
        ? '<video style="width: 468px; height: 585px; background: #345; display: block"></video>' +
          '<div class="mute" style="position: absolute; right: 12px; bottom: 12px; width: 28px; height: 28px"></div>'
        : '<div style="width: 468px; height: 585px; background: #543"></div>';
    }
    for (let i = 0; i < 3; i++) {
      const slide = document.createElement("div");
      slide.style.cssText = "position: relative; flex: none; width: 468px; height: 585px";
      strip.append(slide);
    }
    window.goTo = (index) => {
      shown = index;
      [index - 1, index, index + 1].filter((i) => i >= 0 && i < 3).forEach(mount);
      strip.style.transform = "translateX(" + -468 * index + "px)";
      setTimeout(() => {
        [...strip.children].forEach((slide, i) => {
          if (Math.abs(i - shown) > 1) slide.innerHTML = "";
        });
      }, ${slideMs} + 50);
    };
    window.goTo(1);
    strip.style.transition = "none";
    strip.offsetWidth;
    strip.style.transition = "transform ${slideMs}ms linear";
    document.getElementById("next").addEventListener("click", () => window.goTo(shown + 1));
  </script>`);
const carousel = carouselSlidingFor(300);

const cases = [
  {
    name: "a replaced feed does not inherit a hover at the same coordinates",
    html: page(feedVideo),
    run: async (page) => {
      await page.hover([300, 300]);
      const before = await page.host();
      await page.evaluate(() => {
        const old = document.getElementById("video");
        old.replaceWith(old.cloneNode());
      });
      await delay(300);
      const after = await page.host();
      await page.hover([301, 300]);
      return [before.display, after.display, (await page.host()).display];
    },
    expected: ["block", "none", "block"]
  },
  {
    name: "after flicking to the next carousel slide, the controls move to its video under the still pointer",
    html: carousel,
    run: async (page) => {
      await page.hover([300, 300]);
      await page.click(NEXT_BUTTON);
      await delay(SLIDE_MS + 200);
      return {
        host: await page.host(),
        controlsLeftOfFrame: await page.evaluate(
          (point) => document.elementFromPoint(...point) === window.testHost(),
          CONTROLS_LEFT_OF_FRAME
        ),
        hiddenOnSlide: await page.evaluate(() => {
          const hidden = document.querySelector("[data-igbp-hidden]");
          return (
            hidden && [...document.getElementById("strip").children].indexOf(hidden.parentElement)
          );
        })
      };
    },
    expected: {
      host: { display: "block", left: 100, top: 50, width: 468, height: 585 },
      controlsLeftOfFrame: false,
      hiddenOnSlide: 2
    }
  },
  {
    name: "reel under the pointer gets the controls at its box",
    html: reelsViewer,
    run: hoverAndRead([800, 400]),
    expected: { display: "block", left: 636, top: 1, width: 419, height: 748 }
  },
  {
    name: "video under the reels viewer's solid background gets no controls",
    html: reelsViewer,
    run: hoverAndRead([300, 300]),
    expected: { display: "none" }
  },
  {
    name: "video under a half-transparent overlay gets the controls",
    html: dimmedVideo,
    run: hoverAndRead([300, 300]),
    expected: { display: "block", left: 100, top: 50, width: 468, height: 585 }
  },
  {
    name: "a solid layer covering a video hides showing controls, and they return when it leaves",
    html: page(feedVideo),
    run: async (page) => {
      await page.hover([300, 300]);
      const before = (await page.host()).display;
      await page.evaluate(() => {
        const cover = document.createElement("div");
        cover.id = "cover";
        cover.style.cssText = "position: fixed; inset: 0; background: #000";
        document.body.append(cover);
      });
      await delay(600);
      const covered = (await page.host()).display;
      await page.evaluate(() => document.getElementById("cover").remove());
      await delay(400);
      return { before, covered, restored: (await page.host()).display };
    },
    expected: { before: "block", covered: "none", restored: "block" }
  },
  {
    name: "video under part of an open post's dialog gets no controls",
    html: dialogOver(300),
    run: hoverAndRead([150, 300]),
    expected: { display: "none" }
  },
  {
    name: "video beside a dialog that leaves it uncovered gets the controls",
    html: dialogOver(700),
    run: hoverAndRead([300, 300]),
    expected: { display: "block", left: 100, top: 50, width: 468, height: 585 }
  },
  {
    name: "story controls end above the reply box, as far above it as it is from the bottom",
    url: STORY_URL,
    html: story,
    run: hoverAndRead([600, 300]),
    expected: { display: "block", left: 400, top: 20, width: 400, height: 482 }
  },
  {
    name: "Instagram's button in a bottom corner is hidden while the controls show",
    html: page(`${feedVideo}
      <button id="corner" style="position: absolute; left: 110px; top: 585px; width: 40px; height: 40px"></button>`),
    run: async (page) => {
      await page.hover([300, 300]);
      return page.evaluate(() =>
        document.getElementById("corner").hasAttribute("data-igbp-hidden")
      );
    },
    expected: true
  },
  {
    name: "controls on a video taller than its frame stop at the frame, and the like row below is clickable",
    html: croppedPost(0, 468),
    run: hoverThenHitTest([300, 300]),
    expected: {
      host: { display: "block", left: 100, top: 50, width: 468, height: 500 },
      top: ["like", "caption"]
    }
  },
  {
    name: "controls on a video wider than its frame stop at the frame's sides",
    html: croppedPost(-60, 588),
    run: hoverThenHitTest([300, 300]),
    expected: {
      host: { display: "block", left: 100, top: 50, width: 468, height: 500 },
      top: ["like", "caption"]
    }
  },
  {
    name: "a carousel slide moving under a pointer on its departing side still ends with controls",
    html: carouselSlidingFor(SLOW_SLIDE_MS),
    run: async (page) => {
      await page.hover(LEFT_EDGE_OF_FRAME);
      await page.evaluate(() => window.goTo(2));
      await delay(SLOW_SLIDE_MS + 400);
      return page.host();
    },
    expected: { display: "block", left: 100, top: 50, width: 468, height: 585 }
  },
  {
    name: "controls do not come back to a video that arrives under a still pointer after the follow window",
    html: carousel,
    run: async (page) => {
      await page.hover([300, 300]);
      await page.evaluate(() => window.goTo(0));
      await delay(FOLLOW_WINDOW_MS + 500);
      await page.evaluate(() => window.goTo(1));
      await delay(SLIDE_MS);
      return page.host();
    },
    expected: { display: "none" }
  },
  {
    name: "controls do not follow the pointer past the follow window while the pointer rests on them",
    html: carousel,
    run: async (page) => {
      await page.hover([300, 300]);
      await page.hover(await page.control(".play"));
      await page.evaluate(() => window.goTo(0));
      await delay(FOLLOW_WINDOW_MS + 500);
      await page.evaluate(() => window.goTo(1));
      await delay(SLIDE_MS);
      return page.host();
    },
    expected: { display: "none" }
  },
  {
    name: "a scrolled page whose body has overflow set does not clip the controls",
    html: `<!doctype html><html style="height: 100%"><body style="margin: 0; height: 100%; overflow-y: scroll; background: #000">
      <video id="video" style="position: absolute; left: 100px; top: 1000px; width: 468px; height: 585px; background: #345"></video>
      <div style="height: 3000px"></div></body></html>`,
    run: async (page) => {
      await page.evaluate(() => window.scrollTo(0, 800));
      await delay(100);
      return hoverAndRead([300, 400])(page);
    },
    expected: { display: "block", left: 100, top: 200, width: 468, height: 585 }
  },
  {
    name: "a playing muted video gets its sound after the first click on the page",
    html: page(feedVideo + playMuted),
    run: async (page) => {
      await page.waitForPlaying();
      await page.click([1500, 850]);
      return page.evaluate(() => document.getElementById("video").muted);
    },
    expected: false
  },
  {
    name: "a click before the controls load still gives the playing video its sound",
    html: page(`${feedVideo}${playMuted}<script src="held.js"></script>`),
    hold: "held.js",
    run: async (page) => {
      await page.waitForPlaying();
      await page.click([1500, 850]);
      await page.release();
      await delay(1500);
      return page.evaluate(() => document.getElementById("video").muted);
    },
    expected: false
  },
  {
    name: "volume slid down to 0 mutes, and Instagram's own unmute brings back the volume from before",
    html: page(feedVideo),
    run: async (page) => {
      await page.hover([300, 300]);
      await page.hover(await page.control(".mute"));
      const rail = await page.box(".volume-rail");
      await page.mouse("mousePressed", [rail.x, rail.y], 1);
      for (let y = rail.y; y <= rail.bottom + 12; y += 6) {
        await page.mouse("mouseMoved", [rail.x, y], 1);
      }
      await page.mouse("mouseReleased", [rail.x, rail.bottom + 12]);
      return page.evaluate(async () => {
        const video = document.getElementById("video");
        const mutedBySlide = video.muted;
        video.muted = false;
        await new Promise((resolve) => setTimeout(resolve, 50));
        return { mutedBySlide, muted: video.muted, volume: video.volume };
      });
    },
    expected: { mutedBySlide: true, muted: false, volume: 1 }
  },
  {
    name: "Instagram resetting one video's volume many times doesn't stop the next keeping yours",
    html: page(`${feedVideo}<video id="next" style="${videoStyle(700, 50, 468, 585)}"></video>`),
    run: async (page) => {
      await page.hover([300, 300]);
      await page.hover(await page.control(".mute"));
      await page.click(await page.control(".volume-rail"));
      return page.evaluate(async () => {
        const wait = () => new Promise((resolve) => setTimeout(resolve, 30));
        const video = document.getElementById("video");
        const next = document.getElementById("next");
        const chosen = video.volume;
        for (let i = 0; i < 21; i++) {
          video.volume = 1;
          await wait();
        }
        next.volume = 0.9;
        await wait();
        return Math.abs(next.volume - chosen) < 0.01;
      });
    },
    expected: true
  },
  {
    name: "dragging the seek line while the video leaves the page throws nothing",
    html: page(feedVideo),
    run: async (page) => {
      await page.hover([300, 300]);
      const [x, y] = await page.control(".progress");
      await page.mouse("mouseMoved", [x, y]);
      await page.mouse("mousePressed", [x, y], 1);
      await page.evaluate(() => document.getElementById("video").remove());
      await delay(150);
      await page.mouse("mouseMoved", [x + 40, y], 1);
      await page.mouse("mouseReleased", [x + 40, y]);
      return page.errors;
    },
    expected: []
  },
  {
    name: "dragging the volume while the video leaves the page throws nothing",
    html: page(feedVideo),
    run: async (page) => {
      await page.hover([300, 300]);
      await page.hover(await page.control(".mute"));
      const rail = await page.box(".volume-rail");
      await page.mouse("mousePressed", [rail.x, rail.y], 1);
      await page.evaluate(() => document.getElementById("video").remove());
      await delay(150);
      await page.mouse("mouseMoved", [rail.x, rail.y + 10], 1);
      await page.mouse("mouseReleased", [rail.x, rail.y + 10]);
      return page.errors;
    },
    expected: []
  },
  {
    name: "a seek drag whose video leaves the page lets the controls follow the next video",
    html: page(`${feedVideo}<video id="next" style="${videoStyle(700, 50, 468, 585)}"></video>`),
    run: async (page) => {
      await page.hover([300, 300]);
      const [x, y] = await page.control(".progress");
      await page.mouse("mouseMoved", [x, y]);
      await page.mouse("mousePressed", [x, y], 1);
      await page.evaluate(() => document.getElementById("video").remove());
      await delay(150);
      await page.mouse("mouseMoved", [900, 300], 1);
      await delay(150);
      const host = await page.host();
      await page.mouse("mouseReleased", [900, 300]);
      return host;
    },
    expected: { display: "block", left: 700, top: 50, width: 468, height: 585 }
  },
  {
    name: "a volume drag whose video leaves the page lets the controls follow the next video",
    html: page(`${feedVideo}<video id="next" style="${videoStyle(700, 50, 468, 585)}"></video>`),
    run: async (page) => {
      await page.hover([300, 300]);
      await page.hover(await page.control(".mute"));
      const rail = await page.box(".volume-rail");
      await page.mouse("mousePressed", [rail.x, rail.y], 1);
      await page.evaluate(() => document.getElementById("video").remove());
      await delay(150);
      await page.mouse("mouseMoved", [900, 300], 1);
      await delay(150);
      const host = await page.host();
      await page.mouse("mouseReleased", [900, 300]);
      return host;
    },
    expected: { display: "block", left: 700, top: 50, width: 468, height: 585 }
  },
  {
    name: "controls hide after a volume drag is released outside them",
    html: page(feedVideo),
    run: async (page) => {
      await page.hover([300, 300]);
      await page.hover(await page.control(".mute"));
      const rail = await page.box(".volume-rail");
      await page.mouse("mouseMoved", [rail.x, rail.y]);
      await page.mouse("mousePressed", [rail.x, rail.y], 1);
      await page.mouse("mouseMoved", [900, 700], 1);
      await page.mouse("mouseReleased", [900, 700]);
      await delay(CONTROLS_GONE_MS);
      return (await page.host()).display;
    },
    expected: "none"
  },
  {
    name: "a story footer appearing under short controls hides them without errors",
    url: STORY_URL,
    html: shortStory,
    run: async (page) => {
      await page.hover([550, 150]);
      await page.evaluate(() => {
        const footer = document.createElement("textarea");
        footer.style.cssText =
          "position: absolute; left: 10px; bottom: 0; width: 200px; height: 40px";
        document.getElementById("story").append(footer);
      });
      await delay(600);
      return { host: (await page.host()).display, errors: page.errors };
    },
    expected: { host: "none", errors: [] }
  },
  {
    name: "controls return when a short story's footer leaves under a still pointer",
    url: STORY_URL,
    html: shortStory,
    run: async (page) => {
      await page.hover([550, 150]);
      const before = (await page.host()).display;
      await page.evaluate(() => {
        const footer = document.createElement("textarea");
        footer.id = "footer";
        footer.style.cssText =
          "position: absolute; left: 10px; bottom: 0; width: 200px; height: 40px";
        document.getElementById("story").append(footer);
      });
      await delay(600);
      const hidden = (await page.host()).display;
      await page.evaluate(() => document.getElementById("footer").remove());
      await delay(400);
      return { before, hidden, restored: (await page.host()).display };
    },
    expected: { before: "block", hidden: "none", restored: "block" }
  },
  {
    name: "a bar fixed over the video's bottom edge keeps its links, and the video gets no controls",
    html: page(`${feedVideo}
      <nav style="position: fixed; left: 0; right: 0; top: 600px; height: 60px; background: #fff">
        <a id="link" href="#" style="display: inline-block; width: 48px; height: 48px; margin-left: 110px"></a>
      </nav>`),
    run: async (page) => {
      await page.hover([300, 300]);
      return {
        host: (await page.host()).display,
        linkHidden: await page.evaluate(() =>
          document.getElementById("link").hasAttribute("data-igbp-hidden")
        )
      };
    },
    expected: { host: "none", linkHidden: false }
  },
  {
    name: "the quality menu stays inside a short video",
    html: page(
      `<video id="video" style="${videoStyle(100, 300, 468, 263)}"></video>` +
        fakeController(["1080p", "720p", "540p", "480p", "360p"])
    ),
    run: async (page) => {
      await page.hover([300, 400]);
      await page.click(await page.control(".settings"));
      await page.click(await page.control(".menu-item"));
      const menu = await page.box(".menu");
      const host = await page.host();
      return menu.top >= host.top;
    },
    expected: true
  },
  {
    name: "a controller missing setMuted leaves the mute button working on the video itself",
    html: page(feedVideo + fakeController(["720p", "480p"], ["setMuted"])),
    run: async (page) => {
      await page.hover([300, 300]);
      await page.click(await page.control(".mute"));
      const muted = await page.evaluate(() => document.getElementById("video").muted);
      return { muted, errors: page.errors };
    },
    expected: { muted: true, errors: [] }
  },
  {
    name: "videos the page removed without revoking their MediaSource URLs are freed",
    html: mediaSourcePage,
    run: async (page) => {
      await page.evaluate(async (count) => {
        window.removed = [];
        for (let i = 0; i < count; i++) {
          const { video, source } = await window.addVideo();
          video.remove();
          window.removed.push(new WeakRef(video), new WeakRef(source));
        }
      }, REMOVED_VIDEOS);
      await page.collectGarbage();
      await delay(100);
      await page.collectGarbage();
      return page.evaluate(() => window.removed.filter((ref) => ref.deref()).length);
    },
    expected: 0
  },
  {
    name: "a removed video the controls were on is freed with the frame around it",
    html: mediaSourcePage,
    run: async (page) => {
      await page.evaluate(
        async (style) => {
          const { video } = await window.addVideo();
          const frame = document.createElement("div");
          frame.style.cssText = `${style} overflow: hidden`;
          video.style.cssText = "width: 100%; height: 100%";
          frame.append(video);
          document.body.append(frame);
          window.removed = [new WeakRef(video), new WeakRef(frame)];
        },
        videoStyle(100, 50, 468, 585)
      );
      await page.hover([300, 300]);
      const shown = (await page.host()).display;
      await page.evaluate(() => window.removed[1].deref().remove());
      await page.mouse("mouseMoved", [1500, 850]);
      await delay(CONTROLS_GONE_MS);
      await page.collectGarbage();
      await delay(100);
      await page.collectGarbage();
      const kept = await page.evaluate(() => window.removed.filter((ref) => ref.deref()).length);
      return { shown, kept };
    },
    expected: { shown: "block", kept: 0 }
  },
  {
    name: "a video on the page keeps its buffers known for quality changes after a garbage collection",
    html: mediaSourcePage,
    run: async (page) => {
      await page.evaluate(async () => {
        (await window.addVideo()).video.id = "video";
      });
      await page.collectGarbage();
      await delay(100);
      await page.collectGarbage();
      return page.evaluate(() => {
        const registry = window[Symbol.for("instagram-background-playback.mediaSources")];
        const { source, buffers } = registry.videoBuffersFor(document.getElementById("video"));
        return { readyState: source?.readyState, buffers: buffers.length };
      });
    },
    expected: { readyState: "open", buffers: 1 }
  },
  {
    name: "full screen story controls reach the bottom of the screen",
    url: STORY_URL,
    html: story,
    run: async (page) => {
      await page.hover([600, 300]);
      await page.click(await page.control(".fullscreen"));
      await delay(300);
      await page.hover([800, 450]);
      await delay(500);
      return page.evaluate(() => ({
        fullscreen: Boolean(document.fullscreenElement),
        gap: Math.round(innerHeight - window.testHost().getBoundingClientRect().bottom)
      }));
    },
    expected: { fullscreen: true, gap: 0 }
  },
  {
    name: "a rejected full screen request leaves the video unmarked",
    html: page(
      `${feedVideo}<script>
        Element.prototype.requestFullscreen = () => Promise.reject(new Error("denied"));
      </script>`
    ),
    run: async (page) => {
      await page.hover([300, 300]);
      await page.click(await page.control(".fullscreen"));
      await delay(100);
      return {
        marked: await page.evaluate(() => document.body.hasAttribute("data-igbp-fullscreen")),
        errors: page.errors
      };
    },
    expected: { marked: false, errors: [] }
  }
];

async function runCase(client, testCase) {
  const { Fetch, Page, Runtime } = client;
  const url = testCase.url || PAGE_URL;
  const errors = [];
  let held = null;
  const unsubscribeFetch = Fetch.requestPaused((event) => {
    if (testCase.hold && event.request.url.endsWith(testCase.hold)) {
      held = event.requestId;
      return;
    }
    Fetch.fulfillRequest({
      requestId: event.requestId,
      responseCode: 200,
      responseHeaders: [{ name: "Content-Type", value: "text/html" }],
      body: Buffer.from(testCase.html).toString("base64")
    });
  });
  const unsubscribeErrors = Runtime.exceptionThrown(({ exceptionDetails }) => {
    errors.push((exceptionDetails.exception?.description || exceptionDetails.text).split("\n")[0]);
  });
  const release = async () => {
    while (!held) {
      await delay(20);
    }
    await Fetch.fulfillRequest({
      requestId: held,
      responseCode: 200,
      responseHeaders: [{ name: "Content-Type", value: "text/javascript" }],
      body: ""
    });
  };
  try {
    const loaded = Page.loadEventFired();
    await Page.navigate({ url });
    if (!testCase.hold) {
      await loaded;
      await delay(300);
    }
    return await testCase.run(testPage(client, errors, release));
  } finally {
    unsubscribeFetch();
    unsubscribeErrors();
  }
}

async function main() {
  const { port, stop } = await startChrome();
  let client;
  let failed = 0;
  try {
    client = await CDP({ port });
    await Promise.all([
      client.Page.enable(),
      client.Runtime.enable(),
      client.Page.addScriptToEvaluateOnNewDocument({ source: pageHelpers }),
      client.Fetch.enable({
        patterns: [{ urlPattern: `${PAGE_URL}*` }, { urlPattern: `${STORY_URL}*` }]
      })
    ]);
    for (const testCase of cases) {
      const actual = await runCase(client, testCase);
      const ok = JSON.stringify(actual) === JSON.stringify(testCase.expected);
      failed += ok ? 0 : 1;
      console.log(`${ok ? "ok  " : "FAIL"} ${testCase.name}`);
      if (!ok) {
        console.log(`     expected ${JSON.stringify(testCase.expected)}`);
        console.log(`     actual   ${JSON.stringify(actual)}`);
      }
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
