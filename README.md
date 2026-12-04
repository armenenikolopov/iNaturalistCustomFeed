# iNaturalist Custom Feed

A Chrome extension that adds two tabs to your iNaturalist dashboard
(`inaturalist.org/home`), next to **All Updates · Your Content · Following · Real Time Discussions**:

| Tab | Shows |
| --- | --- |
| **Notifications** | Everything in the speech-bubble 💬 menu in the header: comments and IDs on **your observations**, comments and IDs on **observations you've commented on or identified**, and places you were **@mentioned**. Nothing else: no new uploads from people you follow, no site-wide discussions. |
| **Mine + Mentions** | Only comments and IDs on **your own observations**, plus **@mentions** of you. |

The feed looks the same as iNaturalist's own dashboard. The extension builds the same HTML that
iNaturalist uses for its **Your Content** cards, so the site's own stylesheets style it. Each card has:

* a heading in the popup's wording, e.g. *"juandrophthora added an identification to an observation by you"* or
  *"jihanmakayla mentioned you in an observation by fertam"*
* the observation block: photo, taxon, observer, date, ID count, place, and **View Observation**
* the latest comment or ID, with **Agree?** where iNaturalist would show it
* **Show More...**, which expands the whole conversation on that observation

As on the native dashboard, activity is grouped one card per observation, and @mentions get their own card.
Times follow iNaturalist's format: the time of day for anything from today (e.g. *01:25 PM*), otherwise the date
(*Dec 3*, or *Oct 15, 2025* for earlier years). Notifications you haven't seen yet have a small green **New** label.

### Unread counts and "since your last visit"

* **Unread count on each tab button**, e.g. *Notifications (3)*. This uses iNaturalist's own read/unread flag, the
  one behind the number on the speech bubble. A comment that is both a reply in a thread you follow and an
  @mention of you counts once.
* **A divider in the feed** between what's new since your last visit to the dashboard and what you'd already been
  shown: *"Earlier · before your last visit (today at 7:56 PM)"*, or *"Nothing new since your last visit"*. This is
  kept in your browser and doesn't depend on iNaturalist's read flags, so it still works after you've opened the
  speech-bubble menu (which marks everything read).

**How iNaturalist decides what's read.** Each notification keeps a list of who it was sent to and who has seen it.
It counts as read for you once you either open the speech-bubble menu, which marks up to 200 unread notifications
as read even if you don't click any, or open that observation's page, which marks every notification for that
observation as read. Looking at the dashboard tabs, or at an observation in Identify, doesn't count.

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

Your dashboard opens on **Notifications** instead of All Updates. To change that, right-click the
extension icon → **Options** (or **Details → Extension options** on `chrome://extensions`) and pick
Mine + Mentions or All Updates. Links that name a tab, like `/home?tab=following`, still open that tab.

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
src/feed.css         toolbar styles only; feed cards use iNaturalist's own CSS
options/             default-tab setting
test/                Playwright smoke test against a mock dashboard + mock API
```

Run the smoke test (needs Node and Playwright with Chromium):

```bash
npm test
```

It loads the unpacked extension into Chromium, serves a copy of the dashboard markup with fake API responses,
and checks the tabs, grouping, mention cards, Show More, tab switching, back-button behaviour, the unread filter
and mark-as-read. Screenshots go to `test/out/`.

For screenshots that look like the real site, put Bootstrap 3's `bootstrap.min.css` and iNaturalist's compiled
`dashboard.css` and `identifications.css` (from `app/assets/stylesheets` in the
[iNaturalist repo](https://github.com/inaturalist/inaturalist)) in `test/vendor/css/`, and Bootstrap's fonts in
`test/vendor/fonts/`. That folder is git-ignored. The test runs without it, just unstyled.

## License

MIT
