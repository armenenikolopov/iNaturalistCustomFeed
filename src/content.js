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
    if (d.toDateString() === now.toDateString()) {
      return d.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" });
    }
    const opts = { month: "short", day: "numeric" };
    if (d.getFullYear() !== now.getFullYear()) opts.year = "numeric";
    return d.toLocaleDateString(LOCALE, opts);
  }

  // The signed-in user's id, read from the JWT payload ({ user_id }).
  let myIdPromise = null;
  const getMyId = () => (myIdPromise ||= getToken().then(t => {
    try {
      const b64 = t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      return JSON.parse(atob(b64)).user_id || null;
    } catch (e) {
      return null;
    }
  }));

  /* ------------------------------------------------------------------ */
  /* Rendering — mirrors iNaturalist's own dashboard markup so the       */
  /* site's stylesheets (dashboard.css, Bootstrap) style it:             */
  /*   app/views/users/_dashboard_updates.html.haml                      */
  /*   app/views/observations/_observations_component_for_dashboard      */
  /*   app/views/shared/_activity_item_for_dashboard                     */
  /*   app/views/identifications/_identification_for_dashboard           */
  /*   app/views/shared/_taxon                                           */
  /* ------------------------------------------------------------------ */

  const ICONIC = name => (name || "unknown").toLowerCase();
  const personUrl = login => `${SITE}/people/${encodeURIComponent(login)}`;
  const obsUrl = id => `${SITE}/observations/${id}`;
  let expandSeq = 0;

  function userImage(user, extraClass = "") {
    return h("img", {
      class: `user_image ${extraClass} usericon user_image--thumb`.replace(/\s+/g, " ").trim(),
      src: user?.icon_url || user?.icon || "",
      alt: "",
      title: user?.login || "",
      loading: "lazy"
    });
  }

  // shared/_taxon: common name (linked) + (Rank sciname), or just Rank sciname.
  function taxonSpan(taxon, linkUrl) {
    if (!taxon) return h("span", { class: "taxon" }, linkUrl ? h("a", { href: linkUrl }, "Unknown") : "Unknown");
    const speciesOrLower = taxon.rank_level !== undefined ? taxon.rank_level <= 10 : /species|variety|form|hybrid/.test(taxon.rank || "");
    const rankLabel = taxon.rank ? taxon.rank[0].toUpperCase() + taxon.rank.slice(1) : "";
    const sciname = () => speciesOrLower || !rankLabel
      ? [h("span", { class: "sciname" }, taxon.name)]
      : [h("span", { class: "rank" }, rankLabel), " ", h("span", { class: "sciname" }, taxon.name)];
    const cls = `taxon taxon-${taxon.id} ${taxon.rank || ""} ${taxon.iconic_taxon_name || ""}`.replace(/\s+/g, " ").trim();
    const common = taxon.preferred_common_name;
    if (!common) {
      return h("span", { class: cls }, linkUrl ? h("a", { href: linkUrl }, sciname()) : sciname());
    }
    const commonCap = common.replace(/(^|[\s-])\p{L}/gu, s => s.toUpperCase());
    return h("span", { class: cls },
      h("span", { class: "comname" }, linkUrl ? h("a", { href: linkUrl }, commonCap) : commonCap),
      " ",
      h("span", { class: "othernames" }, "(", ...sciname(), ")"));
  }

  // User-written text: rendered as plain text (never as HTML), with @mentions
  // and URLs linkified, inside iNat's ".readable.body" container.
  function bodyText(raw, isIdent) {
    const text = new DOMParser().parseFromString(raw || "", "text/html").body.textContent || "";
    const div = h("div", { class: `readable body${isIdent ? " ident_comment" : ""}` });
    text.trim().split(/\n\s*\n/).forEach(para => {
      const p = h("p");
      p.append(richText(para));
      div.append(p);
    });
    return div;
  }

  // observations/_observations_component_for_dashboard (single observation)
  function observationComponent(obs) {
    const url = obsUrl(obs.id);
    const photo = obs.photos?.[0]?.url?.replace("/square.", "/small.");
    const sound = obs.sounds?.length > 0;
    const media = h("div", { class: `media for_idents${photo ? " has-photo" : ""}${sound ? " has-sound" : ""}` });

    let img;
    if (photo) {
      img = h("div", { class: `scaledimg${sound ? " icon_container" : ""}`, style: `background-image: url('${photo.replace(/'/g, "%27")}')` },
        sound ? h("i", { class: "fa fa-volume-up fa-4x" }) : null);
    } else if (sound) {
      img = h("div", { class: "scaledimg" }, h("i", { class: "fa fa-volume-up" }));
    } else {
      img = h("div", { class: "scaledimg" }, h("i", { class: `icon icon-iconic-${ICONIC(obs.taxon?.iconic_taxon_name || obs.iconic_taxon_name)}` }));
    }
    media.append(h("div", { class: "media-left" }, h("a", { href: url }, img)));

    const login = obs.user?.login || "";
    const obsBy = `${SITE}/observations?user_id=${encodeURIComponent(login)}`;
    let dateBits = ["Missing Date"];
    if (obs.observed_on) {
      const [y, m, d] = obs.observed_on.split("-").map(Number);
      const month = new Date(y, m - 1, 1).toLocaleDateString(LOCALE, { month: "long" });
      dateBits = [
        h("a", { href: `${obsBy}&on=${y}-${m}` }, month), " ",
        h("a", { href: `${obsBy}&on=${y}-${m}-${d}` }, d), ", ",
        h("a", { href: `${obsBy}&on=${y}` }, y)
      ];
    }
    const idCount = (obs.identifications || []).filter(i => i.current !== false).length;
    const qg = obs.quality_grade === "research"
      ? h("span", { class: "quality_grade research", title: "Research Grade" }, "RG")
      : obs.quality_grade === "casual" ? h("span", { class: "quality_grade casual", title: "Casual" }, "Casual") : null;

    let mapLinks = null;
    if (obs.location && !obs.obscured) {
      const [lat, lng] = obs.location.split(",").map(s => s.trim());
      mapLinks = [" (",
        h("a", { href: `https://maps.google.com/?q=${lat},${lng}`, target: "_blank", rel: "noopener noreferrer" }, "Google"), ", ",
        h("a", { href: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}`, target: "_blank", rel: "noopener noreferrer" }, "OSM"), ")"];
    }

    media.append(h("div", { class: "media-body" },
      h("h3", {}, obs.taxon
        ? taxonSpan(obs.taxon, url)
        : h("span", { class: "taxon" }, h("a", { href: url }, obs.species_guess || "Something..."))),
      h("ul", {},
        h("li", {},
          h("span", { class: "observer" }, h("i", { class: "glyphicon glyphicon-user" }), " ", h("a", { href: obsBy }, login)), " ",
          h("span", { class: "date_observed" }, h("i", { class: "glyphicon glyphicon-calendar" }), " ", ...dateBits), " ",
          idCount > 0 ? h("span", { class: "ids_by_others" }, h("i", { class: "icon-identification" }), ` ${idCount}`) : null, " ",
          qg),
        h("li", {},
          h("span", { class: "location_observed" }, h("i", { class: "glyphicon glyphicon-map-marker" }), " ",
            obs.place_guess || "Unknown", ...(mapLinks || [])))),
      h("p", {}, h("a", { class: "btn btn-sm btn-primary", href: url }, "View Observation"))));
    return media;
  }

  // identifications/_identification_for_dashboard
  function identificationBlock(ident, obs, myId) {
    const taxon = ident.taxon;
    const thumbUrl = taxon?.default_photo?.square_url || taxon?.default_photo?.url;
    const thumb = thumbUrl
      ? h("img", { class: "media-object img-thumbnail", style: "width:50px;height:50px;", src: thumbUrl, alt: "", loading: "lazy" })
      : h("span", { class: "media-object img-thumbnail", style: "width:50px;height:50px;display:inline-block;text-align:center;line-height:40px;" },
          h("i", { class: `icon icon-iconic-${ICONIC(taxon?.iconic_taxon_name)}` }));
    const body = h("div", { class: "media-body" });
    const mine = myId && ident.user?.id === myId;
    const myCurrent = myId && (obs?.identifications || []).find(i => i.user?.id === myId && i.current !== false);
    if (!mine && taxon && ident.current !== false && (!myCurrent || myCurrent.taxon?.id !== taxon.id)) {
      // Same link as iNat's: rails-ujs on the page turns data-method into a POST.
      body.append(h("span", { class: "btn btn-sm btn-default btn_agree" },
        h("a", {
          href: `${SITE}/identifications/agree?observation_id=${ident.observation_id || obs?.id}&taxon_id=${taxon.id}`,
          "data-method": "post",
          rel: "nofollow noopener noreferrer",
          target: "_blank"
        }, "Agree?")));
    }
    if (ident.current === false) body.append(h("span", { class: "label label-default label_refined" }, "ID Withdrawn"));
    body.append(h("h3", { class: "dashboard_id" }, taxonSpan(taxon, taxon ? `${SITE}/taxa/${taxon.id}` : null)));
    return h("div", { class: "media" },
      h("div", { class: "media-left" }, taxon ? h("a", { href: `${SITE}/taxa/${taxon.id}` }, thumb) : thumb),
      body);
  }

  // shared/_activity_item_for_dashboard
  function activityItem(item, kind, obs, myId) {
    const user = item.user;
    const isIdent = kind === "Identification";
    const nameLink = h("a", { href: personUrl(user?.login || "") }, user?.id && user.id === myId ? "you" : (user?.login || "someone").toLowerCase().slice(0, 20));
    const avatar = h("a", { href: personUrl(user?.login || "") }, userImage(user, "timeline-badge"));
    const body = h("div", { class: "timeline-body" });
    if (isIdent) body.append(identificationBlock(item, obs, myId));
    if (item.body) {
      body.append(item.hidden
        ? h("div", { class: "text-muted well well-sm" }, "Content hidden")
        : bodyText(item.body, isIdent));
    }
    return h("li", { class: isIdent && item.current === false ? "id_refined" : "" },
      h("div", { class: "timeline-panel" },
        h("div", { class: "timeline-heading" },
          h("h2", { class: "timeline-title" },
            h("span", { style: "font-weight:normal; color:gray" },
              avatar, " ", nameLink, isIdent ? " added an identification" : " added a comment"),
            h("span", { class: "time", title: new Date(item.created_at).toLocaleString(LOCALE) }, formatDate(item.created_at)))),
        body));
  }

  // Find the comment/identification an update action points at.
  function notifierFor(u, obs) {
    if (u.notifier_type === "Comment") {
      return u.comment || obs?.comments?.find(c => c.id === u.notifier_id) || null;
    }
    return u.identification || obs?.identifications?.find(i => i.id === u.notifier_id) || null;
  }

  // Same wording as iNat's update_tagline_for / activity_snippet.
  function tagline(group, myId) {
    const u = group.latest;
    const obs = obsCache.get(group.obsId);
    const notifier = notifierFor(u, obs);
    const actor = notifier?.user;
    const who = actor ? h("a", { href: personUrl(actor.login) }, actor.login) : "Someone";
    const noun = ["an ", h("a", { href: obsUrl(group.obsId) }, "observation")];
    const ownerIsMe = group.mine || (myId && u.resource_owner_id === myId);
    const owner = ownerIsMe
      ? " by you"
      : obs?.user?.login ? [" by ", h("a", { href: personUrl(obs.user.login) }, obs.user.login)] : "";
    if (group.mention) return h("span", { class: "tagline" }, who, " mentioned you in ", ...noun, owner);
    const what = u.notifier_type === "Identification" ? " added an identification to " : " added a comment to ";
    return h("span", { class: "tagline" }, who, what, ...noun, owner);
  }

  // users/_dashboard_updates: one card per observation.
  function renderGroup(group, myId) {
    const obs = obsCache.get(group.obsId);
    const url = obsUrl(group.obsId);
    const latestNotifier = notifierFor(group.latest, obs);
    const latestKind = group.latest.notifier_type;

    // Expanded view: the whole conversation on the observation, oldest first
    // (iNat's dashboard does the same via stub_update_actions_for_all_activity_on_resource).
    let thread = [];
    if (group.mention) {
      // Mention cards list just the comments/IDs that mentioned you.
      thread = group.updates
        .map(u => ({ item: notifierFor(u, obs), kind: u.notifier_type }))
        .filter(t => t.item)
        .sort((a, b) => Date.parse(a.item.created_at) - Date.parse(b.item.created_at));
    } else if (obs) {
      thread = [
        ...(obs.identifications || []).map(i => ({ item: i, kind: "Identification" })),
        ...(obs.comments || []).map(c => ({ item: c, kind: "Comment" }))
      ];
      thread.sort((a, b) => Date.parse(a.item.created_at) - Date.parse(b.item.created_at));
    }
    if (!thread.length && latestNotifier) thread = [{ item: latestNotifier, kind: latestKind }];

    const badgeImg = obs?.photos?.[0]?.url
      ? h("img", { src: obs.photos[0].url, alt: "", loading: "lazy" })
      : h("i", { class: `icon icon-iconic-${ICONIC(obs?.taxon?.iconic_taxon_name)}` });

    const timelineBody = h("div", { class: "timeline-body", "aria-live": "polite" });
    if (obs) timelineBody.append(observationComponent(obs));
    else timelineBody.append(h("p", { class: "text-muted" }, "This observation is no longer available."));

    const expandId = `icf-expand-${++expandSeq}`;
    const expanded = h("div", { class: "collapse out", id: expandId },
      h("ul", { class: "timeline timeline_observation" }, thread.map(t => activityItem(t.item, t.kind, obs, myId))));
    const summary = h("div", { class: "collapse in dashboard-collapse-summary" },
      h("ul", { class: "timeline timeline_observation" },
        latestNotifier ? activityItem(latestNotifier, latestKind, obs, myId) : null));
    timelineBody.append(expanded, summary);

    const footer = h("div", { class: "timeline-footer" },
      h("a", { class: "btn btn-sm btn-primary", href: url }, "View Observation"));
    if (thread.length > 1) {
      const btn = h("button", { class: "btn btn-sm btn-default btn_expand collapsed", "aria-pressed": "false", type: "button" },
        h("span", { class: "expand_inactive" },
          h("i", { class: "glyphicon glyphicon-collapse-down" }), " ",
          h("span", { class: "btn_expand_label" }, "Show More...")),
        h("span", { class: "expand_active" },
          h("i", { class: "glyphicon glyphicon-collapse-up" }), " ",
          h("span", { class: "btn_expand_label" }, "Show Less")));
      // Toggled here (not via Bootstrap's data-api) so it works regardless of the page's JS.
      btn.addEventListener("click", () => {
        const open = btn.classList.toggle("collapsed") === false;
        btn.setAttribute("aria-pressed", String(open));
        expanded.classList.toggle("in", open);
        expanded.classList.toggle("out", !open);
        summary.classList.toggle("in", !open);
      });
      footer.append(" ", btn);
    }

    return h("li", { class: "observation_multiple_added" },
      h("div", { class: "timeline-panel" },
        h("div", { class: "timeline-heading" },
          h("div", { class: "timeline-badge plain" }, h("a", { href: url }, badgeImg)),
          h("h2", { class: "timeline-title" },
            tagline(group, myId),
            " ",
            h("span", { class: "time", title: new Date(group.latest.created_at).toLocaleString(LOCALE) },
              h("i", { class: "glyphicon glyphicon-time" }), " ", formatDate(group.latest.created_at)),
            group.unread ? h("span", { class: "label label-success icf-new", title: "You haven't seen this notification yet" }, "New") : null)),
        timelineBody,
        footer));
  }

  /* ------------------------------------------------------------------ */
  /* Tab panes                                                           */
  /* ------------------------------------------------------------------ */

  const panes = new Map();

  function buildPane(tab) {
    const list = h("ul", { class: "timeline" });
    const status = h("div", { class: "loading status" });
    const moreBtn = h("button", { type: "button", class: "btn btn-sm btn-default", hidden: true }, "Load more");
    const unreadToggle = h("input", { type: "checkbox", id: `icf-unread-${tab.id}` });
    const refreshBtn = h("button", { type: "button", class: "btn btn-sm btn-default" },
      h("i", { class: "glyphicon glyphicon-refresh" }), " Refresh");
    const markBtn = h("button", {
      type: "button",
      class: "btn btn-sm btn-default",
      title: "Same as opening the speech-bubble menu: marks your unread notifications as read."
    }, "Mark all as read");

    // Not class "tab-pane": Bootstrap hides .tab-pane unless it is also .active.
    const pane = h("div", { id: `icf-pane-${tab.id}`, class: "icf-pane", style: "display:none" },
      h("div", { class: "panel panel-info icf-toolbar" },
        h("div", { class: "panel-body" },
          h("p", { class: "icf-blurb" }, tab.blurb),
          h("div", { class: "icf-actions" },
            h("label", { class: "checkbox-inline", for: unreadToggle.id }, unreadToggle, " Unread only"),
            markBtn, refreshBtn))),
      list, status,
      h("nav", { class: "dashboard-pagination", "aria-label": "Pagination" }, moreBtn));

    const state = { tab, pane, list, status, moreBtn, unreadToggle, loaded: false, loading: false, groups: new Map(), sources: [] };

    state.reset = () => {
      const extra = unreadToggle.checked ? { viewed: "false" } : {};
      state.sources = tab.sources.map(s => new Source(s, extra));
      state.groups.clear();
      list.replaceChildren();
      state.loaded = true;
      return loadMore(state);
    };

    moreBtn.addEventListener("click", () => loadMore(state));
    refreshBtn.addEventListener("click", () => { refreshCounts(); state.reset(); });
    unreadToggle.addEventListener("change", () => state.reset());
    markBtn.addEventListener("click", async () => {
      markBtn.disabled = true;
      try {
        // Exactly the request the header's speech-bubble menu makes; without
        // skip_view it marks the returned notifications as viewed.
        const r = await fetch(`${SITE}/users/new_updates.json?notification=activity,mention`, {
          credentials: "same-origin",
          headers: { Accept: "application/json" }
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        document.querySelectorAll(".icf-new").forEach(el => el.remove());
        TABS.forEach(t => setCount(t.id, 0));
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
    state.status.className = "loading status";
    state.status.textContent = "Loading...";
    try {
      const myId = await getMyId();
      const { items, more } = await take(state.sources, BATCH);
      await loadObservations(items.map(u => u.resource_id));

      // Group like the native dashboard: one card per observation for
      // activity, and a separate card for @mentions. Updates arrive
      // newest-first, so the first one seen for a card is its latest.
      // A comment that both continues a thread you follow and @mentions you
      // produces two update actions; it is shown once, on the mention card.
      const touched = new Set();
      for (const u of items) {
        const nkey = `${u.notifier_type}:${u.notifier_id}`;
        const isMention = u.notification === "mention";
        const aKey = `${u.resource_id}:activity`;
        const mKey = `${u.resource_id}:mention`;
        let group;
        if (isMention) {
          group = state.groups.get(mKey);
          const act = state.groups.get(aKey);
          if (!group && act && act.notifiers.size === 1 && act.notifiers.has(nkey)) {
            // The activity card only holds this same comment: turn it into the mention card.
            state.groups.delete(aKey);
            act.mention = true;
            act.latest = u;
            state.groups.set(mKey, act);
            group = act;
          } else if (act && act.notifiers.has(nkey)) {
            act.notifiers.delete(nkey);
            act.dupes.add(nkey);
          }
        } else {
          const men = state.groups.get(mKey);
          if (men && (men.notifiers.has(nkey) || men.dupes.has(nkey))) {
            if (u.viewed === false) men.unread = true;
            touched.add(men);
            continue;
          }
          group = state.groups.get(aKey);
        }
        if (!group) {
          group = { obsId: u.resource_id, latest: u, mention: isMention, mine: u._mine, unread: false, el: null, notifiers: new Set(), dupes: new Set(), updates: [] };
          state.groups.set(isMention ? mKey : aKey, group);
        }
        group.notifiers.add(nkey);
        group.updates.push(u);
        if (u._mine) group.mine = true;
        if (u.viewed === false) group.unread = true;
        touched.add(group);
      }
      for (const group of touched) {
        const obs = obsCache.get(group.obsId);
        if (obs === null && !group.latest.comment && !group.latest.identification) continue;
        const el = renderGroup(group, myId);
        el.icfGroup = group;
        if (group.el) group.el.replaceWith(el);
        else state.list.append(el);
        group.el = el;
      }
      placeDivider(state, await getPrevVisit());
      if (items.length) recordVisit(items[0].created_at); // items are newest-first

      if (!state.list.children.length && !more) {
        state.status.className = "noresults status";
        state.status.textContent = state.unreadToggle.checked ? "No unread notifications." : "No recent activity.";
      } else if (!touched.size && more) {
        state.status.className = "status";
        state.status.textContent = "Nothing in the most recent batch of updates. Load more to look further back.";
      } else {
        state.status.className = "status";
        state.status.textContent = "";
      }
      state.moreBtn.hidden = !more;
    } catch (e) {
      console.error("[iNat Custom Feed]", e);
      state.status.className = "status text-danger";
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
  /* Unread counts on the tab buttons                                    */
  /* ------------------------------------------------------------------ */

  // "Unread" is iNaturalist's own flag (the same one behind the header's
  // speech-bubble number): a notification is unread until you open the
  // speech-bubble menu or open that observation's page. Counted per comment/ID,
  // so a comment that is both thread activity and an @mention counts once.
  const notifierKey = u => `${u.notifier_type}:${u.notifier_id}`;

  async function fetchUnread(observationsBy) {
    const j = await api("/observations/updates", { observations_by: observationsBy, viewed: "false", per_page: 200, locale: LOCALE });
    const results = j.results || [];
    return { results, capped: (j.total_results || 0) > results.length };
  }

  let countsRun = 0;
  async function refreshCounts() {
    const run = ++countsRun;
    try {
      const [own, fol] = await Promise.all([fetchUnread("owner"), fetchUnread("following")]);
      if (run !== countsRun) return; // a newer refresh superseded this one
      const ownKeys = own.results.map(notifierKey);
      const folKeys = fol.results.map(notifierKey);
      const folMentionKeys = fol.results.filter(u => u.notification === "mention").map(notifierKey);
      const capped = own.capped || fol.capped;
      setCount("notifications", new Set([...ownKeys, ...folKeys]).size, capped);
      setCount("mine-mentions", new Set([...ownKeys, ...folMentionKeys]).size, capped);
    } catch (e) {
      console.warn("[iNat Custom Feed] couldn't count unread notifications", e);
    }
  }

  function setCount(tabId, n, capped = false) {
    const btn = buttons.get(tabId);
    const tab = TABS.find(t => t.id === tabId);
    if (!btn) return;
    let badge = btn.querySelector(".icf-count");
    if (!n) {
      badge?.remove();
      btn.title = tab.title;
      return;
    }
    if (!badge) {
      badge = h("span", { class: "badge icf-count" });
      btn.append(badge);
    }
    badge.textContent = capped ? `${n}+` : String(n);
    btn.title = `${badge.textContent} unread. ${tab.title}`;
  }

  /* ------------------------------------------------------------------ */
  /* "Since your last visit" divider                                     */
  /* ------------------------------------------------------------------ */

  // Kept in this browser only (chrome.storage.local), per iNat account.
  // Stores the newest notification you were shown and when, so it doesn't
  // depend on iNaturalist's read flags, which the speech-bubble menu resets.
  const visitKey = id => `lastVisit:${id || "unknown"}`;
  let prevVisitPromise = null;
  function getPrevVisit() {
    // Read once per page load, before this visit overwrites it.
    return (prevVisitPromise ||= getMyId().then(id => new Promise(resolve => {
      try {
        chrome.storage.local.get(visitKey(id), r => resolve(r?.[visitKey(id)] || null));
      } catch (e) {
        resolve(null);
      }
    })));
  }

  async function recordVisit(newestIso) {
    try {
      await getPrevVisit();
      const key = visitKey(await getMyId());
      chrome.storage.local.get(key, r => {
        const cur = r?.[key];
        if (cur && Date.parse(cur.newest) >= Date.parse(newestIso)) return;
        chrome.storage.local.set({ [key]: { newest: newestIso, at: new Date().toISOString() } });
      });
    } catch (e) {
      /* storage unavailable: no divider next time */
    }
  }

  function formatVisit(iso) {
    const d = new Date(iso);
    const time = d.toLocaleTimeString(LOCALE, { hour: "numeric", minute: "2-digit" });
    if (d.toDateString() === new Date().toDateString()) return `today at ${time}`;
    const opts = { month: "short", day: "numeric" };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
    return `${d.toLocaleDateString(LOCALE, opts)} at ${time}`;
  }

  function placeDivider(state, prev) {
    state.divider?.remove();
    state.divider = null;
    if (!prev?.newest) return;
    const prevMs = Date.parse(prev.newest);
    const cards = [...state.list.children].filter(el => el.icfGroup);
    const firstOld = cards.find(el => Date.parse(el.icfGroup.latest.created_at) <= prevMs);
    if (!firstOld) return; // everything loaded so far is new
    const when = formatVisit(prev.at || prev.newest);
    const label = firstOld === cards[0]
      ? `Nothing new since your last visit (${when})`
      : `Earlier · before your last visit (${when})`;
    state.divider = h("li", { class: "icf-divider", role: "separator" },
      h("span", { class: "icf-divider-line" }),
      h("span", { class: "icf-divider-label" }, label),
      h("span", { class: "icf-divider-line" }));
    state.list.insertBefore(state.divider, firstOld);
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

  refreshCounts();

  const initial = tabFromHash();
  if (initial) {
    activate(initial);
  } else if (!new URLSearchParams(location.search).has("tab")) {
    // Opens on Notifications unless the options page says otherwise
    // ("native" keeps iNaturalist's own All Updates).
    try {
      chrome.storage?.sync?.get({ defaultTab: "notifications" }, prefs => {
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
