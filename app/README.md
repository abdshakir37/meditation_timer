# Meditation Timer (web app / PWA)

The `project/Meditation Timer.dc.html` design, built as an installable web app. It is plain HTML, CSS and JS with no build step, styled with the Modernist design system (`modernist.css`, copied from `project/_ds/…/styles.css`).

## Run

Serve this folder over HTTP. Service workers and "Add to Home Screen" need `http://localhost` or HTTPS.

```sh
cd app && python3 -m http.server 8000
```

On an iPhone, open the HTTPS URL in Safari, then choose Share, then Add to Home Screen.

## What's in it

- **Set:** choose 10 to 60 minutes, then press Start.
- **In session:** the countdown, its progress, when it ends, and End.
- **Complete:** the tone rings 10 times. Stop silences it; Done goes back to Set.
- **Settings** (the sliders icon, top right):
  - **Theme:** Quiet, Ring, List or Night. Each one restyles the same screens; the CSS is in `app.css` under "Themes".
  - **Tone:** bell, bowl or chime. Tapping one plays a single-ring preview.
  - Your choices are saved.
- **Testing:** add `#test` to the URL to get a 1-minute option.

The original Grid look from the handoff design is still the base CSS, but it isn't offered as a theme, because its crossing heavy rules caused a visual line illusion. The prototype-only pieces (phone frame, fake status bar, simulated lock screen, demo speed) were left out.

## How the tone plays with the screen off

iOS pauses a web page's JavaScript when the phone locks, but it keeps playing media. So pressing Start builds one WAV file: silence for the whole session, then the tone. Then it plays that file. The tone is part of the recording, so it sounds on time while the phone is locked. The lock screen shows "Meditation · N min" as Now Playing.

- The file is 8 kHz, 8-bit mono, about 29 MB for 60 minutes. It is built in memory in about 50 ms.
- The countdown always reads the wall clock, so it is correct again as soon as the screen wakes.
- If another app or a phone call interrupts playback, the page plays the tone itself through Web Audio when it next sees that the session has ended.
- It plays through the media volume, not the ringer, so the silent switch doesn't mute it. The media volume must be turned up.
- Closing the app (swiping it away) stops the timer. A web app can't schedule a local notification on iOS. That would need the native app.
