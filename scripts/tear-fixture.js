/* Instagram's DOM and navigation are the external boundary. Extension scripts are loaded unchanged. */
(() => {
  const app = document.createElement("main");
  document.body.append(app);
  document.body.style.margin = "0";
  let route = "feed";
  let slide = 0;
  let clicks = 0;
  let pauses = 0;
  let expectedPlaying = false;
  const streams = [];
  const frames = [];
  const videos = () => [...app.querySelectorAll("video")];
  const path = () => route === "story" ? "/stories/offline/1/" : route === "dm" ? "/direct/t/offline/" : route === "reels" ? "/reels/offline/" : "/";
  async function render(next) {
    for (const video of videos()) video.pause();
    for (const stream of streams.splice(0)) for (const track of stream.getTracks()) track.stop();
    route = next;
    app.innerHTML = `<section style="position:absolute;left:100px;top:60px;width:400px;height:400px;overflow:hidden"><video style="width:400px;height:400px;background:#345"></video></section><button id="action" style="position:absolute;left:100px;top:465px;width:400px;height:40px">Action</button><button id="card" style="position:absolute;left:550px;top:100px;width:180px;height:180px">Story card</button><button id="close" style="position:absolute;left:750px;top:20px">Close</button>`;
    app.querySelector("#action").onclick = () => clicks++;
    app.querySelector("#card").onclick = () => { history.pushState({}, "", "/stories/offline/1/"); void render("story"); };
    app.querySelector("#close").onclick = () => { history.pushState({}, "", "/direct/t/offline/"); void render("dm"); };
    const video = videos()[0];
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    canvas.getContext("2d").fillRect(0, 0, 32, 32);
    const stream = canvas.captureStream(0);
    streams.push(stream);
    video.muted = true;
    video.srcObject = stream;
    const playing = video.play();
    stream.getVideoTracks()[0].requestFrame();
    await playing;
    if (!expectedPlaying) video.pause();
    video.addEventListener("pause", () => pauses++);
  }
  window.addEventListener("popstate", () => { void render(location.pathname.startsWith("/stories/") ? "story" : "feed"); });
  document.addEventListener("visibilitychange", () => { for (const video of videos()) video.pause(); });
  window.addEventListener("blur", () => { for (const video of videos()) video.pause(); });
  window.offline = {
    async start() { await render("feed"); history.replaceState({}, "", path()); },
    async route(next) { history.pushState({}, "", next === "story" ? "/stories/offline/1/" : next === "dm" ? "/direct/t/offline/" : next === "reels" ? "/reels/offline/" : "/"); await render(next); },
    async swipe(delta) { slide = (slide + delta + 3) % 3; await render(route); },
    async play() { expectedPlaying = true; const video = videos()[0]; const playing = video.play(); streams[0].getVideoTracks()[0].requestFrame(); await playing; },
    pause() { expectedPlaying = false; videos()[0].pause(); },
    clip() { app.querySelector("section").style.height = "220px"; },
    scroll() { app.querySelector("section").style.top = "-80px"; window.dispatchEvent(new Event("scroll")); },
    background() { document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); window.dispatchEvent(new Event("blur")); },
    foreground() { window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); },
    async settle() { for (let i = 0; i < 2; i++) { await new Promise(requestAnimationFrame); frames.push(location.pathname); } },
    snapshot() { return { route, slide, clicks, pauses, expectedPlaying, frames: frames.splice(0), paused: videos()[0].paused }; }
  };
})();
