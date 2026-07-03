# FitWindow

**Fill the browser window with any video — without OS fullscreen.**

FitWindow makes the video you're watching expand to fill the entire *browser
window*, not the whole screen. That distinction is the whole point: if you run
a split-screen setup (browser occupying half your monitor), native fullscreen
takes over the entire display. FitWindow keeps the video confined to the
window, exactly where you put it.

It works by applying CSS directly to the video element (no Fullscreen API),
so the browser window's size and position are never touched.

## How to use

Any of these toggles fullscreen on the current tab:

- **Toolbar icon** — click the FitWindow button, then "Toggle Fullscreen"
- **Right-click menu** — right-click a video → **FitWindow: fill this window**
- **Keyboard** — <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> (Windows/Linux) or <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> (Mac)
- **Hover button** — hover a video and click the **⛶** button in its top-right corner

Press <kbd>Esc</kbd> (or toggle again) to exit and restore the page exactly as it was.

FitWindow targets the `<video>` on the page first, falling back to
iframes/canvas/images, so it also works with embedded players.

## Privacy

**No data collection. No tracking. No external servers. No remote code.**
FitWindow runs entirely on your device and only activates on the current tab
when you explicitly invoke it. See [PRIVACY.md](PRIVACY.md). It's open
source — this repository is the complete extension.

## Install for development (Load Unpacked)

Clone this repo, open `chrome://extensions` (or `brave://extensions`), enable **Developer mode**, click **Load unpacked**, and select the repo folder.
