// Shared by the extension's browser tests: launches Chromium with the real unpacked
// extension and wraps one page's input, evaluation and controls lookups.
const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const root = path.resolve(__dirname, "..", "..");

// Branded Google Chrome ignores --load-extension since version 137, so this needs Chromium.
const chromeCandidates = [process.env.CHROME_BIN, "chromium", "chromium-browser"].filter(Boolean);

function findChrome() {
  for (const candidate of chromeCandidates) {
    try {
      execFileSync("which", [candidate], { stdio: "ignore" });
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error("Could not find Chromium. Set CHROME_BIN to a Chromium executable.");
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Runs in every fixture page before the extension. The controls' shadow root is closed, so
// tests open it to find the controls' positions.
const pageHelpers = `
  {
    const attachShadow = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      return attachShadow.call(this, { ...init, mode: "open" });
    };
    window.testHost = () =>
      [...document.querySelectorAll("div")].find((element) => element.style.zIndex === "2147483647");
  }`;

function readHost() {
  const host = window.testHost();
  if (!host || host.style.display !== "block") {
    return { display: "none" };
  }
  const box = host.getBoundingClientRect();
  return {
    display: "block",
    left: Math.round(box.left),
    top: Math.round(box.top),
    width: Math.round(box.width),
    height: Math.round(box.height)
  };
}

function testPage(client, errors, release) {
  const { HeapProfiler, Input, Runtime } = client;
  const evaluate = async (fn, ...args) => {
    const { result, exceptionDetails } = await Runtime.evaluate({
      expression: `(${fn})(...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true
    });
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    }
    return result.value;
  };
  const mouse = (type, [x, y], buttons = 0) =>
    Input.dispatchMouseEvent({
      type,
      x,
      y,
      buttons,
      button: type === "mouseMoved" && !buttons ? "none" : "left",
      clickCount: type === "mouseMoved" ? 0 : 1
    });
  const box = (selector) =>
    evaluate((selector) => {
      const { left, top, right, bottom } = window
        .testHost()
        .shadowRoot.querySelector(selector)
        .getBoundingClientRect();
      return { left, top, right, bottom, x: (left + right) / 2, y: (top + bottom) / 2 };
    }, selector);
  return {
    errors,
    evaluate,
    mouse,
    box,
    release,
    host: () => evaluate(readHost),
    collectGarbage: () => HeapProfiler.collectGarbage(),
    async control(selector) {
      const { x, y } = await box(selector);
      return [x, y];
    },
    async hover([x, y]) {
      await mouse("mouseMoved", [x - 5, y]);
      await mouse("mouseMoved", [x, y]);
      await delay(200);
    },
    async click(point) {
      await mouse("mouseMoved", point);
      await mouse("mousePressed", point, 1);
      await mouse("mouseReleased", point);
      await delay(200);
    },
    waitForPlaying: () =>
      evaluate(
        () =>
          new Promise((resolve) => {
            const check = () => (window.playing ? resolve() : setTimeout(check, 20));
            check();
          })
      )
  };
}

async function startChrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "igbp-test-"));
  const chrome = spawn(
    findChrome(),
    [
      "--headless=new",
      ...(process.env.CHROME_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      `--load-extension=${root}`,
      `--disable-extensions-except=${root}`,
      "--window-size=1600,900",
      "about:blank"
    ],
    { stdio: "ignore" }
  );
  const portFile = path.join(profile, "DevToolsActivePort");
  for (let i = 0; i < 300 && !fs.existsSync(portFile); i++) {
    await delay(100);
  }
  const port = Number(fs.readFileSync(portFile, "utf8").split("\n")[0]);
  const stop = async () => {
    const exited = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill();
    await exited;
    fs.rmSync(profile, { recursive: true, force: true });
  };
  return { port, stop };
}

module.exports = { delay, pageHelpers, startChrome, testPage };
