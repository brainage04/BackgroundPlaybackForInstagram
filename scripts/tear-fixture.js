(() => {
  const SETTLE_FRAMES = 8;
  const SWIPE_DISTANCE_PX = 60;
  const app = document.createElement("main");
  document.body.append(app);
  document.body.style.margin = "0";
  let route = "feed";
  let slide = 0;
  let clicks = 0;
  let expectedPlaying = false;
  let pending = Promise.resolve();
  const streams = [];
  const frames = [];
  function traceFrame() {
    if (frames[frames.length - 1] !== location.pathname) frames.push(location.pathname);
    requestAnimationFrame(traceFrame);
  }
  requestAnimationFrame(traceFrame);
  const videos = () => [...app.querySelectorAll("video")];
  const currentVideo = () => videos()[slide];
  async function render(next) {
    for (const video of videos()) video.pause();
    for (const stream of streams.splice(0)) for (const track of stream.getTracks()) track.stop();
    route = next;
    app.innerHTML = `<section style="position:absolute;left:100px;top:60px;width:400px;height:400px;overflow:hidden"><div id="strip" style="display:flex;width:1200px;height:400px">${[0, 1, 2].map(() => '<video style="flex:none;width:400px;height:400px;background:#345"></video>').join("")}</div></section><button id="action" style="position:absolute;left:100px;top:465px;width:400px;height:40px">Action</button><button id="close" style="position:absolute;left:750px;top:20px">Close</button>`;
    if (route === "dm") {
      const card = document.createElement("a");
      card.href = "/stories/offline/1/";
      app.querySelector("section").before(card);
      card.append(app.querySelector("section"));
      card.onclick = (event) => {
        event.preventDefault();
        history.pushState({}, "", card.href);
        pending = render("story");
      };
    }
    app.querySelector("#strip").style.transform = `translateX(${-400 * slide}px)`;
    currentVideo().id = "current-video";
    let dragStart = null;
    let dragged = false;
    const viewport = app.querySelector("section");
    viewport.addEventListener("pointerdown", (event) => {
      dragStart = event.clientX;
      dragged = false;
    });
    viewport.addEventListener("pointerup", (event) => {
      if (dragStart !== null && Math.abs(event.clientX - dragStart) > SWIPE_DISTANCE_PX) {
        dragged = true;
        pending = window.offline.swipe(event.clientX < dragStart ? 1 : -1);
      }
      dragStart = null;
    });
    viewport.addEventListener("click", (event) => {
      if (dragged) {
        event.preventDefault();
        event.stopPropagation();
      }
    });
    app.querySelector("#action").onclick = () => clicks++;
    app.querySelector("#close").onclick = () => {
      history.pushState({}, "", "/direct/t/offline/");
      pending = render("dm");
    };
    for (const video of videos()) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 32;
      canvas.getContext("2d").fillRect(0, 0, 32, 32);
      const stream = canvas.captureStream(0);
      streams.push(stream);
      video.muted = true;
      video.srcObject = stream;
      const playing = video.play();
      stream.getVideoTracks()[0].requestFrame();
      try {
        await playing;
      } catch (error) {
        if (video.isConnected) throw error;
        return;
      }
      if (!video.isConnected) return;
      if (!expectedPlaying || video !== currentVideo()) video.pause();
    }
  }
  window.addEventListener("popstate", () => {
    pending = render(location.pathname.startsWith("/stories/") ? "story" : "feed");
  });
  document.addEventListener("visibilitychange", () => {
    for (const video of videos()) video.pause();
  });
  window.addEventListener("blur", () => {
    for (const video of videos()) video.pause();
  });
  window.offline = {
    async start() {
      await render("feed");
      history.replaceState({}, "", "/");
    },
    async route(next) {
      history.pushState(
        {},
        "",
        next === "story"
          ? "/stories/offline/1/"
          : next === "dm"
            ? "/direct/t/offline/"
            : next === "reels"
              ? "/reels/offline/"
              : "/"
      );
      await render(next);
    },
    async swipe(delta) {
      currentVideo().pause();
      currentVideo().removeAttribute("id");
      slide = (slide + delta + 3) % 3;
      app.querySelector("#strip").style.transform = `translateX(${-400 * slide}px)`;
      currentVideo().id = "current-video";
      if (expectedPlaying) await this.play();
    },
    async play() {
      expectedPlaying = true;
      const video = currentVideo();
      const playing = video.play();
      streams[slide].getVideoTracks()[0].requestFrame();
      await playing;
    },
    pause() {
      expectedPlaying = false;
      currentVideo().pause();
    },
    clip() {
      app.querySelector("section").style.height = "220px";
    },
    scroll() {
      app.querySelector("section").style.top = "-80px";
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
    async settle() {
      await pending;
      for (let i = 0; i < SETTLE_FRAMES; i++) await new Promise(requestAnimationFrame);
    },
    snapshot() {
      return {
        route,
        slide,
        clicks,
        expectedPlaying,
        frames: frames.splice(0),
        paused: currentVideo().paused
      };
    }
  };
})();
