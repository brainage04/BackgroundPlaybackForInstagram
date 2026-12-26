// Runs in Instagram's own page context before its scripts load. Instagram pauses its
// video player when the page reports itself hidden or the window loses focus, so this
// makes the page always look visible and focused to Instagram's code.
(() => {
  "use strict";

  const reallyHidden = Object.getOwnPropertyDescriptor(Document.prototype, "hidden").get.bind(
    document
  );

  const alwaysVisible = {
    hidden: false,
    visibilityState: "visible"
  };

  for (const [name, value] of Object.entries(alwaysVisible)) {
    Object.defineProperty(document, name, {
      configurable: true,
      get: () => value
    });
  }

  Object.defineProperty(document, "hasFocus", {
    configurable: true,
    value: () => true
  });

  const stop = (event) => event.stopImmediatePropagation();

  // Chrome runs no animation frames in a background tab, and Instagram, told the tab is
  // visible, keeps requesting them (about 500 a minute while a reel plays). They would
  // pile up until the tab is shown again, so frames requested in the background run on a
  // timer instead.
  const BACKGROUND_FRAME_MS = 1000;
  const requestFrame = window.requestAnimationFrame.bind(window);
  const cancelFrame = window.cancelAnimationFrame.bind(window);
  const backgroundFrames = new Map();
  let backgroundTimer = 0;

  function runBackgroundFrames() {
    clearTimeout(backgroundTimer);
    backgroundTimer = 0;
    const now = performance.now();
    // Frames requested by these callbacks belong to the next batch.
    for (const id of [...backgroundFrames.keys()]) {
      const callback = backgroundFrames.get(id);
      backgroundFrames.delete(id);
      try {
        callback?.(now);
      } catch (error) {
        reportError(error);
      }
    }
  }

  window.requestAnimationFrame = function (callback) {
    const id = requestFrame(callback);
    if (reallyHidden()) {
      // Chrome's own id is kept, so it can't clash with a frame Chrome runs.
      cancelFrame(id);
      backgroundFrames.set(id, callback);
      backgroundTimer ||= setTimeout(runBackgroundFrames, BACKGROUND_FRAME_MS);
    }
    return id;
  };

  window.cancelAnimationFrame = function (id) {
    backgroundFrames.delete(Number(id));
    cancelFrame(id);
  };

  // Chrome does not load a video in a hidden tab: its element stays at readyState 0 until
  // the tab is shown. Instagram's player does not notice and keeps fetching the same video
  // byte range while it waits (thousands of requests and gigabytes of memory within a
  // minute of opening a reel in a background tab). Hold media fetches while the tab is
  // really hidden and no video is playing, and let them run once the tab is shown or a
  // video starts playing. A video already playing keeps fetching, so background playback
  // still works.
  const MEDIA_URL = /\.mp4(?:[?#]|$)/i;
  const nativeFetch = window.fetch.bind(window);
  const heldMediaFetches = [];

  function isMediaRequest(input) {
    const url =
      typeof input === "string"
        ? input
        : typeof input?.url === "string"
          ? input.url
          : String(input);
    return MEDIA_URL.test(url);
  }

  function hasPlayingVideo() {
    for (const video of document.querySelectorAll("video")) {
      if (!video.paused && !video.ended && video.readyState >= 1) {
        return true;
      }
    }
    return false;
  }

  function releaseMediaFetches() {
    if (reallyHidden() && !hasPlayingVideo()) {
      return;
    }
    for (const entry of heldMediaFetches.splice(0)) {
      entry.signal?.removeEventListener("abort", entry.onAbort);
      if (entry.signal?.aborted) {
        entry.reject(entry.signal.reason);
      } else {
        nativeFetch(entry.input, entry.init).then(entry.resolve, entry.reject);
      }
    }
  }

  window.fetch = function (input, init) {
    if (!reallyHidden() || !isMediaRequest(input) || hasPlayingVideo()) {
      return nativeFetch(input, init);
    }
    return new Promise((resolve, reject) => {
      const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const entry = { input, init, signal, resolve, reject, onAbort: null };
      entry.onAbort = () => {
        const index = heldMediaFetches.indexOf(entry);
        if (index >= 0) {
          heldMediaFetches.splice(index, 1);
          reject(signal.reason);
        }
      };
      heldMediaFetches.push(entry);
      signal?.addEventListener("abort", entry.onAbort, { once: true });
    });
  };

  document.addEventListener("playing", releaseMediaFetches, true);

  // visibilitychange is dispatched at document and bubbles, so a capture listener on
  // window, registered before any of Instagram's, sees it first and stops it.
  window.addEventListener(
    "visibilitychange",
    (event) => {
      stop(event);
      if (!reallyHidden()) {
        releaseMediaFetches();
        requestFrame(runBackgroundFrames);
      }
    },
    true
  );

  // Element blur events also pass through window's capture phase; only the window's own
  // blur means the tab or window lost focus. Instagram's inputs keep their blur handlers.
  window.addEventListener(
    "blur",
    (event) => {
      if (event.target === window) {
        stop(event);
      }
    },
    true
  );
})();
