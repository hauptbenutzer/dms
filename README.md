# DM Explorer

A client-side web app for exploring old private direct messages. Everything
runs in the browser — **no server, no upload, no build step**. Your data never
leaves the page.

## Running it

Just open `index.html` in a browser (double-click works), or serve the folder
statically:

```bash
python3 -m http.server 8000   # then visit http://localhost:8000
```

Then either **Load sample data** to try it immediately, or drop in your own
JSON export.

## What it does

- **Timeline** — a histogram of how many messages were sent per time unit.
- **Responsive / mobile** — on narrow or portrait viewports the timeline
  rotates so time runs down the screen; one-finger drag pans, two-finger pinch
  zooms, and a tap opens the reader — all vertical, natural gestures. The
  toolbar collapses behind a menu button, and the reader can be dismissed by
  swiping it to the right.
- **Zoom & pan** — scroll to zoom in/out, drag to pan. Granularity adapts
  automatically (year → month → week → day → hour → minute), or pin a level
  with the dropdown.
- **Read the stream** — click a bar to open the message reader. The cursor's
  vertical position within the bar picks where in that time unit you land
  (top/above the bar = earliest message, baseline = latest); a crosshair and
  dot preview the exact spot. Scroll up/down to read continuously.
- **Color by author** — on by default, with a legend. Two styles: *Dominant
  over time* (the default) or *Stacked* (each bar split into per-author count
  slices). *Dominant over time* (the bar is filled with ~1px rows, each covering an equal share of
  the unit's messages in chronological order, colored by that group's dominant
  author — top = earliest, bottom = latest). Splitting by message share keeps
  the bar fully filled regardless of how clustered the messages are.

## Data formats

The format is detected automatically from the file. Two are supported.

### Plain text (`.txt`)

Messages separated by a line of `+` characters. The first line of each block is
a header `YYYY/MM/DD HH:MM[:SS] Sender Name`; everything after it (until the
next separator) is the message body, which may span multiple lines:

```
+++++++++++++++++++++++++++++++++++++++
2011/10/12 17:23 Yasmin Gül
Hey,
du kriegst noch Geld von mir :)
+++++++++++++++++++++++++++++++++++++++
2011/10/12 18:05 Me
kein stress :)
```

Timestamps are interpreted in your local timezone. Sender names may contain
spaces and non-ASCII characters.

### JSON

Drop in a JSON file shaped like this:

```json
{
  "conversation": { "name": "Chat with Sam" },
  "messages": [
    { "timestamp": "2021-03-04T19:22:10Z", "sender": "Sam", "text": "hey, you up?" },
    { "timestamp": 1614885730000,          "sender": "Me",  "text": "yeah what's up" }
  ]
}
```

A bare array of message objects also works:

```json
[
  { "timestamp": "2021-03-04T19:22:10Z", "sender": "Sam", "text": "hey" }
]
```

### Field aliases

The loader is tolerant of common export shapes:

| Concept   | Accepted keys |
|-----------|---------------|
| timestamp | `timestamp`, `time`, `date`, `ts`, `created_at`, `createdAt`, `sent_at` |
| sender    | `sender`, `from`, `author`, `user`, `sender_name`, `senderName`, `name` |
| text      | `text`, `content`, `message`, `body`, `value` |

Timestamps may be ISO 8601 strings, epoch **milliseconds**, or epoch
**seconds** (numbers below `1e12` are treated as seconds).

The sender named `me`/`you`/`self` (case-insensitive) is rendered on the
right; otherwise the last distinct sender is used as "me".

## Files

- `index.html` — markup and the empty/drop state.
- `styles.css` — dark theme.
- `app.js` — data loading, timeline rendering (canvas), zoom/pan, and the
  reader. No dependencies.
