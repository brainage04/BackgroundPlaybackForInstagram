A playing video keeps playing when its tab goes to the background.

## Sub-features

- `document.hidden`, `visibilityState` and `hasFocus()` report a visible, focused page.
- `visibilitychange` and window `blur` never reach the page's handlers.
- Media fetches wait in a hidden tab while no video is playing, and run once the tab is shown or a video starts playing.
- A hidden video that has called `play()` but is still at `readyState === 0` counts as not playing.
- A `playing` event while the tab stays hidden releases held media fetches.

## How to get to it (user POV)

Start a video with sound, switch to another tab.

## Driving it with test-instagram-e2e.js

The six background-tab cases: the app with the extension, media fetches waiting in a hidden tab with nothing playing and running when shown, media fetches running while a video plays, a video at `readyState === 0` holding fetches, starting playback in a hidden tab releasing held fetches, and the same app on a host without the extension as a control.

## Gotchas

Chrome pauses muted videos in background tabs itself. The case clicks the page first so the extension unmutes the video.
