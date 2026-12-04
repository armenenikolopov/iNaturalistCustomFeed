# iNaturalist Custom Feed

A Chrome extension that adds two tabs to your iNaturalist dashboard
(`inaturalist.org/home`), next to **All Updates · Your Content · Following · Real Time Discussions**:

| Tab | Shows |
| --- | --- |
| **Notifications** | Everything in the speech-bubble 💬 menu in the header: comments and IDs on **your observations**, comments and IDs on **observations you've commented on or identified**, and places you were **@mentioned**. Nothing else: no new uploads from people you follow, no site-wide discussions. |
| **Mine + Mentions** | Only comments and IDs on **your own observations**, plus **@mentions** of you. |

Each item shows who did what, the observation photo, the ID (taxon, plus *improving*, *maverick* or *withdrawn* when that applies) or the comment text, and the observation's taxon and place. Unread items get a green bar.

Each tab also has:

* **Unread only**: hide notifications you've already seen.
* **Mark all as read**: does the same thing as opening the speech-bubble menu.
* **Refresh** and **Load more**: the feed pages back through your full history, not just the last ~10 items the popup shows.

## Install (unpacked)

1. Download this repository (green **Code** button → *Download ZIP*, then unzip it), or `git clone` it.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the folder that contains `manifest.json`.
5. Go to <https://www.inaturalist.org/home> while signed in. The two new tabs appear at the end of the tab row.

To make one of the new tabs open by default, right-click the extension icon → **Options**
(or **Details → Extension options** on `chrome://extensions`).

## How it works

The dashboard's speech-bubble menu loads `/users/new_updates?notification=activity,mention`.
Those are the same "update actions" that the public iNaturalist API serves at
[`GET /v1/observations/updates`](https://api.inaturalist.org/v1/docs/#!/Observations/get_observations_updates),
which has two useful filters:

* `observations_by=owner`: activity on your own observations
* `observations_by=following`: activity **and mentions** on other people's observations you're subscribed to
  (commenting on or identifying an observation subscribes you to it)

The extension merges those two streams newest-first. **Mine + Mentions** keeps only the `mention` items from the
second stream. When a comment both replies in a thread you follow and @mentions you, iNaturalist creates two
update actions; the extension shows that as one row with an **@ mention** badge.

Authentication reuses your existing iNaturalist login: the extension reads the API token that iNaturalist
already puts in the page (falling back to `/users/api_token`). It never sees your password and sends nothing
anywhere except to iNaturalist. Requests are spaced out to stay within iNaturalist's API rate guidelines.

Only observation activity is covered. `/v1/observations/updates` doesn't return mentions in journal posts or
forum-style comments elsewhere on the site, so those don't appear in these tabs.

## Development

```
manifest.json        MV3 manifest
src/content.js       injects the tabs, calls the API, renders the feed
src/feed.css         styles (all classes prefixed icf-)
options/             default-tab setting
test/                Playwright smoke test against a mock dashboard + mock API
```

Run the smoke test (needs Node and Playwright with Chromium):

```bash
npm test
```

It loads the unpacked extension into Chromium, serves a copy of the dashboard markup with fake API responses,
and checks the tabs, merging/deduplication, tab switching, back-button behaviour, unread filter and mark-as-read.

## License

MIT
