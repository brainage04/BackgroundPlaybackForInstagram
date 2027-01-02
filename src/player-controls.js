// Player controls for Instagram videos (seek line, play/pause, time, volume, video
// quality, picture-in-picture and full screen), and sound on by default.
//
// Instagram's overlays sit on top of its <video> elements, so the controls live outside
// Instagram's DOM in a closed shadow root laid over whichever video the pointer is on.
// The script runs in Instagram's page world to drive Instagram's own player controller,
// found through React's fiber tree. The controller keeps Instagram's mute and quality
// state in step with the controls and is the only way to pick a video quality. When no
// controller is found, the controls drive the <video> element itself.
(() => {
  "use strict";

  const HIDE_AFTER_MS = 2500;
  const MIN_VIDEO_WIDTH = 160;
  const MIN_VIDEO_HEIGHT = 140;
  const CORNER_BUTTON_MAX = 120;

  const ICONS = {
    play: '<path d="M8 5.5v13l11-6.5z"/>',
    pause: '<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/>',
    volume:
      '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15 9a4.2 4.2 0 0 1 0 6M17.5 6.5a7.8 7.8 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    muted:
      '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9.5l5 5M20.5 9.5l-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    settings:
      '<path d="M18.65 9.24L19.02 10.38L21.48 10.5L21.48 13.5L19.02 13.62L18.65 14.76L18.11 15.82L19.77 17.64L17.64 19.77L15.82 18.11L14.76 18.65L13.62 19.02L13.5 21.48L10.5 21.48L10.38 19.02L9.24 18.65L8.18 18.11L6.36 19.77L4.23 17.64L5.89 15.82L5.35 14.76L4.98 13.62L2.52 13.5L2.52 10.5L4.98 10.38L5.35 9.24L5.89 8.18L4.23 6.36L6.36 4.23L8.18 5.89L9.24 5.35L10.38 4.98L10.5 2.52L13.5 2.52L13.62 4.98L14.76 5.35L15.82 5.89L17.64 4.23L19.77 6.36L18.11 8.18ZM12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>',
    pip: '<path d="M10 4.5H5.5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1V14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M13 4.5h6.5V11M19.5 4.5 13 11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><rect x="11.5" y="12.5" width="6" height="4.5" rx=".6"/>',
    fullscreen:
      '<path d="M4.5 9.5v-5h5M14.5 4.5h5v5M19.5 14.5v5h-5M9.5 19.5h-5v-5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
    exitFullscreen:
      '<path d="M9.5 4.5v5h-5M19.5 9.5h-5v-5M14.5 19.5v-5h5M4.5 14.5h5v5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
    back: '<path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    bars: '<path d="M6 19v-6M10 19V9M14 19V5M18 19v-9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

  const host = document.createElement("div");
  host.style.cssText =
    "all: initial; position: fixed; z-index: 2147483647; display: none; pointer-events: none;";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `
    <style>
      * {
        box-sizing: border-box;
      }
      .chrome {
        position: absolute;
        right: 0;
        bottom: 0;
        left: 0;
        padding: 28px 10px 4px;
        background: linear-gradient(to top, rgb(0 0 0 / 62%), rgb(0 0 0 / 0%));
        color: #fff;
        font: 500 15px/1 system-ui, sans-serif;
        user-select: none;
      }
      .progress {
        position: relative;
        height: 16px;
        margin: 0 2px;
        cursor: pointer;
        pointer-events: auto;
        touch-action: none;
      }
      .rail,
      .buffered,
      .played {
        position: absolute;
        top: 6px;
        left: 0;
        height: 3px;
        border-radius: 2px;
        transition:
          height 0.1s,
          top 0.1s;
      }
      .rail {
        right: 0;
        background: rgb(255 255 255 / 30%);
      }
      .buffered {
        background: rgb(255 255 255 / 50%);
      }
      .played {
        background: #fff;
      }
      .thumb {
        position: absolute;
        top: 1px;
        width: 13px;
        height: 13px;
        margin-left: -6.5px;
        border-radius: 50%;
        background: #fff;
        transform: scale(0);
        transition: transform 0.1s;
      }
      .progress:hover .rail,
      .progress:hover .buffered,
      .progress:hover .played,
      .scrubbing .rail,
      .scrubbing .buffered,
      .scrubbing .played {
        top: 5px;
        height: 5px;
      }
      .progress:hover .thumb,
      .scrubbing .thumb {
        transform: scale(1);
      }
      .row {
        display: flex;
        align-items: center;
        gap: 2px;
        height: 40px;
      }
      .spacer {
        flex: 1;
      }
      button {
        display: grid;
        flex: none;
        place-items: center;
        width: 36px;
        height: 36px;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: none;
        color: inherit;
        cursor: pointer;
        pointer-events: auto;
      }
      button:hover {
        background: rgb(255 255 255 / 14%);
      }
      svg {
        width: 22px;
        height: 22px;
        fill: currentColor;
      }
      .time {
        flex: none;
        margin-left: 6px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .volume {
        position: relative;
        pointer-events: auto;
      }
      .volume-pop {
        position: absolute;
        bottom: 36px;
        left: 50%;
        display: none;
        width: 40px;
        height: 132px;
        margin-left: -20px;
        padding: 14px 0;
        border-radius: 20px;
        background: rgb(40 40 40 / 82%);
        touch-action: none;
        cursor: pointer;
      }
      .volume:hover .volume-pop,
      .volume.adjusting .volume-pop {
        display: block;
      }
      .volume-pop::after {
        content: "";
        position: absolute;
        right: 0;
        bottom: -8px;
        left: 0;
        height: 8px;
      }
      .volume-rail {
        position: relative;
        width: 4px;
        height: 100%;
        margin: 0 auto;
        border-radius: 2px;
        background: rgb(255 255 255 / 30%);
      }
      .volume-level {
        position: absolute;
        right: 0;
        bottom: 0;
        left: 0;
        border-radius: 2px;
        background: #fff;
      }
      .volume-thumb {
        position: absolute;
        left: 50%;
        width: 16px;
        height: 16px;
        margin: 0 0 -8px -8px;
        border-radius: 50%;
        background: #fff;
      }
      .menu {
        position: absolute;
        right: 8px;
        bottom: 64px;
        display: none;
        min-width: 220px;
        max-width: calc(100% - 16px);
        max-height: calc(100% - 72px);
        overflow: hidden auto;
        border-radius: 14px;
        background: rgb(24 24 24 / 96%);
        box-shadow: 0 8px 28px rgb(0 0 0 / 45%);
        color: #fff;
        font: 500 15px/1.2 system-ui, sans-serif;
        pointer-events: auto;
      }
      .menu.open {
        display: block;
      }
      .menu-item {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        height: auto;
        padding: 14px 18px;
        border-radius: 0;
        font: inherit;
        text-align: left;
      }
      .menu-item svg {
        flex: none;
      }
      .menu-item .muted-text {
        color: rgb(255 255 255 / 60%);
      }
      .menu-head {
        border-bottom: 1px solid rgb(255 255 255 / 12%);
        font-weight: 700;
      }
      .radio {
        flex: none;
        width: 20px;
        height: 20px;
        margin-left: auto;
        border: 2px solid rgb(255 255 255 / 55%);
        border-radius: 50%;
      }
      .checked .radio {
        border: 0;
        background:
          url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Cpath d='M5.5 10.5l3 3 6-7' fill='none' stroke='white' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")
            center / 20px no-repeat,
          #1d9bf0;
      }
      [hidden] {
        display: none !important;
      }
    </style>
    <div class="menu" role="menu"></div>
    <div class="chrome">
      <div class="progress" role="slider" aria-label="Seek">
        <div class="rail"></div>
        <div class="buffered"></div>
        <div class="played"></div>
        <div class="thumb"></div>
      </div>
      <div class="row">
        <button class="play" data-priority="0"></button>
        <span class="time" data-priority="1"></span>
        <span class="spacer"></span>
        <div class="volume" data-priority="0">
          <div class="volume-pop" role="slider" aria-label="Volume">
            <div class="volume-rail">
              <div class="volume-level"></div>
              <div class="volume-thumb"></div>
            </div>
          </div>
          <button class="mute"></button>
        </div>
        <button class="settings" title="Settings" data-priority="2">${icon("settings")}</button>
        <button class="pip" title="Picture-in-picture" data-priority="3">${icon("pip")}</button>
        <button class="fullscreen" data-priority="4"></button>
      </div>
    </div>`;

  const $ = (selector) => root.querySelector(selector);
  const chrome = $(".chrome");
  const progress = $(".progress");
  const buffered = $(".buffered");
  const played = $(".played");
  const thumb = $(".thumb");
  const row = $(".row");
  const playButton = $(".play");
  const time = $(".time");
  const volume = $(".volume");
  const volumePop = $(".volume-pop");
  const volumeLevel = $(".volume-level");
  const volumeThumb = $(".volume-thumb");
  const muteButton = $(".mute");
  const settingsButton = $(".settings");
  const pipButton = $(".pip");
  const fullscreenButton = $(".fullscreen");
  const menu = $(".menu");
  const droppable = [...row.querySelectorAll("[data-priority]")]
    .filter((element) => element.dataset.priority !== "0")
    .sort((a, b) => a.dataset.priority - b.dataset.priority);

  let video = null;
  let hideTimer = 0;
  let frame = 0;
  let scrubbing = false;
  let adjustingVolume = false;
  let overControls = false;
  let menuView = null;
  let fitKey = "";
  let lastOverlayScan = 0;
  let bottomInset = 0;
  let clippers = [];
  let barOverBottom = false;
  let layeredOver = false;
  let scrubPointer = null;
  let volumePointer = null;
  let userMuted = false;
  let chosenVolume = null;
  let volumeBeforeDrag = 1;
  const rendered = {};

  // ---- Instagram's player controller -------------------------------------------------

  const controllers = new WeakMap();

  function findController(value, depth) {
    if (!value || typeof value !== "object" || depth > 3 || value instanceof Node) {
      return null;
    }
    const methods = ["selectVideoQuality", "getCurrentState", "seek", "play", "pause", "setMuted"];
    if (methods.every((name) => typeof value[name] === "function")) {
      return value;
    }
    let keys;
    try {
      keys = Object.keys(value);
    } catch {
      return null;
    }
    for (const key of keys.slice(0, 40)) {
      let child;
      try {
        child = value[key];
      } catch {
        continue;
      }
      const found = findController(child, depth + 1);
      if (found) {
        return found;
      }
    }
    return null;
  }

  function controllerFor(target) {
    const cached = controllers.get(target);
    if (cached && cached.controller) {
      try {
        if (cached.controller.internal_getVideoElement() === target) {
          return cached.controller;
        }
      } catch {
        // Stale controller; search again.
      }
    } else if (cached && performance.now() - cached.searchedAt < 1000) {
      return null;
    }
    const fiberKey = Object.keys(target).find((key) => key.startsWith("__reactFiber$"));
    let controller = null;
    let fiber = fiberKey ? target[fiberKey] : null;
    for (let depth = 0; fiber && depth < 40 && !controller; depth++, fiber = fiber.return) {
      let hook = fiber.memoizedState;
      for (let i = 0; hook && typeof hook === "object" && i < 100 && !controller; i++) {
        controller = findController(hook.memoizedState, 0);
        hook = hook.next;
      }
    }
    if (controller) {
      try {
        if (controller.internal_getVideoElement() !== target) {
          controller = null;
        }
      } catch {
        controller = null;
      }
    }
    controllers.set(target, { controller, searchedAt: performance.now() });
    return controller;
  }

  function playerState(target) {
    const controller = controllerFor(target);
    try {
      return controller ? controller.getCurrentState() : null;
    } catch {
      return null;
    }
  }

  // ---- Player actions ----------------------------------------------------------------

  function duration(target) {
    if (Number.isFinite(target.duration)) {
      return target.duration;
    }
    const { seekable } = target;
    return seekable.length ? seekable.end(seekable.length - 1) : 0;
  }

  function seek(seconds) {
    const end = duration(video);
    if (end <= 0) {
      return;
    }
    const position = Math.min(Math.max(seconds, 0), end);
    const controller = controllerFor(video);
    if (controller) {
      controller.seek(position);
    } else {
      video.currentTime = position;
    }
    render();
  }

  function togglePlay() {
    const controller = controllerFor(video);
    if (video.paused) {
      controller ? controller.play("user_initiated") : video.play();
    } else {
      controller ? controller.pause("user_initiated") : video.pause();
    }
  }

  function setMuted(target, muted) {
    const controller = controllerFor(target);
    if (controller) {
      controller.setMuted(muted, "user_initiated");
    } else {
      target.muted = muted;
    }
  }

  // Instagram's audio manager puts every video back to its own remembered volume when
  // playback starts, and its controller's setVolume does not change that memory. So the
  // volume picked here is set on the element and re-applied whenever Instagram changes
  // it, up to a limit per video in case Instagram fights back on every change. Sliding to
  // 0 mutes instead and keeps the volume from before the slide (not the last small value
  // the slide passed), so either unmute button brings the sound back.
  function setVolume(level) {
    const value = Math.min(Math.max(level, 0), 1);
    if (value === 0) {
      chosenVolume = volumeBeforeDrag;
      video.volume = volumeBeforeDrag;
      setMuted(video, true);
      userMuted = true;
      return;
    }
    chosenVolume = value;
    video.volume = value;
    if (video.muted) {
      setMuted(video, false);
    }
    userMuted = false;
  }

  const volumeReverts = new WeakMap();

  function keepChosenVolume(target) {
    if (chosenVolume === null || Math.abs(target.volume - chosenVolume) < 0.005) {
      return;
    }
    const now = performance.now();
    const reverts = (volumeReverts.get(target) || []).filter((at) => now - at < 10000);
    volumeReverts.set(target, reverts);
    if (reverts.length < 20) {
      reverts.push(now);
      target.volume = chosenVolume;
    }
  }

  const mediaSources = window[Symbol.for("instagram-background-playback.mediaSources")];

  function selectQuality(quality) {
    const controller = controllerFor(video);
    if (!controller) {
      return;
    }
    controller.selectVideoQuality(quality);
    dropBufferedVideoAhead(video);
  }

  // Instagram only fetches the new quality for parts of the video it has not buffered
  // yet, so the video it has buffered further ahead is dropped and Instagram refetches it
  // at the new quality. The next four seconds stay: Instagram takes about three to fetch
  // the new quality, and keeping less froze the picture and skipped footage. Video behind
  // the playhead stays too, because Instagram fills that gap before anything ahead and
  // playback stalls. Each removal waits until Instagram is not appending.
  const KEEP_SECONDS = 4;

  async function dropBufferedVideoAhead(target) {
    const { source, buffers } = mediaSources ? mediaSources.videoBuffersFor(target) : {};
    if (!source || source.readyState !== "open") {
      return;
    }
    const start = target.currentTime + KEEP_SECONDS;
    const end = Number.isFinite(source.duration) ? source.duration : duration(target);
    if (end - start <= 0.05) {
      return;
    }
    for (const sourceBuffer of buffers) {
      if ([...source.sourceBuffers].includes(sourceBuffer)) {
        await removeBuffered(sourceBuffer, start, end);
      }
    }
  }

  function removeBuffered(sourceBuffer, start, stop) {
    return new Promise((resolve) => {
      const remove = () => {
        try {
          sourceBuffer.addEventListener("updateend", resolve, { once: true });
          sourceBuffer.remove(start, stop);
        } catch {
          resolve();
        }
      };
      if (sourceBuffer.updating) {
        sourceBuffer.addEventListener("updateend", () => setTimeout(remove), { once: true });
      } else {
        remove();
      }
    });
  }

  async function togglePictureInPicture() {
    try {
      if (document.pictureInPictureElement === video) {
        await document.exitPictureInPicture();
      } else {
        await video.requestPictureInPicture();
      }
    } catch (error) {
      console.warn("Background Playback for Instagram: picture-in-picture failed.", error);
    }
  }

  function fullscreenTarget(target) {
    return target.parentElement || target;
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }
      const target = fullscreenTarget(video);
      target.setAttribute("data-igbp-fullscreen", "");
      try {
        await target.requestFullscreen();
      } catch (error) {
        target.removeAttribute("data-igbp-fullscreen");
        throw error;
      }
    } catch (error) {
      console.warn("Background Playback for Instagram: full screen failed.", error);
    }
  }

  // Fullscreen shows only the fullscreen element and its descendants, so the controls
  // move into it while fullscreen and back out afterwards. The video is letterboxed
  // rather than cropped to the screen.
  const pageStyle = document.createElement("style");
  pageStyle.textContent = `
    [data-igbp-hidden] { visibility: hidden !important; }
    [data-igbp-fullscreen]:fullscreen { background: #000 !important; }
    [data-igbp-fullscreen]:fullscreen > video {
      width: 100% !important;
      height: 100% !important;
      object-fit: contain !important;
    }`;
  (document.head || document.documentElement).append(pageStyle);

  document.addEventListener("fullscreenchange", () => {
    const element = document.fullscreenElement;
    if (element && element.hasAttribute("data-igbp-fullscreen")) {
      element.append(host);
    } else {
      document.querySelectorAll("[data-igbp-fullscreen]").forEach((node) => {
        node.removeAttribute("data-igbp-fullscreen");
      });
      document.documentElement.append(host);
    }
    fitKey = "";
  });

  // ---- Sound on by default -----------------------------------------------------------

  // Chrome pauses a video that is unmuted before the page has had a click or key press,
  // so autoplaying videos are unmuted once the page has user activation. A mute chosen
  // by the user (in these controls or Instagram's own button) is respected until the
  // page is reloaded.
  function unmuteByDefault(target) {
    if (!userMuted && target.muted && navigator.userActivation.hasBeenActive) {
      setMuted(target, false);
    }
  }

  document.addEventListener(
    "playing",
    (event) => {
      if (event.target instanceof HTMLVideoElement) {
        keepChosenVolume(event.target);
        unmuteByDefault(event.target);
      }
    },
    true
  );

  document.addEventListener(
    "volumechange",
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLVideoElement)) {
        return;
      }
      keepChosenVolume(target);
      // A playing video muted or unmuted within moments of a click or key press was
      // changed by the user, in these controls or Instagram's own button, unless
      // Instagram says it muted it itself (while moving between reels or stories, or from
      // its audio manager). The video Instagram is leaving is paused by then.
      if (target.paused || !navigator.userActivation.isActive) {
        return;
      }
      if (!target.muted && target.volume > 0) {
        userMuted = false;
      } else if (target.muted) {
        const reason = playerState(target)?.lastMuteReason || "";
        if (
          !reason.endsWith("_transition_phase_initiated") &&
          reason !== "audio_manager_initiated"
        ) {
          userMuted = true;
        }
      }
    },
    true
  );

  // Videos already playing when the page first gets user activation are unmuted then, and
  // later videos as they start. The check also runs once at load, for a click made before
  // this script ran. Doing this only once matters: after a later click on Instagram's own
  // mute button, the volumechange that marks the mute as the user's arrives as a separate
  // task and would lose the race against a re-unmute.
  const activationEvents = ["pointerup", "keydown"];
  function onFirstActivation() {
    if (!navigator.userActivation.hasBeenActive) {
      return;
    }
    for (const type of activationEvents) {
      window.removeEventListener(type, onFirstActivation, true);
    }
    setTimeout(() => {
      for (const target of document.querySelectorAll("video")) {
        if (!target.paused) {
          unmuteByDefault(target);
        }
      }
    });
  }
  for (const type of activationEvents) {
    window.addEventListener(type, onFirstActivation, true);
  }
  onFirstActivation();

  // ---- Rendering ---------------------------------------------------------------------

  function formatTime(seconds) {
    const total = Math.max(0, Math.floor(seconds));
    const s = String(total % 60).padStart(2, "0");
    const m = Math.floor(total / 60) % 60;
    const h = Math.floor(total / 3600);
    return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
  }

  function setIcon(button, name, label) {
    if (rendered[button.className] !== name) {
      rendered[button.className] = name;
      button.innerHTML = icon(name);
      button.title = label;
      button.setAttribute("aria-label", label);
    }
  }

  function render() {
    const end = duration(video);
    const current = video.currentTime;
    const fraction = end > 0 ? Math.min(current / end, 1) : 0;
    let bufferedEnd = current;
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= current && current <= video.buffered.end(i)) {
        bufferedEnd = video.buffered.end(i);
      }
    }
    played.style.width = `${fraction * 100}%`;
    thumb.style.left = `${fraction * 100}%`;
    buffered.style.width = `${end > 0 ? Math.min(bufferedEnd / end, 1) * 100 : 0}%`;
    time.textContent = `${formatTime(current)} / ${formatTime(end)}`;

    setIcon(playButton, video.paused ? "play" : "pause", video.paused ? "Play" : "Pause");
    const silent = video.muted || video.volume === 0;
    setIcon(muteButton, silent ? "muted" : "volume", silent ? "Unmute" : "Mute");
    const level = silent ? 0 : video.volume;
    volumeLevel.style.height = `${level * 100}%`;
    volumeThumb.style.bottom = `${level * 100}%`;

    const fullscreen = Boolean(document.fullscreenElement);
    setIcon(
      fullscreenButton,
      fullscreen ? "exitFullscreen" : "fullscreen",
      fullscreen ? "Exit full screen" : "Full screen"
    );
    pipButton.hidden = !document.pictureInPictureEnabled || video.disablePictureInPicture;
    const qualities = playerState(video)?.availableVideoQualities || [];
    settingsButton.hidden = qualities.length < 2;
    if (menuView) {
      renderMenu();
    }
    fit();
  }

  // On narrow videos, drop the time, then settings, picture-in-picture and full screen
  // rather than let the row overflow. Re-measured only when the width or label changes.
  function fit() {
    const key = `${host.style.width}|${time.textContent.length}|${settingsButton.hidden}|${pipButton.hidden}`;
    if (key === fitKey) {
      return;
    }
    fitKey = key;
    droppable.forEach((element) => (element.style.display = ""));
    for (const element of droppable) {
      if (row.scrollWidth <= row.clientWidth) {
        break;
      }
      element.style.display = "none";
    }
  }

  function renderMenu() {
    const state = playerState(video);
    if (!state) {
      closeMenu();
      return;
    }
    // Instagram reports "notselected" until a quality is first chosen; that is Auto too.
    const selected = state.availableVideoQualities.includes(state.selectedVideoQuality)
      ? state.selectedVideoQuality
      : "auto";
    const current = state.currentVideoQuality;
    const key = `${menuView}|${selected}|${current}|${state.availableVideoQualities.join()}`;
    if (menu.dataset.key === key) {
      return;
    }
    menu.dataset.key = key;
    if (menuView === "main") {
      const label = selected === "auto" ? `Auto${current ? ` (${current})` : ""}` : selected;
      menu.innerHTML = `<button class="menu-item" data-view="quality">${icon("bars")}<span>Video quality <span class="muted-text">· ${label}</span></span></button>`;
    } else {
      const options = ["auto", ...state.availableVideoQualities];
      menu.innerHTML =
        `<button class="menu-item menu-head" data-view="main">${icon("back")}<span>Video quality</span></button>` +
        options
          .map(
            (quality) =>
              `<button class="menu-item${quality === selected ? " checked" : ""}" data-quality="${quality}"><span>${quality === "auto" ? "Auto" : quality}</span><span class="radio"></span></button>`
          )
          .join("");
    }
  }

  function openMenu(view) {
    menuView = view;
    menu.dataset.key = "";
    menu.classList.add("open");
    renderMenu();
  }

  function closeMenu() {
    menuView = null;
    menu.classList.remove("open");
  }

  // ---- Placement and visibility ------------------------------------------------------

  // Instagram's mute and tagged-people buttons sit in the video's bottom corners, under
  // these controls; they are hidden while the controls show and restored afterwards.
  // Instagram only draws them once the pointer is over the video and re-renders them,
  // so the corners are checked again a few times a second.
  function hideCornerButtons(rect) {
    for (const x of [rect.left + 24, rect.right - 24]) {
      const candidates = document.elementsFromPoint(x, rect.bottom - 24).filter((element) => {
        if (element === host || element === video || element.contains(video)) {
          return false;
        }
        const box = element.getBoundingClientRect();
        return box.width <= CORNER_BUTTON_MAX && box.height <= CORNER_BUTTON_MAX;
      });
      const largest = candidates.sort((a, b) => {
        const p = a.getBoundingClientRect();
        const q = b.getBoundingClientRect();
        return q.width * q.height - p.width * p.height;
      })[0];
      if (largest) {
        largest.setAttribute("data-igbp-hidden", "");
      }
    }
  }

  function restoreCornerButtons() {
    document.querySelectorAll("[data-igbp-hidden]").forEach((element) => {
      element.removeAttribute("data-igbp-hidden");
    });
  }

  // On stories the reply box and the like and share buttons sit over the bottom of the
  // video instead, so the controls end above them and nothing is hidden. The space
  // between the bottom edge of the controls and the top of the footer matches the space
  // Instagram leaves below the footer, so the footer sits evenly between them. Like the
  // corners, this is checked again a few times a second.
  const STORY_TEXTBOX_SELECTOR = 'textarea, input, [contenteditable="true"], [role="textbox"]';
  const STORY_FOOTER_SELECTOR = `${STORY_TEXTBOX_SELECTOR}, button, [role="button"], a[href]`;
  const STORY_FOOTER_BAND = 0.3;

  function onStoryPage() {
    return location.pathname.startsWith("/stories/");
  }

  function alpha(color) {
    const parts = color.match(/[\d.]+/g);
    if (parts === null) {
      return 0;
    }
    return parts.length < 4 ? 1 : Number(parts[3]);
  }

  function drawsBox(element) {
    const style = getComputedStyle(element);
    const border =
      parseFloat(style.borderTopWidth) > 0 &&
      style.borderTopStyle !== "none" &&
      alpha(style.borderTopColor) > 0;
    return border || alpha(style.backgroundColor) > 0;
  }

  // The part of a footer element that can be seen. Instagram draws the reply box as a
  // bordered pill around a smaller text box, and the like and share buttons as icons
  // inside larger, invisible buttons, so the elements' own boxes would put the footer
  // lower and the space above it smaller than they look.
  function visibleFooterBox(element, rect) {
    if (element.matches(STORY_TEXTBOX_SELECTOR)) {
      for (let node = element; node && !node.contains(video); node = node.parentElement) {
        const box = node.getBoundingClientRect();
        if (box.height > rect.height * STORY_FOOTER_BAND) {
          break;
        }
        if (drawsBox(node)) {
          return box;
        }
      }
      return element.getBoundingClientRect();
    }
    if (drawsBox(element)) {
      return element.getBoundingClientRect();
    }
    let top = Infinity;
    let bottom = -Infinity;
    for (const graphic of element.querySelectorAll("svg, img")) {
      const box = graphic.getBoundingClientRect();
      if (box.width > 0) {
        top = Math.min(top, box.top);
        bottom = Math.max(bottom, box.bottom);
      }
    }
    return top < bottom ? { top, bottom } : element.getBoundingClientRect();
  }

  function storyFooterInset(rect) {
    const bandTop = rect.bottom - rect.height * STORY_FOOTER_BAND;
    let footerTop = rect.bottom;
    let footerBottom = rect.top;
    for (const element of document.querySelectorAll(STORY_FOOTER_SELECTOR)) {
      const outsideFullscreen =
        document.fullscreenElement && !document.fullscreenElement.contains(element);
      if (element.contains(video) || outsideFullscreen) {
        continue;
      }
      const box = element.getBoundingClientRect();
      const overlaps =
        box.width > 0 &&
        box.top >= bandTop &&
        box.top < rect.bottom &&
        box.left < rect.right &&
        box.right > rect.left;
      if (overlaps) {
        const visible = visibleFooterBox(element, rect);
        footerTop = Math.min(footerTop, visible.top);
        footerBottom = Math.max(footerBottom, Math.min(visible.bottom, rect.bottom));
      }
    }
    if (footerTop >= rect.bottom) {
      return 0;
    }
    return rect.bottom - footerTop + (rect.bottom - footerBottom);
  }

  // A bar fixed over the video's bottom edge, like Instagram's bottom navigation in a
  // narrow window, would sit under the controls and lose its clicks, so that video gets
  // no controls.
  function bottomEdgeCovered(rect) {
    const left = Math.max(rect.left, 0);
    const right = Math.min(rect.right, innerWidth);
    const bottom = Math.min(rect.bottom, innerHeight) - 1;
    const stack = document.elementsFromPoint((left + right) / 2, bottom);
    return stack.slice(0, Math.max(stack.indexOf(video), 0)).some((element) => {
      const box = element.getBoundingClientRect();
      return (
        element !== host &&
        box.left <= left &&
        box.right >= right &&
        alpha(getComputedStyle(element).backgroundColor) === 1
      );
    });
  }

  // Instagram can make the video element larger than the frame it shows, and clip the
  // rest with an ancestor. The controls follow the part that is shown, so they never sit
  // over the like row or the caption below the frame. The clipping ancestors are found
  // a few times a second, like the overlays, and only their boxes are read every frame.
  function clippingAncestors() {
    const list = [];
    const limit = document.fullscreenElement?.contains(video) ? document.fullscreenElement : null;
    // The overflow of <body> and <html> goes to the viewport, so the walk stops below them.
    for (
      let node = video.parentElement;
      node && node !== document.body;
      node = node.parentElement
    ) {
      const { overflowX, overflowY } = getComputedStyle(node);
      const x = overflowX !== "visible";
      const y = overflowY !== "visible";
      if (x || y) {
        list.push({ node, x, y });
      }
      if (node === limit) {
        break;
      }
    }
    return list;
  }

  function visibleRect() {
    const box = video.getBoundingClientRect();
    let { left, top, right, bottom } = box;
    for (const { node, x, y } of clippers) {
      if (!node.isConnected) {
        continue;
      }
      const clip = node.getBoundingClientRect();
      if (x) {
        left = Math.max(left, clip.left);
        right = Math.min(right, clip.right);
      }
      if (y) {
        top = Math.max(top, clip.top);
        bottom = Math.min(bottom, clip.bottom);
      }
    }
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }

  function coveredBySolidLayer(rect) {
    const left = Math.max(rect.left, 0);
    const top = Math.max(rect.top, 0);
    const right = Math.min(rect.right, innerWidth);
    const bottom = Math.min(rect.bottom, innerHeight);
    if (right <= left || bottom <= top) {
      return false;
    }
    const stack = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2);
    const index = stack.indexOf(video);
    return index > 0 && hiddenUnder(video, stack.slice(0, index));
  }

  function scanOverlays() {
    lastOverlayScan = performance.now();
    clippers = clippingAncestors();
    const rect = visibleRect();
    layeredOver = coveredBySolidLayer(rect);
    if (onStoryPage()) {
      restoreCornerButtons();
      bottomInset = storyFooterInset(rect);
      barOverBottom = false;
    } else {
      bottomInset = 0;
      barOverBottom = bottomEdgeCovered(rect);
      if (!barOverBottom) {
        hideCornerButtons(rect);
      }
    }
  }

  function place() {
    const rect = visibleRect();
    const height = rect.height - bottomInset;
    if (
      rect.width < MIN_VIDEO_WIDTH ||
      height < MIN_VIDEO_HEIGHT ||
      coveredByDialog(video) ||
      layeredOver ||
      barOverBottom
    ) {
      hide();
      return false;
    }
    host.style.left = `${rect.left}px`;
    host.style.top = `${rect.top}px`;
    host.style.width = `${rect.width}px`;
    host.style.height = `${height}px`;
    return true;
  }

  // A carousel moves its slides under a pointer that stays still, so when the video the
  // controls were on leaves the frame, the video now under the pointer gets them. Polling
  // for it ends HIDE_AFTER_MS after it started, or when the controls hide.
  const FOLLOW_POINTER_MS = 100;
  const pointer = { x: 0, y: 0 };
  let followTimer = 0;
  let followUntil = 0;

  function followPointerSoon() {
    clearTimeout(followTimer);
    followUntil = performance.now() + HIDE_AFTER_MS;
    followTimer = setTimeout(followPointer, FOLLOW_POINTER_MS);
  }

  function followPointer() {
    followTimer = 0;
    if (video || performance.now() > followUntil) {
      return;
    }
    const target = videoAt(pointer.x, pointer.y);
    if (target) {
      show(target);
    }
    if (!video) {
      followTimer = setTimeout(followPointer, FOLLOW_POINTER_MS);
    }
  }

  function tick() {
    frame = 0;
    if (!video) {
      return;
    }
    // A detached player belongs to the previous view. Follow a moving slide
    // only while it is still mounted, not a replacement at the same coordinates.
    if (!video.isConnected) {
      hide();
      return;
    }
    if (!place()) {
      followPointerSoon();
      return;
    }
    if (performance.now() - lastOverlayScan > 400) {
      scanOverlays();
      if (!place()) {
        followPointerSoon();
        return;
      }
    }
    render();
    frame = requestAnimationFrame(tick);
  }

  function show(target) {
    if (target !== video) {
      closeMenu();
      restoreCornerButtons();
      video = target;
      fitKey = "";
      bottomInset = 0;
      scanOverlays();
      if (!place()) {
        return;
      }
    }
    if (!host.isConnected) {
      document.documentElement.append(host);
    }
    host.style.display = "block";
    if (!frame) {
      frame = requestAnimationFrame(tick);
    }
    scheduleHide();
  }

  function hide() {
    clearTimeout(hideTimer);
    hideTimer = 0;
    clearTimeout(followTimer);
    followTimer = 0;
    host.style.display = "none";
    cancelAnimationFrame(frame);
    frame = 0;
    scrubbing = false;
    adjustingVolume = false;
    chrome.classList.remove("scrubbing");
    volume.classList.remove("adjusting");
    if (scrubPointer !== null) {
      const pointerId = scrubPointer;
      scrubPointer = null;
      if (progress.hasPointerCapture(pointerId)) {
        progress.releasePointerCapture(pointerId);
      }
    }
    if (volumePointer !== null) {
      const pointerId = volumePointer;
      volumePointer = null;
      if (volumePop.hasPointerCapture(pointerId)) {
        volumePop.releasePointerCapture(pointerId);
      }
    }
    overControls = false;
    closeMenu();
    restoreCornerButtons();
    video = null;
    clippers = [];
    layeredOver = false;
  }

  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (scrubbing || adjustingVolume || overControls || menuView) {
        scheduleHide();
        return;
      }
      hide();
    }, HIDE_AFTER_MS);
  }

  // A post opened from the feed is a modal dialog over the page, and the feed video stays
  // under it. While such a dialog overlaps a video it does not contain, that video gets
  // no controls; otherwise the pointer over the post's comments would show them on the
  // feed video. A dialog off to the side (a panel that leaves the video uncovered) does
  // not count.
  const MODAL_SELECTOR = '[aria-modal="true"], dialog[open]';

  function coveredByDialog(target) {
    const video = target.getBoundingClientRect();
    for (const dialog of document.querySelectorAll(MODAL_SELECTOR)) {
      if (dialog.contains(target)) {
        continue;
      }
      const box = dialog.getBoundingClientRect();
      const overlaps =
        box.width > 0 &&
        box.height > 0 &&
        box.left < video.right &&
        box.right > video.left &&
        box.top < video.bottom &&
        box.bottom > video.top;
      if (overlaps) {
        return true;
      }
    }
    return false;
  }

  // A reel opened from the home feed shows in a viewer with a solid background, and the
  // feed stays in the page under it (seen 13 Nov 2026). The feed's videos still turn up in
  // elementsFromPoint, so a video whose visible part is covered by a solid layer above it
  // is out of sight and gets no controls.
  function hiddenUnder(target, above) {
    const box = target.getBoundingClientRect();
    const left = Math.max(box.left, 0);
    const top = Math.max(box.top, 0);
    const right = Math.min(box.right, innerWidth);
    const bottom = Math.min(box.bottom, innerHeight);
    return above.some((element) => {
      const cover = element.getBoundingClientRect();
      return (
        cover.left <= left &&
        cover.top <= top &&
        cover.right >= right &&
        cover.bottom >= bottom &&
        alpha(getComputedStyle(element).backgroundColor) === 1
      );
    });
  }

  // In a direct message thread a video inside a link is a preview card, such as a shared
  // story or reel. The whole card is the link, so controls laid over its bottom edge would
  // take the clicks that open it.
  function isLinkCard(target) {
    return location.pathname.startsWith("/direct/") && target.closest("a[href]") !== null;
  }

  function videoAt(x, y) {
    const stack = document.elementsFromPoint(x, y);
    const index = stack.findIndex(
      (element) =>
        element instanceof HTMLVideoElement &&
        element.getBoundingClientRect().width >= MIN_VIDEO_WIDTH &&
        !isLinkCard(element)
    );
    if (index < 0) {
      return undefined;
    }
    const target = stack[index];
    return coveredByDialog(target) || hiddenUnder(target, stack.slice(0, index))
      ? undefined
      : target;
  }

  window.addEventListener(
    "pointermove",
    (event) => {
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      if (scrubbing || adjustingVolume) {
        return;
      }
      const path = event.composedPath();
      // Only the controls themselves take pointer events, and from outside the closed
      // shadow root they all appear as the host.
      overControls = path.includes(host);
      if (overControls) {
        scheduleHide();
        return;
      }
      const target = videoAt(event.clientX, event.clientY);
      if (target) {
        show(target);
      }
    },
    { capture: true, passive: true }
  );

  document.documentElement.addEventListener("pointerleave", () => {
    overControls = false;
    scheduleHide();
  });

  // Keep pointer and click events on the controls away from Instagram's handlers, which
  // would otherwise pause, mute, or open the video underneath. In the feed the video sits
  // inside a link to the post, and in full screen the controls move in there with it, so
  // a click's default action (following that link) is cancelled too.
  for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick"]) {
    host.addEventListener(type, (event) => {
      event.stopPropagation();
      if (type === "click" || type === "dblclick") {
        event.preventDefault();
      }
    });
  }

  // Clicking anywhere outside the open menu closes it. Clicks inside the controls are
  // checked within the shadow root, where the path shows which control was hit.
  window.addEventListener(
    "pointerdown",
    (event) => {
      if (menuView && !event.composedPath().includes(host)) {
        closeMenu();
      }
    },
    true
  );
  root.addEventListener("pointerdown", (event) => {
    const path = event.composedPath();
    if (menuView && !path.includes(menu) && !path.includes(settingsButton)) {
      closeMenu();
    }
  });

  // ---- Control wiring ----------------------------------------------------------------

  playButton.addEventListener("click", togglePlay);
  muteButton.addEventListener("click", () => {
    const unmute = video.muted || video.volume === 0;
    if (unmute && video.volume === 0) {
      setVolume(1);
    }
    setMuted(video, !unmute);
    userMuted = !unmute;
  });
  settingsButton.addEventListener("click", () => (menuView ? closeMenu() : openMenu("main")));
  pipButton.addEventListener("click", togglePictureInPicture);
  fullscreenButton.addEventListener("click", toggleFullscreen);

  menu.addEventListener("click", (event) => {
    const item = event
      .composedPath()
      .find((node) => node instanceof Element && node.classList.contains("menu-item"));
    if (!item) {
      return;
    }
    if (item.dataset.view) {
      openMenu(item.dataset.view);
    } else if (item.dataset.quality) {
      selectQuality(item.dataset.quality);
      closeMenu();
    }
  });

  function pointerOverControls() {
    return document.elementFromPoint(pointer.x, pointer.y) === host;
  }

  function seekToPointer(event) {
    if (!video) {
      return;
    }
    const rect = progress.getBoundingClientRect();
    seek(((event.clientX - rect.left) / rect.width) * duration(video));
  }

  progress.addEventListener("pointerdown", (event) => {
    if (!video) {
      return;
    }
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    scrubbing = true;
    scrubPointer = event.pointerId;
    chrome.classList.add("scrubbing");
    progress.setPointerCapture(event.pointerId);
    seekToPointer(event);
  });
  progress.addEventListener("pointermove", (event) => {
    if (scrubbing) {
      seekToPointer(event);
    }
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    progress.addEventListener(type, (event) => {
      if (!scrubbing || event.pointerId !== scrubPointer) {
        return;
      }
      scrubbing = false;
      scrubPointer = null;
      chrome.classList.remove("scrubbing");
      overControls = pointerOverControls();
      scheduleHide();
    });
  }

  function volumeToPointer(event) {
    if (!video) {
      return;
    }
    const rect = volumePop.querySelector(".volume-rail").getBoundingClientRect();
    setVolume((rect.bottom - event.clientY) / rect.height);
  }

  volumePop.addEventListener("pointerdown", (event) => {
    if (!video) {
      return;
    }
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    adjustingVolume = true;
    volumePointer = event.pointerId;
    volume.classList.add("adjusting");
    volumePop.setPointerCapture(event.pointerId);
    volumeBeforeDrag = video.volume;
    volumeToPointer(event);
  });
  volumePop.addEventListener("pointermove", (event) => {
    if (adjustingVolume) {
      volumeToPointer(event);
    }
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    volumePop.addEventListener(type, (event) => {
      if (!adjustingVolume || event.pointerId !== volumePointer) {
        return;
      }
      adjustingVolume = false;
      volumePointer = null;
      volume.classList.remove("adjusting");
      overControls = pointerOverControls();
      scheduleHide();
    });
  }
})();
