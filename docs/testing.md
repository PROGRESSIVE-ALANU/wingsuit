# Testing

## Quick tests

```
npm test
```

Runs anywhere Node does. Covers the safety rules (`gate.test.js`), file and program search (`pc.test.js`) and music control (`music.test.js`).

## Whole-app tests

These start the real app with a stand-in for Gemini and a stand-in for the mouse and keyboard, so they need no key and touch nothing on the computer. They run on **Linux** with a display (a virtual one is fine) and need `xdotool` and ImageMagick.

```
npm install
xvfb-run -s "-screen 0 1280x720x24" node test/e2e.js screenshots
xvfb-run -s "-screen 0 1280x720x24" node test/quit.js
```

- `e2e.js` talks to the app as Gemini would, and checks the answers: approvals, password boxes, "stop", reconnecting, files, music, volume. It saves screenshots to the folder you name.
- `quit.js` closes the app in five different states and checks that nothing is left running.

## By hand, on Windows

The automatic tests can't cover the real Gemini or real Windows apps. Before sharing a new version, check these:

1. "What's on my screen?" gets a correct answer.
2. "Open my downloads" opens the folder.
3. Ask for a song on Spotify, then say "pause it". It should stop, and say so only once it has.
4. "Turn the volume down to 30."
5. Move the mouse while it works. Your pointer should stay yours.
6. Press `Esc` twice. The orange edge disappears.
7. Press the **X**. It's gone from Task Manager.
