/*
 * iNaturalist Custom Feed
 *
 * Adds two tabs to the iNaturalist dashboard (/home), next to
 * "All Updates | Your Content | Following | Real Time Discussions":
 *
 *   Notifications     – the same items as the speech-bubble popup in the header:
 *                       comments & IDs on your observations, comments & IDs on
 *                       observations you have commented on / identified
 *                       (i.e. are subscribed to), and @mentions of you.
 *   Mine + Mentions   – only comments & IDs on your own observations, plus
 *                       @mentions of you anywhere.
 *
 * Data comes from the iNaturalist API endpoint GET /v1/observations/updates,
 * which is what powers notifications:
 *   observations_by=owner      -> activity on your observations
 *   observations_by=following  -> activity + mentions on other people's
 *                                 observations you're subscribed to
 * The two streams are merged newest-first.
 */
(() => {
  "use strict";

  const tabRow = document.querySelector(".dashboard_tab_row .btn-group");
  const tabContent = document.querySelector(".dashboard-main .tab-content");
  if (!tabRow || !tabContent || document.getElementById("icf-tab-notifications")) return;

  const SITE = location.origin;
  const API_BASE = (
    document.querySelector('meta[name="config:inaturalist_api_url"]')?.content ||
    "https://api.inaturalist.org/v1"
  ).replace(/\/$/, "");
  const PER_PAGE = 50;          // update actions requested per API call
  const BATCH = 30;             // items rendered per "load more"
  const MAX_FETCHES_PER_LOAD = 8;
  const MIN_REQUEST_GAP_MS = 400; // be polite to the iNat API (~1 req/sec guideline)
  const LOCALE = document.documentElement.lang || navigator.language || "en";

  const TABS = [
    {
      id: "notifications",
      label: "Notifications",
      title: "Comments & IDs on your observations, on observations you've commented on or identified, and @mentions of you — the same things as the speech-bubble menu.",
      blurb: "Comments and identifications on your observations and on observations you've commented on or identified, plus places you were @mentioned.",
      sources: [
        { params: { observations_by: "owner" } },
        { params: { observations_by: "following" } }
      ]
    },
    {
      id: "mine-mentions",
      label: "Mine + Mentions",
      title: "Only comments & IDs on your own observations, plus @mentions of you.",
      blurb: "Comments and identifications on your own observations, plus places you were @mentioned.",
      sources: [
        { params: { observations_by: "owner" } },
        { params: { observations_by: "following" }, filter: u => u.notification === "mention" }
      ]
    }
  ];

  /* ------------------------------------------------------------------ */
  /* API helpers                                                         */
  /* ------------------------------------------------------------------ */

  let tokenPromise = null;
  function getToken(forceRefresh) {
    if (!forceRefresh) {
      const meta = document.querySelector('meta[name="inaturalist-api-token"]')?.content;
      if (meta && !tokenPromise) tokenPromise = Promise.resolve(meta);
    }
    if (!tokenPromise || forceRefresh) {
      tokenPromise = fetch(`${SITE}/users/api_token`, {
        credentials: "same-origin",
        headers: { Accept: "application/json" }
      })
        .then(r => {
          if (!r.ok) throw new Error(`Couldn't get an API token (HTTP ${r.status}). Are you signed in?`);
          return r.json();
        })
        .then(j => j.api_token);
    }
    return tokenPromise;
  }

  let lastRequestAt = 0;
  let requestChain = Promise.resolve();
  function throttled(fn) {
    const run = requestChain.then(async () => {
      const wait = lastRequestAt + MIN_REQUEST_GAP_MS - Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      lastRequestAt = Date.now();
      return fn();
    });
    requestChain = run.catch(() => {});
    return run;
  }

  async function api(path, params = {}) {
    const url = new URL(API_BASE + path);
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, v);
    });
    const doFetch = async token => throttled(() => fetch(url, {
      headers: { Authorization: token, Accept: "application/json" }
    }));
    let res = await doFetch(await getToken());
    if (res.status === 401) res = await doFetch(await getToken(true));
    if (!res.ok) throw new Error(`iNaturalist API error (HTTP ${res.status}) for ${path}`);
    return res.json();
  }

  const obsCache = new Map();
  async function loadObservations(ids) {
    const missing = [...new Set(ids)].filter(id => !obsCache.has(id));
    for (let i = 0; i < missing.length; i += 100) {
      const chunk = missing.slice(i, i + 100);
      const j = await api("/observations", { id: chunk.join(","), per_page: chunk.length, locale: LOCALE });
      (j.results || []).forEach(o => obsCache.set(o.id, o));
      chunk.forEach(id => { if (!obsCache.has(id)) obsCache.set(id, null); }); // deleted / private
    }
  }

  /* ------------------------------------------------------------------ */
  /* Merged, paginated stream of update actions                          */
  /* ------------------------------------------------------------------ */

  class Source {
    constructor({ params, filter }, extraParams) {
      this.params = { ...params, ...extraParams };
      this.filter = filter || (() => true);
      this.page = 0;
      this.buf = [];
      this.done = false;
    }
    async fill() {
      const page = this.page + 1;
      const j = await api("/observations/updates", { ...this.params, per_page: PER_PAGE, page, locale: LOCALE });
      this.page = page; // only advance once the request succeeded
      const results = j.results || [];
      if (results.length < PER_PAGE || page * PER_PAGE >= (j.total_results || 0) || page * PER_PAGE >= 10000) {
        this.done = true;
      }
      const mine = this.params.observations_by === "owner";
      results.forEach(u => { u._mine = mine; });
      this.buf.push(...results.filter(this.filter));
    }
  }

  async function take(sources, n) {
    const out = [];
    let fetches = 0;
    while (out.length < n) {
      let needed = false;
      for (const s of sources) {
        if (!s.buf.length && !s.done) {
          if (fetches >= MAX_FETCHES_PER_LOAD) return { items: out, more: true };
          await s.fill();
          fetches += 1;
          needed = true;
        }
      }
      // A filtered page can come back empty while the source still has more
      // pages; loop again so every live source has a head item before merging.
      if (needed && sources.some(s => !s.buf.length && !s.done)) continue;
      const live = sources.filter(s => s.buf.length);
      if (!live.length) break;
      live.sort((a, b) => Date.parse(b.buf[0].created_at) - Date.parse(a.buf[0].created_at));
      out.push(live[0].buf.shift());
    }
    return { items: out, more: sources.some(s => s.buf.length || !s.done) };
  }

  /* ------------------------------------------------------------------ */
  /* DOM helpers                                                         */
  /* ------------------------------------------------------------------ */

  function h(tag, attrs = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  // Comment / ID bodies are user-written markdown/HTML. Render them as plain
  // text (never as HTML) and linkify @mentions and bare URLs.
  function richText(raw) {
    const text = new DOMParser().parseFromString(raw || "", "text/html").body.textContent || "";
    const frag = document.createDocumentFragment();
    const re = /(https?:\/\/[^\s<>"')\]]+)|(^|[^\w@])@([A-Za-z0-9_-]{2,40})/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m[1]) {
        frag.append(text.slice(last, m.index));
        frag.append(h("a", { href: m[1], target: "_blank", rel: "noopener noreferrer" }, m[1]));
      } else {
        const start = m.index + m[2].length;
        frag.append(text.slice(last, start));
        frag.append(h("a", { href: `${SITE}/people/${encodeURIComponent(m[3])}` }, `@${m[3]}`));
      }
      last = re.lastIndex;
    }
    frag.append(text.slice(last));
    return frag;
  }

  function formatDate(iso) {
    const d = new Date(iso);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) return d.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" });
    const opts = { month: "short", day: "numeric" };
    if (d.getFullYear() !== now.getFullYear()) opts.year = "numeric";
    return d.toLocaleDateString(LOCALE, opts);
  }

  function taxonLabel(taxon, { link = true } = {}) {
    if (!taxon) return h("span", { class: "icf-taxon icf-taxon-unknown" }, "Unknown");
    const italic = taxon.rank_level !== undefined ? taxon.rank_level <= 20 : ["genus", "species", "subspecies", "variety", "form", "hybrid", "subgenus", "section", "complex"].includes(taxon.rank);
    const sci = h("span", { class: "icf-sci" },
      !italic && taxon.rank ? `${taxon.rank[0].toUpperCase()}${taxon.rank.slice(1)} ` : "",
      italic ? h("i", {}, taxon.name) : taxon.name);
    const inner = taxon.preferred_common_name
      ? [h("span", { class: "icf-common" }, taxon.preferred_common_name), " ", h("span", { class: "icf-paren" }, "(", sci, ")")]
      : [sci];
    return link
      ? h("a", { class: "icf-taxon", href: `${SITE}/taxa/${taxon.id}` }, inner)
      : h("span", { class: "icf-taxon" }, inner);
  }

  function obsPhotoUrl(obs) {
    const url = obs?.photos?.[0]?.url;
    return url ? url.replace("/square.", "/small.") : null;
  }

  /* ------------------------------------------------------------------ */
  /* Rendering one item                                                  */
  /* ------------------------------------------------------------------ */

  function notifierFor(u, obs) {
    if (u.notifier_type === "Comment") {
      return u.comment || obs?.comments?.find(c => c.id === u.notifier_id) || null;
    }
    return u.identification || obs?.identifications?.find(i => i.id === u.notifier_id) || null;
  }

  function renderItem(entry) {
    const u = entry.update;
    const obs = obsCache.get(u.resource_id);
    const notifier = notifierFor(u, obs);
    const isComment = u.notifier_type === "Comment";
    const actor = notifier?.user;
    const anchor = notifier
      ? `#activity_${isComment ? "comment" : "identification"}_${notifier.uuid || notifier.id}`
      : "#activity";
    const obsUrl = `${SITE}/observations/${u.resource_id}`;
    const itemUrl = obsUrl + anchor;

    const isMine = u._mine;
    const ownerLogin = obs?.user?.login;
    const whose = isMine
      ? ["your observation"]
      : ["an observation by ", ownerLogin ? h("a", { href: `${SITE}/people/${encodeURIComponent(ownerLogin)}` }, ownerLogin) : "someone"];

    const actorLink = actor
      ? h("a", { class: "icf-actor", href: `${SITE}/people/${encodeURIComponent(actor.login)}` }, actor.login)
      : h("span", { class: "icf-actor" }, "Someone");

    const verb = entry.mention
      ? [" mentioned you in ", isComment ? "a comment" : "an identification", " on "]
      : [isComment ? " added a comment to " : " added an identification to "];

    const avatar = actor?.icon_url
      ? h("img", { class: "icf-avatar", src: actor.icon_url, alt: "", loading: "lazy" })
      : h("span", { class: "icf-avatar icf-avatar-blank", "aria-hidden": "true" }, (actor?.login || "?")[0].toUpperCase());

    const photo = obsPhotoUrl(obs);
    const thumb = h("a", { class: "icf-thumb", href: itemUrl, title: "Open observation" },
      photo
        ? h("img", { src: photo, alt: "", loading: "lazy" })
        : h("span", { class: "icf-thumb-blank" }, obs?.iconic_taxon_name || "No photo"));

    let detail = null;
    if (!isComment && notifier) {
      const withdrawn = notifier.current === false;
      detail = h("div", { class: `icf-ident${withdrawn ? " icf-withdrawn" : ""}` },
        h("span", { class: "icf-ident-icon", "aria-hidden": "true" }, "ID"),
        taxonLabel(notifier.taxon),
        notifier.category && notifier.category !== "leading" && notifier.category !== "supporting"
          ? h("span", { class: `icf-cat icf-cat-${notifier.category}` }, notifier.category)
          : null,
        withdrawn ? h("span", { class: "icf-cat" }, "withdrawn") : null);
    }
    const body = notifier?.body ? h("div", { class: "icf-body" }, richText(notifier.body)) : null;

    const obsLine = obs
      ? h("div", { class: "icf-obsline" },
          h("a", { href: obsUrl }, obs.taxon ? taxonLabel(obs.taxon, { link: false }) : (obs.species_guess || "Unknown")),
          obs.place_guess ? h("span", { class: "icf-place" }, ` · ${obs.place_guess}`) : null,
          obs.observed_on ? h("span", { class: "icf-place" }, ` · observed ${obs.observed_on}`) : null)
      : h("div", { class: "icf-obsline icf-muted" }, "Observation unavailable (deleted or private)");

    const unread = u.viewed === false;
    const el = h("li", { class: `icf-item${unread ? " icf-unread" : ""}${entry.mention ? " icf-is-mention" : ""}` },
      thumb,
      h("div", { class: "icf-main" },
        h("div", { class: "icf-head" },
          avatar,
          h("div", { class: "icf-headline" },
            actorLink, ...verb, ...whose,
            entry.mention ? h("span", { class: "icf-badge icf-badge-mention" }, "@ mention") : null,
            isMine ? h("span", { class: "icf-badge icf-badge-mine" }, "yours") : null),
          h("a", { class: "icf-date", href: itemUrl, title: new Date(u.created_at).toLocaleString(LOCALE) },
            unread ? h("span", { class: "icf-dot", title: "Unread" }) : null,
            formatDate(u.created_at))),
        detail,
        body,
        obsLine));
    return el;
  }

  /* ------------------------------------------------------------------ */
  /* Tab panes                                                           */
  /* ------------------------------------------------------------------ */

  const panes = new Map();

  function buildPane(tab) {
    const list = h("ul", { class: "icf-list" });
    const status = h("div", { class: "icf-status" });
    const moreBtn = h("button", { type: "button", class: "btn btn-default icf-more", hidden: true }, "Load more");
    const unreadToggle = h("input", { type: "checkbox", id: `icf-unread-${tab.id}` });
    const refreshBtn = h("button", { type: "button", class: "btn btn-default btn-sm" }, "↻ Refresh");
    const markBtn = h("button", {
      type: "button",
      class: "btn btn-default btn-sm",
      title: "Same as opening the speech-bubble menu: marks your unread notifications as read."
    }, "Mark all as read");

    // Not class "tab-pane": Bootstrap hides .tab-pane unless it is also .active.
    const pane = h("div", { id: `icf-pane-${tab.id}`, class: "icf-pane", style: "display:none" },
      h("div", { class: "icf-toolbar" },
        h("p", { class: "icf-blurb" }, tab.blurb),
        h("div", { class: "icf-actions" },
          h("label", { class: "icf-toggle", for: unreadToggle.id }, unreadToggle, " Unread only"),
          markBtn,
          refreshBtn)),
      list, status, moreBtn);

    const state = { tab, pane, list, status, moreBtn, unreadToggle, loaded: false, loading: false, seen: new Map(), sources: [] };

    state.reset = () => {
      const extra = unreadToggle.checked ? { viewed: "false" } : {};
      state.sources = tab.sources.map(s => new Source(s, extra));
      state.seen.clear();
      list.replaceChildren();
      state.loaded = true;
      return loadMore(state);
    };

    moreBtn.addEventListener("click", () => loadMore(state));
    refreshBtn.addEventListener("click", () => state.reset());
    unreadToggle.addEventListener("change", () => state.reset());
    markBtn.addEventListener("click", async () => {
      markBtn.disabled = true;
      try {
        // This is exactly the request the header's speech-bubble menu makes;
        // without skip_view it marks the returned notifications as viewed.
        const r = await fetch(`${SITE}/users/new_updates.json?notification=activity,mention`, {
          credentials: "same-origin",
          headers: { Accept: "application/json" }
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        document.querySelectorAll(".icf-item.icf-unread").forEach(li => {
          li.classList.remove("icf-unread");
          li.querySelector(".icf-dot")?.remove();
        });
        markBtn.textContent = "Marked as read ✓";
      } catch (e) {
        markBtn.textContent = "Couldn't mark as read";
        console.warn("[iNat Custom Feed]", e);
      } finally {
        setTimeout(() => { markBtn.disabled = false; markBtn.textContent = "Mark all as read"; }, 2500);
      }
    });

    tabContent.append(pane);
    panes.set(tab.id, state);
    return state;
  }

  async function loadMore(state) {
    if (state.loading) return;
    state.loading = true;
    state.moreBtn.hidden = true;
    state.status.className = "icf-status";
    state.status.textContent = "Loading…";
    try {
      const { items, more } = await take(state.sources, BATCH);
      await loadObservations(items.map(u => u.resource_id));

      const fresh = [];
      for (const u of items) {
        // An @mention inside a comment produces two update actions (activity +
        // mention). Show one row and badge it as a mention.
        const key = `${u.notifier_type}:${u.notifier_id}`;
        const existing = state.seen.get(key);
        if (existing) {
          if (u.notification === "mention" && !existing.mention) {
            existing.mention = true;
            if (existing.el) {
              const replacement = renderItem(existing);
              existing.el.replaceWith(replacement);
              existing.el = replacement;
            }
          }
          if (u.viewed === false) existing.update.viewed = false;
          continue;
        }
        const entry = { update: u, mention: u.notification === "mention" };
        state.seen.set(key, entry);
        fresh.push(entry);
      }
      for (const entry of fresh) {
        const obs = obsCache.get(entry.update.resource_id);
        if (obs === null && !entry.update.comment && !entry.update.identification) continue;
        entry.el = renderItem(entry);
        state.list.append(entry.el);
      }

      if (!state.list.children.length && !more) {
        state.status.textContent = state.unreadToggle.checked ? "No unread notifications." : "Nothing here yet.";
      } else if (!fresh.length && more) {
        state.status.textContent = "Nothing new in the most recent batch of updates. Load more to keep looking further back.";
      } else {
        state.status.textContent = "";
      }
      state.moreBtn.hidden = !more;
    } catch (e) {
      console.error("[iNat Custom Feed]", e);
      state.status.className = "icf-status icf-error";
      state.status.textContent = `Couldn't load notifications: ${e.message}`;
      state.moreBtn.hidden = false;
      state.moreBtn.textContent = "Try again";
      state.loading = false;
      return;
    }
    state.moreBtn.textContent = "Load more";
    state.loading = false;
  }

  /* ------------------------------------------------------------------ */
  /* Tab buttons & navigation                                            */
  /* ------------------------------------------------------------------ */

  const buttons = new Map();
  for (const tab of TABS) {
    const btn = h("a", {
      id: `icf-tab-${tab.id}`,
      class: "btn btn-default dashboard_tab icf-tab",
      href: `#icf-${tab.id}`,
      title: tab.title
    }, tab.label);
    btn.addEventListener("click", e => {
      e.preventDefault();
      e.stopImmediatePropagation();
      activate(tab.id, { push: true });
    });
    tabRow.append(btn);
    buttons.set(tab.id, btn);
  }

  function activate(tabId, { push = false } = {}) {
    const tab = TABS.find(t => t.id === tabId);
    if (!tab) return;
    const state = panes.get(tabId) || buildPane(tab);
    for (const child of tabContent.children) child.style.display = "none";
    tabRow.querySelectorAll("a").forEach(a => a.classList.remove("active"));
    buttons.get(tabId).classList.add("active");
    state.pane.style.display = "block";
    if (push && location.hash !== `#icf-${tabId}`) {
      // null state => iNat's own popstate handler ignores this entry.
      history.pushState(null, "", `${location.pathname}#icf-${tabId}`);
    }
    if (!state.loaded) state.reset();
  }

  function tabFromHash() {
    const m = location.hash.match(/^#icf-(.+)$/);
    return m && TABS.some(t => t.id === m[1]) ? m[1] : null;
  }

  window.addEventListener("popstate", () => {
    const id = tabFromHash();
    if (id) activate(id);
  });

  const initial = tabFromHash();
  if (initial) {
    activate(initial);
  } else if (!new URLSearchParams(location.search).has("tab")) {
    try {
      chrome.storage?.sync?.get({ defaultTab: "" }, prefs => {
        if (prefs?.defaultTab && TABS.some(t => t.id === prefs.defaultTab)) {
          activate(prefs.defaultTab);
          history.replaceState(null, "", `${location.pathname}${location.search}#icf-${prefs.defaultTab}`);
        }
      });
    } catch (e) {
      /* storage unavailable – just leave iNat's default tab */
    }
  }
})();
