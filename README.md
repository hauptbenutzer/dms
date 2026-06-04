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
- **Zoom & pan** — scroll to zoom in/out, drag to pan. Granularity adapts
  automatically (year → month → week → day → hour → minute), or pin a level
  with the dropdown.
- **Read the stream** — click any bar to open the message reader at that exact
  moment. Scroll up/down to read earlier/later messages continuously.

## Data format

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
