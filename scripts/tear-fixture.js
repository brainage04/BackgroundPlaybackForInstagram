(() => {
  const SETTLE_FRAMES = 6;
  const BACKGROUND_SETTLE_MS = 40;
  const FRAME_INTERVAL_MS = 25;
  const SWIPE_DISTANCE_PX = 60;
  const SLIDE_COUNT = 3;
  const PHOTO_SLIDE = 0;
  const DEFAULT_FEED_SLIDE = 1;
  const ACTION_GAP_PX = 8;
  const ACTION_HEIGHT_PX = 40;
  const CLOSE_BOX = { left: 760, top: 20, width: 80, height: 32 };
  const SCROLL_OFFSET_TOP_PX = -80;

  const ROUTES = {
    feed: {
      path: "/",
      left: 100,
      top: 60,
      width: 400,
      height: 400,
      hasCarousel: true,
      hasCornerButton: true,
      hasStoryFooter: false,
      hasClose: false,
      videoLess: false
    },
    story: {
      path: "/stories/offline/1/",
      left: 320,
      top: 30,
      width: 400,
      height: 520,
      hasCarousel: false,
      hasCornerButton: false,
      hasStoryFooter: true,
      hasClose: true,
      videoLess: false
    },
    reels: {
      path: "/reels/offline/",
      left: 200,
      top: 50,
      width: 380,
      height: 460,
      hasCarousel: false,
      hasCornerButton: true,
      hasStoryFooter: false,
      hasClose: false,
      videoLess: false
    },
    profile: {
      path: "/offline/profile/",
      left: 140,
      top: 80,
      width: 420,
      height: 360,
      hasCarousel: false,
      hasCornerButton: false,
      hasStoryFooter: false,
      hasClose: false,
      videoLess: true
    }
  };

  const app = document.createElement("main");
  document.body.append(app);
  document.body.style.margin = "0";
  document.body.style.background = "#000";

  let route = "feed";
  let slide = DEFAULT_FEED_SLIDE;
  let clicks = 0;
  let expectedPlaying = false;
  let renderSeq = 0;
  let nextVideoId = 1;
  let pending = Promise.resolve();
  let deferredGate = null;
  let dragDuringTransitionCount = 0;
  const activeResources = [];

  const currentVideo = () => app.querySelector("#current-video");
  const routeHasVideo = (targetRoute, targetSlide) => {
    const spec = ROUTES[targetRoute];
    if (spec.videoLess) {
      return false;
    }
    if (spec.hasCarousel && targetSlide === PHOTO_SLIDE) {
      return false;
    }
    return true;
  };

  function cleanupMedia() {
    for (const resource of activeResources.splice(0)) {
      clearInterval(resource.timer);
      resource.video.pause();
      for (const track of resource.stream.getTracks()) {
        track.stop();
      }
      resource.video.srcObject = null;
    }
  }

  function attachStream(video) {
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const context = canvas.getContext("2d");
    let tick = 0;
    const draw = () => {
      tick++;
      context.fillStyle = tick % 2 === 0 ? "#345" : "#456";
      context.fillRect(0, 0, 32, 32);
    };
    draw();
    const stream = canvas.captureStream(0);
    const [track] = stream.getVideoTracks();
    const timer = setInterval(() => {
      if (!video.isConnected) {
        clearInterval(timer);
        return;
      }
      if (!video.paused) {
        draw();
        track.requestFrame();
      }
    }, FRAME_INTERVAL_MS);
    const resource = { video, stream, track, timer, draw };
    activeResources.push(resource);
    video.muted = true;
    video.srcObject = stream;
    return resource;
  }

  function renderDom(nextRoute, nextSlide) {
    const spec = ROUTES[nextRoute];
    const hasVideo = routeHasVideo(nextRoute, nextSlide);
    const mediaHtml = hasVideo
      ? `<video id="current-video" data-tear-video-id="${nextVideoId++}" style="display:block;width:100%;height:100%;background:#345"></video>`
      : `<img id="current-media" draggable="false" alt="Offline photo" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='400'%3E%3Crect width='400' height='400' fill='%23234'/%3E%3C/svg%3E" style="display:block;width:100%;height:100%;user-select:none;-webkit-user-drag:none">`;
    const cornerHtml =
      spec.hasCornerButton && hasVideo
        ? `<button id="corner-mute" style="position:absolute;right:12px;bottom:12px;width:32px;height:32px;border:0;border-radius:50%;background:#111;color:#fff">M</button>`
        : "";
    const storyFooterHtml = spec.hasStoryFooter
      ? `<div id="story-reply" style="position:absolute;left:16px;right:16px;bottom:16px;height:44px;border:1px solid #fff;border-radius:22px"><textarea style="width:200px;height:20px;border:0;background:transparent"></textarea></div>`
      : "";
    const closeHtml = spec.hasClose
      ? `<button id="close" style="position:absolute;left:${CLOSE_BOX.left}px;top:${CLOSE_BOX.top}px;width:${CLOSE_BOX.width}px;height:${CLOSE_BOX.height}px">Close</button>`
      : "";
    const actionTop = spec.top + spec.height + ACTION_GAP_PX;

    app.innerHTML =
      `<section id="viewport" style="position:absolute;left:${spec.left}px;top:${spec.top}px;width:${spec.width}px;height:${spec.height}px;overflow:hidden;user-select:none">${mediaHtml}${cornerHtml}${storyFooterHtml}</section>` +
      `<button id="action" style="position:absolute;left:${spec.left}px;top:${actionTop}px;width:${spec.width}px;height:${ACTION_HEIGHT_PX}px">Action</button>` +
      closeHtml;

    const viewport = app.querySelector("#viewport");
    if (spec.hasCarousel) {
      let dragStart = null;
      let dragged = false;
      viewport.addEventListener("pointerdown", (event) => {
        dragStart = event.clientX;
        dragged = false;
      });
      viewport.addEventListener("pointermove", () => {
        if (dragStart !== null && deferredGate !== null) {
          dragDuringTransitionCount++;
        }
      });
      viewport.addEventListener("pointerup", (event) => {
        if (dragStart !== null && Math.abs(event.clientX - dragStart) > SWIPE_DISTANCE_PX) {
          dragged = true;
          if (deferredGate !== null) {
            dragDuringTransitionCount++;
          } else {
            pending = window.offline.swipe(event.clientX < dragStart ? 1 : -1);
          }
        }
        dragStart = null;
      });
      viewport.addEventListener("click", (event) => {
        if (dragged) {
          event.preventDefault();
          event.stopPropagation();
        }
      });
    }

    app.querySelector("#action").onclick = () => {
      clicks++;
    };

    const closeButton = app.querySelector("#close");
    if (closeButton) {
      closeButton.onclick = () => {
        history.pushState({}, "", ROUTES.profile.path);
        pending = render("profile", slide);
      };
    }
  }

  async function render(
    nextRoute,
    nextSlide,
    { deferMs = 0, keepOldDuringDefer = false, gate = null } = {}
  ) {
    const seq = ++renderSeq;
    if (!keepOldDuringDefer) {
      cleanupMedia();
      app.innerHTML = "";
    }
    if (gate) {
      await gate;
    } else if (deferMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, deferMs));
    }
    if (seq !== renderSeq) {
      return;
    }
    if (keepOldDuringDefer) {
      cleanupMedia();
    }
    route = nextRoute;
    slide = nextSlide;
    renderDom(route, slide);

    const video = currentVideo();
    if (!video) {
      return;
    }
    const resource = attachStream(video);
    const playing = video.play();
    resource.track.requestFrame();
    try {
      await playing;
    } catch (error) {
      if (video.isConnected && seq === renderSeq) {
        throw error;
      }
      return;
    }
    if (!video.isConnected || seq !== renderSeq) {
      return;
    }
    if (!expectedPlaying) {
      video.pause();
    }
  }

  window.addEventListener("popstate", () => {
    const nextRoute = location.pathname.startsWith("/stories/")
      ? "story"
      : location.pathname.startsWith("/reels/")
        ? "reels"
        : location.pathname.startsWith("/offline/profile/")
          ? "profile"
          : "feed";
    const nextSlide = nextRoute === "feed" ? DEFAULT_FEED_SLIDE : slide;
    pending = render(nextRoute, nextSlide);
  });

  document.addEventListener("visibilitychange", () => {
    const video = currentVideo();
    if (video) {
      video.pause();
    }
  });

  window.addEventListener("blur", () => {
    const video = currentVideo();
    if (video) {
      video.pause();
    }
  });

  function boxMetrics(element) {
    if (!element) {
      return null;
    }
    const rect = element.getBoundingClientRect();
    const visibleLeft = Math.max(rect.left, 0);
    const visibleRight = Math.min(rect.right, innerWidth);
    const visibleTop = Math.max(rect.top, 0);
    const visibleBottom = Math.min(rect.bottom, innerHeight);
    const visibleWidth = visibleRight - visibleLeft;
    const visibleHeight = visibleBottom - visibleTop;
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
      centerX: visibleLeft + visibleWidth / 2,
      centerY: visibleTop + visibleHeight / 2,
      swipeLeftX: visibleLeft + visibleWidth * 0.2,
      swipeRightX: visibleLeft + visibleWidth * 0.8
    };
  }

  window.offline = {
    async start() {
      history.replaceState({}, "", ROUTES.feed.path);
      await render("feed", DEFAULT_FEED_SLIDE);
    },
    route(nextRoute, options = {}) {
      const spec = ROUTES[nextRoute];
      if (!spec) {
        throw new Error(`Unknown offline route: ${nextRoute}`);
      }
      history.pushState({}, "", spec.path);
      const nextSlide = nextRoute === "feed" ? DEFAULT_FEED_SLIDE : slide;
      pending = render(nextRoute, nextSlide, options);
      return pending;
    },
    beginDeferredRoute(nextRoute, { keepOldDuringDefer = true } = {}) {
      const spec = ROUTES[nextRoute];
      if (!spec) {
        throw new Error(`Unknown offline route: ${nextRoute}`);
      }
      if (deferredGate !== null) {
        throw new Error("A deferred route transition is already pending");
      }
      dragDuringTransitionCount = 0;
      let release = null;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      deferredGate = { release };
      history.pushState({}, "", spec.path);
      const nextSlide = nextRoute === "feed" ? DEFAULT_FEED_SLIDE : slide;
      pending = render(nextRoute, nextSlide, { keepOldDuringDefer, gate });
    },
    commitDeferredRoute() {
      if (deferredGate === null) {
        throw new Error("No deferred route transition is pending");
      }
      const { release } = deferredGate;
      const observedEvents = dragDuringTransitionCount;
      deferredGate = null;
      release();
      return { observedEvents };
    },
    swipe(delta) {
      if (route !== "feed") {
        throw new Error(`Cannot swipe outside feed route (current route: ${route})`);
      }
      const nextSlide = (slide + delta + SLIDE_COUNT) % SLIDE_COUNT;
      pending = render("feed", nextSlide);
      return pending;
    },
    async play() {
      const video = currentVideo();
      if (!video) {
        throw new Error(`No video to play on route=${route} slide=${slide}`);
      }
      expectedPlaying = true;
      const playing = video.play();
      const resource = activeResources.find((item) => item.video === video);
      if (resource) {
        resource.draw();
        resource.track.requestFrame();
      }
      await playing;
    },
    pause() {
      const video = currentVideo();
      if (!video) {
        throw new Error(`No video to pause on route=${route} slide=${slide}`);
      }
      expectedPlaying = false;
      video.pause();
    },
    scroll() {
      const viewport = app.querySelector("#viewport");
      if (!viewport) {
        throw new Error("Offline viewport is missing");
      }
      viewport.style.top = `${SCROLL_OFFSET_TOP_PX}px`;
      window.dispatchEvent(new Event("scroll"));
    },
    background() {
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
      window.dispatchEvent(new Event("blur"));
    },
    foreground() {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    },
    async settle(isBackground = false) {
      await pending;
      if (isBackground) {
        await new Promise((resolve) => setTimeout(resolve, BACKGROUND_SETTLE_MS));
        return;
      }
      for (let i = 0; i < SETTLE_FRAMES; i++) {
        await new Promise(requestAnimationFrame);
      }
    },
    geometry() {
      return {
        section: boxMetrics(app.querySelector("#viewport")),
        video: boxMetrics(currentVideo()),
        action: boxMetrics(app.querySelector("#action")),
        close: boxMetrics(app.querySelector("#close"))
      };
    },
    snapshot() {
      const video = currentVideo();
      return {
        route,
        pathname: location.pathname,
        slide,
        hasVideo: Boolean(video),
        videoId: video ? Number(video.dataset.tearVideoId) : null,
        clicks,
        expectedPlaying,
        paused: video ? video.paused : null,
        currentTime: video ? video.currentTime : null,
        activeStreams: activeResources.length
      };
    }
  };
})();
