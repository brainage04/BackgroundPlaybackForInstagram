const CDP = require("chrome-remote-interface");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");

async function startChrome() {
  const child = spawn(
    "node",
    [
      "-e",
      `
    const { startChrome } = require("./lib/browser");
    (async () => {
      const browser = await startChrome();
      console.log(browser.port);
      process.stdin.resume();
      process.stdin.once("end", () => browser.stop().catch(error => {
        console.error(error);
        process.exitCode = 1;
      }));
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `
    ],
    { cwd: __dirname, stdio: ["pipe", "pipe", "pipe"] }
  );
  let stderr = "";
  child.stderr.on("data", (data) => {
    stderr += data;
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const port = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) =>
      reject(new Error(`Isolated Chrome launcher exited ${code}: ${stderr}`))
    );
    const lines = createInterface({ input: child.stdout });
    lines.once("line", (line) => {
      lines.close();
      const port = Number(line);
      if (!Number.isInteger(port) || port <= 0)
        reject(new Error(`Invalid isolated Chrome port: ${line}`));
      else resolve(port);
    });
  });
  return {
    port,
    async stop() {
      child.stdin.end();
      await exited;
    }
  };
}

/**
 * @typedef {object} BrowserPage
 * @property {<T>(fn: string | (() => T)) => Promise<Awaited<T>>} evaluate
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

/** @returns {Promise<BrowserApp>} */

async function openBrowser() {
  const browser = await startChrome();
  const errors = [];
  const blocked = [];
  const clients = new Set();
  async function attach(target) {
    const client = await CDP({ port: browser.port, target });
    clients.add(client);
    await Promise.all([
      client.Page.enable(),
      client.Runtime.enable(),
      client.Fetch.enable({ patterns: [{ urlPattern: "http*" }] })
    ]);
    client.Runtime.exceptionThrown(({ exceptionDetails }) =>
      errors.push(exceptionDetails.exception?.description || exceptionDetails.text)
    );
    client.Fetch.requestPaused(async ({ requestId, request }) => {
      if (request.url === "https://offline.test/") {
        await client.Fetch.fulfillRequest({
          requestId,
          responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "text/html" }],
          body: Buffer.from(
            '<!doctype html><html><head><link rel="icon" href="data:,"></head><body></body></html>'
          ).toString("base64")
        });
      } else {
        blocked.push(request.url);
        await client.Fetch.failRequest({ requestId, errorReason: "BlockedByClient" });
      }
    });
    async function evaluate(fn, ...args) {
      const expression = typeof fn === "string" ? fn : `(${fn})(...${JSON.stringify(args)})`;
      const { result, exceptionDetails } = await client.Runtime.evaluate({
        expression,
        awaitPromise: true,
        returnByValue: true
      });
      if (exceptionDetails)
        throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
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
        clients.delete(client);
        await client.close();
        await CDP.Close({ port: browser.port, id: target });
      }
    };
  }
  try {
    const targets = await CDP.List({ port: browser.port });
    const target = targets.find((item) => item.type === "page");
    if (!target) throw new Error("Isolated Chromium has no page target");
    const page = await attach(target.id);
    return {
      page,
      errors,
      blocked,
      context: {
        async newPage() {
          return attach((await CDP.New({ port: browser.port, url: "about:blank" })).id);
        },
        async close() {
          try {
            await Promise.all([...clients].map((client) => client.close()));
          } finally {
            await browser.stop();
          }
        }
      }
    };
  } catch (error) {
    await browser.stop();
    throw error;
  }
}
module.exports = { openBrowser };
