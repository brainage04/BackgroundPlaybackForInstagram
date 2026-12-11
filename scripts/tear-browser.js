const CDP = require("chrome-remote-interface");
const { execFileSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createInterface } = require("node:readline");

const ROOT_DIR = path.resolve(__dirname, "..");
const FIXTURE_URL = "https://www.instagram.com/";
const WINDOW_SIZE = "1600,900";
const PORT_WAIT_TIMEOUT_MS = 10_000;
const PORT_POLL_INTERVAL_MS = 50;
const KILL_GRACE_MS = 2_000;
const CHILD_STOP_GRACE_MS = KILL_GRACE_MS * 2 + 1_000;
const PARENT_PORT_TIMEOUT_MS = 15_000;
const RM_MAX_RETRIES = 10;
const RM_RETRY_DELAY_MS = 100;
const EMPTY_PAGE_BASE64 = Buffer.from(
  '<!doctype html><html><head><link rel="icon" href="data:,"></head><body></body></html>'
).toString("base64");

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveChromeBin() {
  const bin = process.env.CHROME_BIN;
  if (!bin) {
    throw new Error(
      "Set CHROME_BIN to a Chromium executable (Google Chrome ignores --load-extension)."
    );
  }
  if (bin.includes("/") || bin.includes(path.sep)) {
    try {
      fs.accessSync(bin, fs.constants.X_OK);
    } catch {
      throw new Error(`CHROME_BIN is not an executable Chromium binary: ${bin}`);
    }
    return bin;
  }
  try {
    const resolved = execFileSync("which", [bin], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
    if (!resolved) {
      throw new Error(`CHROME_BIN was not found on PATH: ${bin}`);
    }
    return resolved;
  } catch {
    throw new Error(`CHROME_BIN was not found on PATH: ${bin}`);
  }
}

function preparePlantedControls(bug) {
  if (!bug) {
    return null;
  }
  const controlsPath = path.join(ROOT_DIR, "src", "player-controls.js");
  const original = fs.readFileSync(controlsPath, "utf8");
  if (bug === "outside-click") {
    const mutated = original.replace("pointer-events: none;", "pointer-events: auto;");
    if (mutated === original) {
      throw new Error('Planted bug "outside-click" did not match src/player-controls.js');
    }
    return mutated;
  }
  if (bug === "ghost-overlay") {
    const target = "hide();\n      return false;";
    const mutated = original.replace(target, "return false;");
    if (mutated === original) {
      throw new Error('Planted bug "ghost-overlay" did not match src/player-controls.js');
    }
    return mutated;
  }
  throw new Error(`Unknown planted bug: ${bug}`);
}

function waitForExit(child) {
  let spawnError = null;
  const exited = new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    child.once("exit", () => resolve());
    child.once("error", (error) => {
      spawnError = error;
      resolve();
    });
  });
  return {
    exited,
    getSpawnError: () => spawnError
  };
}

function signalProcessTree(child, signal, detached) {
  if (detached && typeof child.pid === "number") {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to signaling the direct child PID if its group already exited.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Ignore ESRCH when the process has already exited.
  }
}

async function terminateProcess(child, exited, { detached = false } = {}) {
  if (child.exitCode !== null || child.signalCode !== null) {
    if (detached && typeof child.pid === "number") {
      signalProcessTree(child, "SIGKILL", true);
    }
    await exited;
    return;
  }
  signalProcessTree(child, "SIGTERM", detached);
  let timer = null;
  await Promise.race([
    exited,
    new Promise((resolve) => {
      timer = setTimeout(() => {
        signalProcessTree(child, "SIGKILL", detached);
        resolve();
      }, KILL_GRACE_MS);
    })
  ]);
  if (timer) {
    clearTimeout(timer);
  }
  if (detached && typeof child.pid === "number") {
    signalProcessTree(child, "SIGKILL", true);
  }
  await exited;
}

function removeProfile(profile) {
  fs.rmSync(profile, {
    recursive: true,
    force: true,
    maxRetries: RM_MAX_RETRIES,
    retryDelay: RM_RETRY_DELAY_MS
  });
}

async function launchChrome(bug, onStopReady) {
  const chromeBin = resolveChromeBin();
  const plantedControls = preparePlantedControls(bug);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "igbp-tear-"));
  let chrome = null;
  let exited = Promise.resolve();
  let stopPromise = null;

  const stop = () => {
    if (stopPromise) {
      return stopPromise;
    }
    stopPromise = (async () => {
      try {
        if (chrome) {
          await terminateProcess(chrome, exited, { detached: true });
        }
      } finally {
        removeProfile(profile);
      }
    })();
    return stopPromise;
  };
  if (onStopReady) {
    onStopReady(stop);
  }

  try {
    let extensionDir = ROOT_DIR;
    if (plantedControls !== null) {
      extensionDir = path.join(profile, "ext");
      fs.mkdirSync(extensionDir, { recursive: true });
      fs.copyFileSync(
        path.join(ROOT_DIR, "manifest.json"),
        path.join(extensionDir, "manifest.json")
      );
      fs.cpSync(path.join(ROOT_DIR, "icons"), path.join(extensionDir, "icons"), {
        recursive: true
      });
      fs.cpSync(path.join(ROOT_DIR, "src"), path.join(extensionDir, "src"), { recursive: true });
      fs.writeFileSync(path.join(extensionDir, "src", "player-controls.js"), plantedControls);
    }

    chrome = spawn(
      chromeBin,
      [
        "--headless=new",
        "--no-first-run",
        "--no-default-browser-check",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        `--load-extension=${extensionDir}`,
        `--disable-extensions-except=${extensionDir}`,
        `--window-size=${WINDOW_SIZE}`,
        "about:blank"
      ],
      { stdio: "ignore", detached: true }
    );
    const exitTracker = waitForExit(chrome);
    exited = exitTracker.exited;

    const portFile = path.join(profile, "DevToolsActivePort");
    const deadline = Date.now() + PORT_WAIT_TIMEOUT_MS;
    let port = NaN;
    while (Date.now() < deadline) {
      const spawnError = exitTracker.getSpawnError();
      if (spawnError) {
        throw spawnError;
      }
      if (chrome.exitCode !== null || chrome.signalCode !== null) {
        throw new Error(
          `Chromium exited before writing DevToolsActivePort (code=${chrome.exitCode}, signal=${chrome.signalCode})`
        );
      }
      if (fs.existsSync(portFile)) {
        const raw = fs.readFileSync(portFile, "utf8").split("\n")[0]?.trim();
        const parsed = Number(raw);
        if (Number.isInteger(parsed) && parsed > 0) {
          port = parsed;
          break;
        }
      }
      await delay(PORT_POLL_INTERVAL_MS);
    }
    if (!Number.isInteger(port) || port <= 0) {
      throw new Error(`Timed out after ${PORT_WAIT_TIMEOUT_MS}ms waiting for DevToolsActivePort`);
    }
    return { port, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function runLauncher() {
  const bugIndex = process.argv.indexOf("--bug");
  const bug = bugIndex >= 0 ? process.argv[bugIndex + 1] : undefined;
  let stopFn = null;
  let shuttingDown = false;
  const shutdown = async (exitCode) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    try {
      if (stopFn) {
        await stopFn();
      }
      process.exit(exitCode);
    } catch (error) {
      console.error(error);
      process.exit(1);
    }
  };

  process.stdin.resume();
  process.stdin.once("end", () => {
    void shutdown(0);
  });
  process.once("SIGTERM", () => {
    void shutdown(0);
  });
  process.once("SIGINT", () => {
    void shutdown(0);
  });

  try {
    const browser = await launchChrome(bug, (stop) => {
      stopFn = stop;
    });
    if (shuttingDown) {
      await browser.stop();
      return;
    }
    console.log(browser.port);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    await shutdown(1);
  }
}

async function startChrome(bug) {
  resolveChromeBin();
  preparePlantedControls(bug);
  const args = [__filename, "--launcher"];
  if (bug) {
    args.push("--bug", bug);
  }
  const child = spawn("node", args, {
    cwd: __dirname,
    stdio: ["pipe", "pipe", "pipe"],
    env: process.env,
    detached: true
  });
  let stderr = "";
  child.stderr.on("data", (data) => {
    stderr += data;
  });
  const { exited } = waitForExit(child);
  let stopPromise = null;
  const stop = () => {
    if (stopPromise) {
      return stopPromise;
    }
    stopPromise = (async () => {
      try {
        if (!child.stdin.destroyed) {
          child.stdin.end();
        }
      } catch {
        // Ignore already-closed stdin.
      }
      if (child.exitCode === null && child.signalCode === null) {
        let timer = null;
        await Promise.race([
          exited,
          new Promise((resolve) => {
            timer = setTimeout(resolve, CHILD_STOP_GRACE_MS);
          })
        ]);
        if (timer) {
          clearTimeout(timer);
        }
        await terminateProcess(child, exited, { detached: true });
      } else {
        await exited;
      }
    })();
    return stopPromise;
  };

  let port;
  try {
    port = await new Promise((resolve, reject) => {
      let settled = false;
      const lines = createInterface({ input: child.stdout });
      const timer = setTimeout(() => {
        finish(() =>
          reject(
            new Error(
              `Timed out after ${PARENT_PORT_TIMEOUT_MS}ms waiting for Chromium launcher: ${stderr.trim()}`
            )
          )
        );
      }, PARENT_PORT_TIMEOUT_MS);

      const finish = (fn) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        lines.close();
        fn();
      };

      child.once("error", (error) => finish(() => reject(error)));
      child.once("exit", (code, signal) =>
        finish(() =>
          reject(
            new Error(
              `Isolated Chromium launcher exited (code=${code}, signal=${signal}): ${stderr.trim()}`
            )
          )
        )
      );
      lines.once("line", (line) => {
        const parsed = Number(line.trim());
        if (!Number.isInteger(parsed) || parsed <= 0) {
          finish(() => reject(new Error(`Invalid isolated Chromium port: ${line}`)));
        } else {
          finish(() => resolve(parsed));
        }
      });
    });
  } catch (error) {
    await stop();
    throw error;
  }

  return { port, stop };
}

/**
 * @typedef {object} BrowserPage
 * @property {<T>(fn: string | ((...args: unknown[]) => T), ...args: unknown[]) => Promise<Awaited<T>>} evaluate
 * @property {{move: (x: number, y: number, options?: {steps?: number}) => Promise<void>, down: () => Promise<void>, up: () => Promise<void>, click: (x: number, y: number) => Promise<void>}} mouse
 * @property {(url: string) => Promise<void>} goto
 * @property {(script: {content: string}) => Promise<void>} addScriptTag
 * @property {() => Promise<void>} bringToFront
 * @property {() => Promise<void>} close
 */
/**
 * @typedef {object} BrowserApp
 * @property {BrowserPage} page
 * @property {string[]} errors
 * @property {string[]} blocked
 * @property {{newPage: () => Promise<BrowserPage>, close: () => Promise<void>}} context
 */

/**
 * @param {{bug?: string, initScript?: string}} [options]
 * @returns {Promise<BrowserApp>}
 */
async function openBrowser({ bug, initScript } = {}) {
  const browser = await startChrome(bug);
  const errors = [];
  const blocked = [];
  const clients = new Set();
  let closing = false;

  async function attach(target, { installInitScript = false } = {}) {
    const client = await CDP({ port: browser.port, target });
    clients.add(client);
    let pageClosing = false;

    const enableCalls = [
      client.Page.enable(),
      client.Runtime.enable(),
      client.Fetch.enable({ patterns: [{ urlPattern: "http*" }] })
    ];
    if (installInitScript && initScript) {
      enableCalls.push(client.Page.addScriptToEvaluateOnNewDocument({ source: initScript }));
    }
    await Promise.all(enableCalls);

    client.Runtime.exceptionThrown(({ exceptionDetails }) => {
      errors.push(exceptionDetails.exception?.description || exceptionDetails.text);
    });

    client.Fetch.requestPaused(async ({ requestId, request }) => {
      try {
        if (request.url === FIXTURE_URL) {
          await client.Fetch.fulfillRequest({
            requestId,
            responseCode: 200,
            responseHeaders: [{ name: "Content-Type", value: "text/html" }],
            body: EMPTY_PAGE_BASE64
          });
        } else {
          blocked.push(request.url);
          await client.Fetch.failRequest({ requestId, errorReason: "BlockedByClient" });
        }
      } catch (error) {
        if (!closing && !pageClosing) {
          errors.push(`cdp-fetch:${error instanceof Error ? error.message : String(error)}`);
        }
      }
    });

    async function evaluate(fn, ...args) {
      const expression = typeof fn === "string" ? fn : `(${fn})(...${JSON.stringify(args)})`;
      const { result, exceptionDetails } = await client.Runtime.evaluate({
        expression,
        awaitPromise: true,
        returnByValue: true
      });
      if (exceptionDetails) {
        throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
      }
      return result.value;
    }

    let x = 0;
    let y = 0;
    let buttons = 0;
    const mouse = {
      async move(nextX, nextY, { steps = 1 } = {}) {
        const previousX = x;
        const previousY = y;
        for (let i = 1; i <= steps; i++) {
          x = previousX + ((nextX - previousX) * i) / steps;
          y = previousY + ((nextY - previousY) * i) / steps;
          await client.Input.dispatchMouseEvent({
            type: "mouseMoved",
            x,
            y,
            buttons,
            button: buttons ? "left" : "none"
          });
        }
      },
      async down() {
        buttons = 1;
        await client.Input.dispatchMouseEvent({
          type: "mousePressed",
          x,
          y,
          buttons,
          button: "left",
          clickCount: 1
        });
      },
      async up() {
        buttons = 0;
        await client.Input.dispatchMouseEvent({
          type: "mouseReleased",
          x,
          y,
          buttons,
          button: "left",
          clickCount: 1
        });
      },
      async click(nextX, nextY) {
        await mouse.move(nextX, nextY);
        await mouse.down();
        await mouse.up();
      }
    };

    return {
      evaluate,
      mouse,
      async goto(url) {
        const loaded = client.Page.loadEventFired();
        await client.Page.navigate({ url });
        await loaded;
      },
      async addScriptTag({ content }) {
        await evaluate(content);
      },
      async bringToFront() {
        await client.Page.bringToFront();
      },
      async close() {
        pageClosing = true;
        clients.delete(client);
        try {
          await client.close();
        } finally {
          await CDP.Close({ port: browser.port, id: target });
        }
      }
    };
  }

  try {
    const targets = await CDP.List({ port: browser.port });
    const target = targets.find((item) => item.type === "page");
    if (!target) {
      throw new Error("Isolated Chromium has no page target");
    }
    const page = await attach(target.id, { installInitScript: true });
    return {
      page,
      errors,
      blocked,
      context: {
        async newPage() {
          const created = await CDP.New({ port: browser.port, url: "about:blank" });
          return attach(created.id);
        },
        async close() {
          closing = true;
          try {
            await Promise.allSettled([...clients].map((client) => client.close()));
          } finally {
            await browser.stop();
          }
        }
      }
    };
  } catch (error) {
    closing = true;
    await Promise.allSettled([...clients].map((client) => client.close()));
    await browser.stop();
    throw error;
  }
}

if (require.main === module && process.argv.includes("--launcher")) {
  void runLauncher();
}

module.exports = { FIXTURE_URL, openBrowser };
