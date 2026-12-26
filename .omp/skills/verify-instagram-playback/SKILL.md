---
name: verify-instagram-playback
description: "Verify any change to the Background Playback for Instagram extension (src/*.js, manifest.json) by loading the real unpacked extension into headless Chromium and driving an offline Instagram-shaped app with real mouse input. Use before reporting any change to this repo done."
---

# Verify Instagram playback

## Never touch the live account

Automated runs never open instagram.com, never use Thomas's signed-in Chrome or relay, and never send a request to Instagram. A scripted click on a real account risks a bot flag or ban. `scripts/test-instagram-e2e.js` answers every request itself, refuses any host other than the two fixture hosts, and fails the run if one was refused. A change that needs a look on the real site is handed to Thomas as a list of steps for him to do by hand.

## What passes here and what does not

The fixture app has no Instagram markup, React or player controller. It models the layout facts that broke before: a link-wrapped video in a direct message card, a video element taller than the frame an `overflow: hidden` ancestor shows, carousel strips, the reels viewer's solid layer, pushState routing, and a page that pauses on `visibilitychange`. A pass proves the real extension code works against those shapes. It does not prove Instagram's current DOM matches them. When a bug report describes markup the fixture lacks, add that markup to the fixture first and make the case fail, then fix the extension.

## Launch

```sh
export CHROME_BIN=$(ls -d /nix/store/*-chromium-[0-9]*/bin/chromium | sort -t- -k3 -V | tail -1)
npm ci --no-audit --no-fund
npm test
```

Branded Chrome ignores `--load-extension`, so only Chromium works. `npm test` runs `scripts/test-player-controls.js` (layout and volume cases) and then `scripts/test-instagram-e2e.js` (the interactive matrix). Both launch Chromium with `--load-extension=<repo root>`, so the real `manifest.json` and both content scripts run in the page's main world. Usable: the first `ok` line prints. Run it as a `nomad-heavy` job when the host is busy.

## Doctor

Read-only, before the first run and after any surprise: `echo $CHROME_BIN && "$CHROME_BIN" --version`, then `git status -sb` to confirm the checkout is the one under test, then `ls node_modules/chrome-remote-interface`. After a run, the log must contain one `ok`/`FAIL` line for every case in `cases` and no `FAIL requests left the app hosts` line.

## Drive

The matrix in `scripts/test-instagram-e2e.js` must all pass:

- Direct message shared story: click the card at its middle, top, bottom centre, bottom left and bottom right. The page must be on `/stories/...` after 3 seconds with one navigation and no way back.
- Feed video: like, comment, share, save and caption take real clicks under the frame, and the controls pause and resume without opening the post.
- Carousel: a mouse-drag swipe moves to the next slide, the controls follow it, the like button works.
- Reel: plays, gets the controls, pauses from them, its action button takes a click.
- Background tab: with another tab brought to front, the page still reports visible and focused, hears no `visibilitychange` or `blur`, and its video is not paused. A control page on a host without the extension must see the tab hidden.
- Background media: with the page hidden and every video paused, chained `.mp4` fetches do not complete and a request aborted while hidden rejects as `AbortError`. They complete once the tab is shown. With a video playing in the background tab, `.mp4` fetches keep completing.

Add a case for every user-reported bug. Drive it through `page.hover`, `page.click` and `page.mouse`, never by calling the extension's functions or dispatching synthetic DOM events.

## Evidence

Each case compares the whole observed state with an expected object, so a pass is a positive final state (path, navigation log, click counts, paused flags), never the absence of an error. A case also fails on any uncaught page exception. Paste the `ok` list and the failing-before, passing-after output for a new case into the report.

## Cleanup

The scripts kill the Chromium they start and delete its temporary profile. Nothing else is created. If a run was killed, remove stray `/tmp/igbp-test-*` directories and stop only the Chromium PIDs you started.

## Helpers

`scripts/lib/browser.js` launches Chromium and wraps one page's mouse, evaluation and controls lookup. Both test scripts use it.

## Features

See `features/README.md`.
