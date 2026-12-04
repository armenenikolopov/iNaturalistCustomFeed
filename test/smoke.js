// Loads the unpacked extension in Chromium against a mock dashboard + mock API and screenshots each tab.
// Usage: node test/smoke.js [outDir]
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright");
const fx = require("./fixtures");

const root = path.resolve(__dirname, "..");
const out = path.resolve(process.argv[2] || path.join(root, "test", "out"));
fs.mkdirSync(out, { recursive: true });

const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,PUT,OPTIONS" };
const json = body => ({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(body) });

(async () => {
  const ctx = await chromium.launchPersistentContext("", {
    headless: true,
    channel: "chromium", // the headless shell cannot load extensions
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
    viewport: { width: 1200, height: 1300 }
  });
  const apiCalls = [];
  await ctx.route("https://www.inaturalist.org/**", route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/home") return route.fulfill({ status: 200, contentType: "text/html", body: fs.readFileSync(path.join(__dirname, "mock-dashboard.html")) });
    if (url.pathname.startsWith("/vendor/")) {
      const file = path.join(__dirname, url.pathname);
      if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
      const type = file.endsWith(".css") ? "text/css" : file.endsWith(".woff2") ? "font/woff2" : file.endsWith(".woff") ? "font/woff" : "application/octet-stream";
      return route.fulfill({ status: 200, contentType: type, body: fs.readFileSync(file) });
    }
    if (url.pathname === "/users/new_updates.json") { apiCalls.push(url.pathname + url.search); return route.fulfill(json([])); }
    return route.fulfill({ status: 404, body: "" });
  });
  await ctx.route("https://api.inaturalist.org/**", route => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const url = new URL(req.url());
    apiCalls.push(url.pathname + url.search);
    if (process.env.DEBUG) console.log("[api]", req.method(), url.pathname + url.search);
    if (url.pathname === "/v1/observations/updates") {
      const by = url.searchParams.get("observations_by");
      let all = by === "owner" ? fx.owner : fx.following;
      if (url.searchParams.get("viewed") === "false") all = all.filter(u => !u.viewed);
      const page = +url.searchParams.get("page") || 1, per = +url.searchParams.get("per_page") || 20; // API defaults
      return route.fulfill(json({ total_results: all.length, page, per_page: per, results: all.slice((page - 1) * per, page * per) }));
    }
    if (url.pathname === "/v1/observations") {
      const ids = url.searchParams.get("id").split(",").map(Number);
      return route.fulfill(json({ results: fx.observations.filter(o => ids.includes(o.id)) }));
    }
    return route.fulfill({ status: 404, headers: cors, body: "{}" });
  });
  await ctx.route("https://example.invalid/**", route => route.fulfill({
    status: 200, contentType: "image/svg+xml",
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240"><rect width="240" height="240" fill="#9bb86a"/><circle cx="120" cy="120" r="60" fill="#5d7f2a"/></svg>`
  }));

  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (process.env.DEBUG) console.log("[console]", m.type(), m.text()); if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });

  await page.goto("https://www.inaturalist.org/home");
  await page.waitForSelector("#icf-tab-notifications", { timeout: 10000 });
  const tabs = await page.$$eval(".dashboard_tab_row a", as => as.map(a => a.textContent.trim()));
  console.log("Tabs:", tabs.join(" | "));

  // Notifications is the default tab: it opens without clicking anything.
  await page.waitForSelector("#icf-pane-notifications > ul.timeline > li.observation_multiple_added");
  const defaultOk = await page.$eval("#icf-tab-notifications", a => a.classList.contains("active"));
  console.log("Notifications opens by default:", defaultOk);

  // Unread counts on the tab buttons (fixtures: 1 unread on your obs + 1 comment that is both activity and a mention).
  const badge = id => page.$eval(`#icf-tab-${id}`, a => a.querySelector(".icf-count")?.textContent || "");
  await page.waitForSelector("#icf-tab-mine-mentions .icf-count");
  const counts = [await badge("notifications"), await badge("mine-mentions")];
  const countsOk = counts[0] === "2" && counts[1] === "2";
  console.log("Unread badges (Notifications, Mine + Mentions):", counts.join(", "), countsOk ? "ok" : "WRONG");

  // First visit ever: no "last visit" divider yet.
  const firstVisitNoDivider = !(await page.$("#icf-pane-notifications .icf-divider"));
  console.log("No divider on first visit:", firstVisitNoDivider);

  // Every card heading and every comment/ID row shows its time, on screen.
  const times = await page.$$eval("#icf-pane-notifications .timeline-title > .time", els => els.filter(e => !e.closest(".collapse:not(.in)")).map(e => {
    const r = e.getBoundingClientRect();
    return { text: e.textContent.trim(), visible: r.width > 0 && r.right <= document.documentElement.clientWidth };
  }));
  const timesOk = times.length > 0 && times.every(t => t.text && t.visible);
  console.log("Times shown:", [...new Set(times.map(t => t.text))].join(", "), "| all visible:", timesOk);
  // Today's items show a clock time (like "01:25 PM"), older ones a date.
  const todayOk = times.some(t => /\d{1,2}:\d{2}/.test(t.text));
  console.log("Today's item shows a time of day:", todayOk);

  // Avatar sits on the same line as the name in comment/ID rows.
  const inlineOk = await page.$$eval("#icf-pane-notifications ul.timeline_observation .timeline-title > span:first-child", spans => spans.every(sp => {
    const img = sp.querySelector("img"), name = sp.querySelectorAll("a")[1];
    if (!img || !name) return false;
    const a = img.getBoundingClientRect(), b = name.getBoundingClientRect();
    return b.left > a.right - 1 && Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < 12;
  }));
  console.log("Avatar inline with name:", inlineOk);
  const notif = await page.$$eval("#icf-pane-notifications > ul.timeline > li.observation_multiple_added > .timeline-panel > .timeline-heading .tagline", els => els.map(e => e.textContent.replace(/\s+/g, " ").trim()));
  console.log("\nNotifications tab:\n  " + notif.join("\n  "));
  console.log("URL:", page.url());
  const nativeHidden = await page.$eval("#updates", el => getComputedStyle(el).display === "none");
  console.log("Native pane hidden:", nativeHidden);
  await page.screenshot({ path: path.join(out, "notifications.png"), fullPage: true });

  // "Show More..." expands the full conversation and hides the one-item summary.
  const card = page.locator("#icf-pane-notifications li.observation_multiple_added").filter({ has: page.locator(".btn_expand") }).first();
  await card.locator(".btn_expand").click();
  const expandOk = await card.evaluate(li => {
    const exp = li.querySelector(".collapse.in:not(.dashboard-collapse-summary)");
    const summary = li.querySelector(".dashboard-collapse-summary");
    return !!exp && exp.querySelectorAll("li").length > 1 && getComputedStyle(summary).display === "none";
  });
  console.log("Show More expands the thread:", expandOk);
  await card.screenshot({ path: path.join(out, "expanded-card.png") });
  await card.locator(".btn_expand").click();

  await page.click("#icf-tab-mine-mentions");
  await page.waitForSelector("#icf-pane-mine-mentions > ul.timeline > li.observation_multiple_added");
  const mm = await page.$$eval("#icf-pane-mine-mentions > ul.timeline > li.observation_multiple_added > .timeline-panel > .timeline-heading .tagline", els => els.map(e => e.textContent.replace(/\s+/g, " ").trim()));
  console.log("\nMine + Mentions tab:\n  " + mm.join("\n  "));
  await page.screenshot({ path: path.join(out, "mine-mentions.png"), fullPage: true });

  // Native tab still works and hides ours.
  await page.click("a[data-tab=following]");
  const oursHidden = await page.$eval("#icf-pane-mine-mentions", el => getComputedStyle(el).display === "none");
  const followingShown = await page.$eval("#following", el => getComputedStyle(el).display !== "none");
  console.log("\nAfter clicking native Following -> ours hidden:", oursHidden, "following shown:", followingShown);

  // Back button returns to our tab.
  await page.goBack();
  await page.waitForTimeout(300);
  const backOk = await page.$eval("#icf-pane-mine-mentions", el => getComputedStyle(el).display !== "none");
  console.log("Back button restores Mine + Mentions:", backOk);

  // Unread-only toggle and mark-as-read.
  await page.click("#icf-tab-notifications");
  await page.check("#icf-unread-notifications");
  await page.waitForFunction(() => document.querySelectorAll("#icf-pane-notifications > ul.timeline > li.observation_multiple_added").length === 2);
  console.log("Unread-only shows", await page.$$eval("#icf-pane-notifications > ul.timeline > li.observation_multiple_added", e => e.length), "items");
  await page.click("#icf-pane-notifications .icf-actions button:nth-of-type(1)");
  await page.waitForFunction(() => !document.querySelector(".icf-new"));
  console.log("Mark all as read cleared unread styling: true");
  const badgesCleared = !(await page.$(".icf-count"));
  console.log("Mark all as read cleared the badges:", badgesCleared);

  const moreVisible = await page.$eval("#icf-pane-notifications .dashboard-pagination button", b => getComputedStyle(b).display !== "none");
  console.log("Load more hidden when everything is loaded:", !moreVisible);
  // Second visit, nothing new: divider at the top says so.
  await page.goto("https://www.inaturalist.org/home");
  await page.waitForSelector("#icf-pane-notifications .icf-divider");
  const d1 = await page.$eval("#icf-pane-notifications .icf-divider", el => ({ text: el.textContent, index: [...el.parentElement.children].indexOf(el) }));
  console.log("Visit 2 divider:", JSON.stringify(d1));
  const divider1Ok = d1.index === 0 && /Nothing new since your last visit \(today at/.test(d1.text);

  // Third visit, one new comment on your observation: it sits above the divider.
  fx.owner.unshift({ id: 99, resource_type: "Observation", resource_id: 502, notifier_type: "Comment", notifier_id: 31, notification: "activity",
    created_at: new Date().toISOString(), resource_owner_id: 1001, viewed: false,
    comment: { id: 31, uuid: "c-31", body: "One more thing: check the gill spacing.", user: { id: 6, login: "mycofan", icon_url: "https://example.invalid/avatars/mycofan.svg" }, created_at: new Date().toISOString() } });
  await page.goto("https://www.inaturalist.org/home");
  await page.waitForSelector("#icf-pane-notifications .icf-divider");
  const d2 = await page.$eval("#icf-pane-notifications .icf-divider", el => ({ text: el.textContent, index: [...el.parentElement.children].indexOf(el) }));
  console.log("Visit 3 divider:", JSON.stringify(d2));
  const divider2Ok = d2.index === 1 && /^Earlier · before your last visit/.test(d2.text);
  await page.waitForFunction(() => document.querySelector("#icf-tab-notifications .icf-count")?.textContent === "3");
  console.log("Badge counts the new notification: 3");
  await page.screenshot({ path: path.join(out, "divider.png"), fullPage: false });

  console.log("\nAPI calls:\n  " + apiCalls.join("\n  "));
  console.log("\nPage errors:", errors.length ? errors : "none");
  await ctx.close();
  const ok = countsOk && firstVisitNoDivider && badgesCleared && divider1Ok && divider2Ok && defaultOk && timesOk && todayOk && inlineOk && !moreVisible && nativeHidden && oursHidden && followingShown && backOk && !errors.length && notif.length === 6 && mm.length === 4 && expandOk;
  console.log(ok ? "\nPASS" : "\nFAIL");
  process.exit(ok ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
