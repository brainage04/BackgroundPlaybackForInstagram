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
  // timer instead. Their ids are negative, which Chrome's own never are.
  const BACKGROUND_FRAME_MS = 1000;
  const requestFrame = window.requestAnimationFrame.bind(window);
  const cancelFrame = window.cancelAnimationFrame.bind(window);
  let backgroundFrames = new Map();
  let runningFrames = null;
  let lastBackgroundId = 0;

  function runBackgroundFrames() {
    const frames = backgroundFrames;
    backgroundFrames = new Map();
    const now = performance.now();
    // Map iteration skips a frame that an earlier one in the same batch cancels.
    runningFrames = frames;
    for (const callback of frames.values()) {
      try {
        callback(now);
      } catch (error) {
        reportError(error);
      }
    }
    runningFrames = null;
  }

  window.requestAnimationFrame = function (callback) {
    if (!reallyHidden() || typeof callback !== "function") {
      return requestFrame(callback);
    }
    if (backgroundFrames.size === 0) {
      setTimeout(runBackgroundFrames, BACKGROUND_FRAME_MS);
    }
    lastBackgroundId -= 1;
    backgroundFrames.set(lastBackgroundId, callback);
    return lastBackgroundId;
  };

  window.cancelAnimationFrame = function (id) {
    if (id < 0) {
      backgroundFrames.delete(id);
      runningFrames?.delete(id);
    } else {
      cancelFrame(id);
    }
  };

  // visibilitychange is dispatched at document and bubbles, so a capture listener on
  // window, registered before any of Instagram's, sees it first and stops it.
  window.addEventListener(
    "visibilitychange",
    (event) => {
      stop(event);
      if (!reallyHidden()) {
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
