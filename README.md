# Wingsuit

Talk to your Windows PC and watch it do things, live.

Wingsuit sees your screen, hears your voice, and clicks and types for you while the two of you talk. You can change your mind halfway through a task, ask where something is, or just say "pause the music". It was built as an independent take on the idea behind OpenAI's Skydive, using Google's Gemini Live API.

![The Wingsuit bar while it is listening](docs/images/bar.png)

## What it can do

- **Work your apps.** It clicks, types, scrolls and drags with its own orange pointer. Your mouse goes back where it was after every click.
- **Know your PC.** It opens folders, finds files by name, starts programs and switches between windows without hunting for them on screen.
- **Control music properly.** It plays, pauses and skips, then checks what is really playing before it answers.
- **Handle everyday settings.** Volume, window size, Windows Settings pages, battery and storage.
- **Show instead of do.** Ask "where's that button?" and it circles it on your screen.

![Wingsuit pointing things out on the screen](docs/images/pointing.png)

## Try it

You need Windows 10 or 11, [Node.js](https://nodejs.org) 22 or newer, and a free [Gemini API key](https://aistudio.google.com/apikey).

```
npm install
npm start
```

The first time it opens, paste your key. Then press the orange mic and talk. Headphones work best.

| Say | What should happen |
|---|---|
| "Open my downloads" | The folder opens |
| "Find my resume and open it" | It searches by name and opens the newest match |
| "Play Last Last by Burna Boy" | It searches Spotify, plays it, and checks the song is right |
| "Where do I change my wallpaper?" | It points to it, or opens that Settings page |
| "Open Notepad and write a haiku… no wait, make it about pizza" | It switches to the new idea |

### Controls

| | |
|---|---|
| `Ctrl` + `Shift` + `Space` | Start or stop |
| `Esc` twice, or say "stop" | Stop right away |
| **X** on the bar | Close it completely |
| **–** on the bar | Hide it (bring it back from the icon near the clock) |

## Build the installer

```
npx electron-builder --win
```

This makes `dist/Wingsuit Setup.exe`, a normal one-click installer. It isn't code-signed, so Windows shows a warning the first time someone opens it.

## Safety and privacy

Wingsuit controls a real computer, so the limits are in ordinary code (`app/gate.js`) and not only in the AI's instructions.

- **It asks first** when it recognizes a step that sends, posts, deletes, buys, installs or runs something, types into a terminal, or clicks on a page about money.
- **It won't type into boxes Windows marks as passwords.**
- **It can only open files it found by searching**, never a path it made up.
- **An orange edge around the screen** means it is on. It turns itself off after 8 quiet minutes.

![Wingsuit asking before it clicks Send](docs/images/approval.png)

These checks catch a lot, not everything. Keep an eye on it.

**What leaves your PC:** while it's on, your main screen, your microphone, and the names of files, folders, windows and songs it looks up go to Google's Gemini API. On a free key, Google may use that data to improve its products, and people may review it. Close anything private first. Your key is stored only on your PC, encrypted with Windows' own protection when it's available.

## How it works

```mermaid
flowchart LR
  You -- voice --> Bar[Bar: mic, speaker, screen capture]
  Screen -- 1 picture a second --> Bar
  Bar --> Main[main.js]
  Main <-- one live connection --> Gemini[Gemini Live]
  Main --> Gate{gate.js: safe?}
  Gate -- yes --> Hands[native.js: mouse and keyboard]
  Gate -- not sure --> Ask[Ask the user]
  Ask -- approved --> Hands
  Hands --> Screen
```

The full explanation, with the reasons behind each choice, is in [docs/how-it-works.md](docs/how-it-works.md).

| File | What it does |
|---|---|
| `app/main.js` | Runs the session and every step |
| `app/live.js` | The connection to Gemini, the AI's instructions and its tools |
| `app/native.js` | Mouse, keyboard, windows and volume, through the Windows API |
| `app/gate.js` | Decides which steps need a human click first |
| `app/pc.js` | Finds folders, files and installed programs by name |
| `app/music.js` | Plays, pauses and skips, then checks the result |
| `app/bar.*` | The bar: microphone, speaker, screen capture, approval card |
| `app/overlay.*` | The orange pointer, circles, arrows and labels |
| `app/setup.*` | First-run page for the key |
| `app/preload.js` | The narrow bridge between the windows and `main.js` |

## Tests

```
npm test
```

This checks the safety rules, file search and music logic. Two more tests run the whole app against a stand-in for Gemini, with no key or internet; [docs/testing.md](docs/testing.md) explains how.

## Known limits

- Windows only, and only the main screen.
- Gemini Live accepts one picture a second, so fast-moving things are hard for it.
- Windows has a single real mouse, so each click borrows it for a fraction of a second. You and Wingsuit share one keyboard.
- It can't control apps that run as administrator.

## Credits

Built with [Electron](https://www.electronjs.org), [Koffi](https://koffi.dev) and the [Gemini Live API](https://ai.google.dev/gemini-api/docs/live). Not made by or connected to OpenAI or Google.
