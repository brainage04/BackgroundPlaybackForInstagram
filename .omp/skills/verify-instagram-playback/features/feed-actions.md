The like, comment, share and save buttons and the caption sit under a feed video. They must take clicks while the controls show.

## Sub-features

- A video element taller than its frame.
- A carousel swipe moving the controls to the new slide.

## How to get to it (user POV)

Hover a feed video, then click an action button under it.

## Driving it with test-instagram-e2e.js

The `feed video` and `carousel` cases.

## Gotchas

The controls end at the part of the video an ancestor's `overflow` clips (`clippingAncestors` in `src/player-controls.js`).
