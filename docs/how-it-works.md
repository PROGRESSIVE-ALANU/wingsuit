# How Wingsuit works

## The idea

Most computer-control tools work in turns: take a screenshot, think, click once, take another screenshot. That is slow, and you can't talk to it while it works.

Wingsuit keeps one connection open the whole time. Your voice and your screen flow up, and speech and actions flow down, all at once. That is what lets you interrupt it, correct it, or keep chatting while it clicks.

## One request, start to finish

You say "find my resume and open it".

1. `bar.js` turns your microphone into 40-millisecond pieces of audio. `main.js` passes them on, and `live.js` sends them to Gemini. Pictures of the screen go up the same way.
2. Gemini answers with a **tool call**: `find_files` with the words "resume".
3. `pc.js` searches your folders and returns the matches, each with a short id such as `f1`.
4. Gemini calls `open_item` with `f1`.
5. `main.js` checks that `f1` really came from a search. If it is a program, it asks you first. Then it opens the file.
6. A fresh picture of the screen goes up, **before** the tool reports back, so Gemini sees the result and not the old screen.
7. Gemini says it's open.

## The parts

### `live.js`: the connection

One WebSocket carries everything. Three things need care:

- **Time limits.** Google closes each connection after about ten minutes. The server hands out a "resumption handle", and Wingsuit uses it to reconnect without losing the conversation.
- **Picky settings.** If the server rejects an optional setting, Wingsuit drops it and tries again instead of failing.
- **Waiting its turn.** Actions are marked as blocking, so the AI waits for each result before choosing the next step.

The AI's instructions and its list of tools are in this file too.

### `native.js`: the hands

This talks to Windows directly, using Koffi to call the Windows API from JavaScript. It runs as **two separate small processes**:

- `input` moves the mouse, types, handles windows, and watches for a double `Esc`.
- `look` asks Windows what is under a point ("a button called Send"), using the same system screen readers use. It also handles the volume.

They are separate because asking a frozen app a question can hang. If `look` gets stuck, it is restarted, and the rest keeps running.

**Its own pointer.** Windows has only one real mouse pointer. Wingsuit draws an orange one on a see-through window over the screen. For a click, it moves the real pointer, presses, and puts it back, in a little over a tenth of a second. The move and the press are sent as one unit, so a bump of your mouse can't move the click.

**Shared keyboard.** If you click somewhere else while it is typing, it stops, so the text doesn't land in the wrong window.

### `gate.js`: the brakes

Every mouse and keyboard step goes through one function that returns `ok`, `ask` or `refuse`. It looks at facts from Windows, not the AI's word for it:

- what the thing under the pointer is called
- which program is in front, and its title
- whether the box being typed in is a password box

The AI can also mark a step as sensitive. That can only add a question, never remove one.

While the approval card is up, the screen may change. After you press **Do it**, Wingsuit looks again and only clicks if the target is still the same.

The card can't be pressed by the AI. The bar is hidden from the pictures Gemini gets, it moves out of the way if a click would land on it, and Wingsuit refuses to click its own windows.

### `pc.js`: knowing the computer

- **Folders** come from Windows itself, so they are right even when OneDrive has moved them.
- **File search** starts with the nearest folders and works outwards, with a time limit. Closer matches come first, then newer files.
- **Programs** come from the Start menu shortcuts.

It only ever looks at names, dates and sizes, never inside a file.

### `music.js`: do it, then check

An early version clicked where it thought the pause button was, and said "paused" while the song kept playing. Now it:

1. Sends the pause command straight to Spotify's window.
2. Reads the window title. Spotify shows `Artist - Song` while playing and `Spotify Premium` or `Spotify Free` when paused, so the title proves whether it worked.
3. If that fails, or something else is playing, uses the Windows media controls.
4. Reports `done: true` only when it has checked.

For two minutes after music comes up, every action also reports what is playing, so the AI notices a wrong song.

### `bar.js`: ears, eyes and voice

- **Echo.** The microphone hears the speakers, so song lyrics could sound like you talking. Wingsuit asks the browser engine to subtract everything the PC is playing.
- **Pictures.** One a second at most, and only when the screen has changed, plus one after each action.
- **Positions.** The AI points using 0 to 1000 across and down, so it works on any screen size.

## Problems that shaped it

| Problem | What fixed it |
|---|---|
| It said things were done when they weren't | Tools check the result and report it, and the AI is told to trust only that |
| It didn't know where Downloads was | `pc.js` |
| It took over the user's mouse | A drawn pointer, with the real one borrowed only for the click |
| There was no obvious way to close it | The X is always there, and closing doesn't wait for anything |
| A frozen app could freeze Wingsuit | Separate helper processes with time limits |
