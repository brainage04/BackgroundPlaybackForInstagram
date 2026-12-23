A shared story in a direct message thread is a link card holding a preview video. Clicking anywhere on the card must open the story and keep it open.

## Sub-features

- Click the middle, top or bottom strip of the card.
- The story page shows controls on its own video.

## How to get to it (user POV)

Open `/direct/t/<thread>/`, click a story card whose link is `/stories/<user>/<id>?reel_id=...`.

## Driving it with test-instagram-e2e.js

The five `a shared story in a direct message opens and stays open...` cases. They hover the point, click it, wait, nudge the pointer and read the path and navigation log.

## Gotchas

- Controls over a card's bottom 88 px took its clicks until `isLinkCard` in `src/player-controls.js` skipped link-wrapped videos on `/direct/`.
- Whether Instagram's real card nests the video inside the `<a>` is unverified here. A report of a story that opens and closes again at once on the real site needs a manual check with the extension disabled and enabled.
