A playing video keeps playing when its tab goes to the background.

## Sub-features

- `document.hidden`, `visibilityState` and `hasFocus()` report a visible, focused page.
- `visibilitychange` and window `blur` never reach the page's handlers.

## How to get to it (user POV)

Start a video with sound, switch to another tab.

## Driving it with test-instagram-e2e.js

The two background-tab cases: the app with the extension, and the same app on a host without it as a control.

## Gotchas

Chrome pauses muted videos in background tabs itself. The case clicks the page first so the extension unmutes the video.
