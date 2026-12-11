#!/usr/bin/env node
// Builds blueprints/index.html from blueprints/catalogue.json.
//
// Usage: node blueprints/build-index.mjs [--add-missing] [--check]
//   --add-missing  adds every blueprint folder that catalogue.json neither lists
//                  nor excludes, under "uncategorized", and saves the catalogue.
//   --check        writes nothing; exits 1 when index.html is missing or out of date.
//
// catalogue.json lists the categories and, for each blueprint folder, its
// category, tags and one-line summary. The title, date and kind come from the
// folder itself (blueprint.json, the preview's after.json, or the reconstruct
// design.md); "title", "oneliner", "date" and "kind" in an entry override them.
// "exclude" lists folders to leave off the index; a trailing * matches a prefix.
// No dependencies beyond Node 18.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const catalogueFile = join(here, "catalogue.json");
const outFile = join(here, "index.html");

const fail = (msg) => { console.error(`error: ${msg}`); process.exit(1); };
const readJson = (f) => JSON.parse(readFileSync(f, "utf8"));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const hasPage = (d) => existsSync(join(here, d, "index.html"));

const catalogue = readJson(catalogueFile);
const categories = Array.isArray(catalogue.categories) ? catalogue.categories : [];
const entries = Array.isArray(catalogue.blueprints) ? catalogue.blueprints : fail('catalogue.json needs a "blueprints" list');

// Folders with a page that the catalogue neither lists nor excludes.
const listed = new Set(entries.map((e) => e && e.slug));
const excluded = (slug) => (catalogue.exclude || []).some((p) => (p.endsWith("*") ? slug.startsWith(p.slice(0, -1)) : slug === p));
const unlisted = readdirSync(here, { withFileTypes: true })
  .filter((e) => e.isDirectory() && !e.name.startsWith(".") && hasPage(e.name) && !listed.has(e.name) && !excluded(e.name))
  .map((e) => e.name).sort();
if (unlisted.length && args.includes("--add-missing")) {
  if (!categories.some((c) => c.id === "uncategorized")) categories.push({ id: "uncategorized", title: "Uncategorized" });
  for (const slug of unlisted) entries.push({ slug, category: "uncategorized", oneliner: "", tags: [] });
  catalogue.categories = categories;
  writeFileSync(catalogueFile, JSON.stringify(catalogue, null, 2) + "\n");
  console.error(`added under "uncategorized": ${unlisted.join(", ")}. Give each a category, tags and a one-liner.`);
} else if (unlisted.length) {
  console.error(`warning: not in catalogue.json, so not on the index: ${unlisted.join(", ")} (--add-missing adds them)`);
}

// The title, date and kind a folder states about itself.
function describe(slug) {
  const dir = join(here, slug);
  const has = (f) => existsSync(join(dir, f));
  const firstSentence = (s) => (s ? String(s).replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s/)[0] : "");
  if (has("blueprint.json")) {
    const b = readJson(join(dir, "blueprint.json"));
    const g = b.generated || {};
    const kind = g.evidence === "public-sources" ? "research" : Array.isArray(b.modules) && b.modules.length ? "modules" : "unfold";
    return { title: b.title, oneliner: firstSentence(b.subtitle), date: g.date, kind };
  }
  if (has("after.json")) {
    const a = readJson(join(dir, "after.json"));
    const c = has("change.json") ? readJson(join(dir, "change.json")) : {};
    return { title: a.title, oneliner: firstSentence(c.summary || c.title), date: (a.generated || {}).date, kind: "preview" };
  }
  if (has("design.md")) {
    const md = readFileSync(join(dir, "design.md"), "utf8");
    const front = (/^---\n([\s\S]*?)\n---/.exec(md) || [])[1] || "";
    const field = (k) => (new RegExp(`^${k}:\\s*(.+)$`, "m").exec(front) || [])[1];
    return { title: field("title") || (/^# (.+)$/m.exec(md) || [])[1], date: field("date"), kind: "reconstruct" };
  }
  const html = readFileSync(join(dir, "index.html"), "utf8");
  return { title: (/<title>([^<]*)<\/title>/.exec(html) || [])[1], kind: "page" };
}

const KINDS = {
  unfold: "How it works",
  modules: "How it works, by module",
  research: "From published sources",
  preview: "What a change does",
  reconstruct: "Rebuild design",
  page: "Page",
};

const catIds = new Set(categories.map((c) => c.id));
const items = entries.map((e) => {
  if (!e || !e.slug) fail("an entry in catalogue.json has no slug");
  if (!hasPage(e.slug)) fail(`"${e.slug}" has no index.html: build its page, or remove it from catalogue.json`);
  if (!catIds.has(e.category)) fail(`"${e.slug}" has category "${e.category}", which is not in "categories"`);
  const d = describe(e.slug);
  const tags = [...new Set((e.tags || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean))];
  return {
    slug: e.slug,
    category: e.category,
    title: e.title || d.title || e.slug,
    oneliner: e.oneliner || d.oneliner || "",
    date: e.date || d.date || "",
    kind: e.kind || d.kind,
    tags,
  };
});
const count = (pred) => items.filter(pred).length;
const kindsUsed = Object.keys(KINDS).filter((k) => items.some((i) => i.kind === k));
const catsUsed = categories.filter((c) => items.some((i) => i.category === c.id));
// Tags by how many guides use them; the most used show first, the rest fold away.
const tagCount = new Map();
for (const t of items.flatMap((i) => i.tags)) tagCount.set(t, (tagCount.get(t) || 0) + 1);
const allTags = [...tagCount.keys()].sort((a, b) => tagCount.get(b) - tagCount.get(a) || a.localeCompare(b));
const TOP_TAGS = 16;

const card = (i) => `
        <article class="card" data-cat="${esc(i.category)}" data-kind="${esc(i.kind)}" data-tags="${esc(i.tags.join(" "))}" data-text="${esc([i.title, i.oneliner, i.slug, i.tags.join(" "), KINDS[i.kind]].join(" ").toLowerCase())}">
          <div class="top"><span class="kind k-${esc(i.kind)}">${esc(KINDS[i.kind] || i.kind)}</span>${i.date ? `<span class="date">${esc(i.date)}</span>` : ""}</div>
          <h3><a href="${esc(i.slug)}/">${esc(i.title)}</a></h3>
          ${i.oneliner ? `<p>${esc(i.oneliner)}</p>` : ""}
          ${i.tags.length ? `<div class="tags">${i.tags.map((t) => `<button type="button" class="tag" data-tag="${esc(t)}">#${esc(t)}</button>`).join("")}</div>` : ""}
        </article>`;

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(catalogue.title || "Blueprints")}</title>
<meta name="description" content="${esc(catalogue.intro || "")}">
<!-- Generated by build-index.mjs from catalogue.json. Edit those, not this file. -->
<style>
:root{--bg:#f6f7f9;--panel:#fff;--ink:#1b2129;--muted:#5d6876;--line:#e2e6eb;--accent:#0f766e;--soft:#e3f3f1;--hover:#f0f2f5;
--research:#b45309;--preview:#7c3aed;--reconstruct:#2563eb;--modules:#0e7490;
--font:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,"Helvetica Neue",Arial,sans-serif;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color-scheme:light}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#0f1318;--panel:#161b22;--ink:#e4e8ee;--muted:#9aa4b2;--line:#273039;--accent:#2dd4bf;--soft:#12302d;--hover:#1c232c;--research:#f6b35b;--preview:#b69cff;--reconstruct:#7fb0ff;--modules:#5ad1e6;color-scheme:dark}}
:root[data-theme="dark"]{--bg:#0f1318;--panel:#161b22;--ink:#e4e8ee;--muted:#9aa4b2;--line:#273039;--accent:#2dd4bf;--soft:#12302d;--hover:#1c232c;--research:#f6b35b;--preview:#b69cff;--reconstruct:#7fb0ff;--modules:#5ad1e6;color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 var(--font)}
a{color:inherit}
.wrap{max-width:1240px;margin:0 auto;padding:40px 24px 56px}
header{display:flex;gap:24px;align-items:flex-start;justify-content:space-between;margin-bottom:28px}
.eyebrow{font:600 12px var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--accent)}
h1{font-size:clamp(28px,4vw,38px);line-height:1.15;margin:6px 0 8px;letter-spacing:-.02em}
.intro{max-width:700px;color:var(--muted);margin:0}
.theme{flex:none;border:1px solid var(--line);background:var(--panel);color:var(--muted);border-radius:8px;padding:7px 9px;cursor:pointer;line-height:0}
.actions{flex:none;display:flex;gap:8px}
.theme .gh{fill:currentColor;stroke:none}
.theme:hover{color:var(--accent);border-color:var(--accent)}
.theme svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.theme .sun{display:none}:root[data-theme="dark"] .theme .sun{display:block}:root[data-theme="dark"] .theme .moon{display:none}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .theme .sun{display:block}:root:not([data-theme="light"]) .theme .moon{display:none}}
.layout{display:grid;grid-template-columns:220px minmax(0,1fr);gap:32px;align-items:start}
aside{position:sticky;top:20px}
aside h4{font:600 11px var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--muted);margin:0 0 8px}
.cats{list-style:none;margin:0 0 24px;padding:0}
.cats button{width:100%;display:flex;justify-content:space-between;gap:8px;text-align:left;font:14px var(--font);color:var(--ink);background:none;border:0;border-radius:8px;padding:7px 10px;cursor:pointer}
.cats button:hover{background:var(--hover)}
.cats button[aria-pressed="true"]{background:var(--soft);color:var(--accent);font-weight:600}
.cats .n{font:12px var(--mono);color:var(--muted)}
.kinds{display:flex;flex-direction:column;gap:2px}
.kinds label{display:flex;align-items:center;gap:8px;font-size:13.5px;color:var(--ink);padding:5px 10px;border-radius:8px;cursor:pointer}
.kinds label:hover{background:var(--hover)}
.kinds input{accent-color:var(--accent);margin:0}
.kinds .n{margin-left:auto;font:12px var(--mono);color:var(--muted)}
.bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:18px}
.search{flex:1 1 260px;font:14.5px var(--font);color:var(--ink);background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:9px 14px;outline:none}
.search:focus{border-color:var(--accent)}
.shown{font:12.5px var(--mono);color:var(--muted)}
.active{display:flex;gap:8px;flex-wrap:wrap}
.pill{font:500 12.5px var(--font);color:var(--accent);background:var(--soft);border:0;border-radius:999px;padding:5px 10px 5px 12px;cursor:pointer}
.pill::after{content:" ×";opacity:.7}
.alltags{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 22px}
section{margin-bottom:30px}
section h2{font-size:15px;margin:0 0 10px;display:flex;align-items:baseline;gap:8px}
section h2 .n{font:12px var(--mono);color:var(--muted);font-weight:400}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px}
.card{position:relative;display:flex;flex-direction:column;gap:6px;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px 16px;transition:border-color .15s ease,transform .15s ease}
.card:hover,.card:focus-within{border-color:var(--accent);transform:translateY(-1px)}
.card h3{margin:0;font-size:15.5px;line-height:1.35;letter-spacing:-.005em}
.card h3 a{text-decoration:none}
.card h3 a::after{content:"";position:absolute;inset:0;border-radius:12px}
.card h3 a:focus-visible{outline:none}
.card p{margin:0;color:var(--muted);font-size:13.5px}
.top{display:flex;justify-content:space-between;gap:8px;align-items:baseline}
.kind{font:600 10.5px var(--mono);letter-spacing:.1em;text-transform:uppercase;color:var(--accent)}
.k-research{color:var(--research)}.k-preview{color:var(--preview)}.k-reconstruct{color:var(--reconstruct)}.k-modules{color:var(--modules)}
.date{font:11.5px var(--mono);color:var(--muted)}
.tags{display:flex;flex-wrap:wrap;gap:5px;margin-top:4px}
.tag{position:relative;z-index:1;font:12px var(--mono);color:var(--muted);background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:1px 7px;cursor:pointer}
.tag:hover,.tag[aria-pressed="true"]{color:var(--accent);border-color:var(--accent)}
.alltags .tag.more{display:none}.alltags.open .tag.more,.alltags .tag.more[aria-pressed="true"]{display:inline-block}
.moretags{font:12px var(--mono);color:var(--accent);background:none;border:0;padding:1px 4px;cursor:pointer}
.empty{display:none;color:var(--muted);padding:40px 0;text-align:center}
footer{margin-top:24px;color:var(--muted);font-size:13px;border-top:1px solid var(--line);padding-top:16px}
@media (max-width:760px){.layout{grid-template-columns:1fr}aside{position:static}.cats{display:flex;flex-wrap:wrap;gap:4px}.cats button{width:auto}.kinds{flex-direction:row;flex-wrap:wrap}}
@media (prefers-reduced-motion:reduce){.card{transition:none}.card:hover,.card:focus-within{transform:none}}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <div class="eyebrow">${items.length} ${items.length === 1 ? "guide" : "guides"} · ${catsUsed.length} ${catsUsed.length === 1 ? "category" : "categories"}</div>
      <h1>${esc(catalogue.title || "Blueprints")}</h1>
      ${catalogue.intro ? `<p class="intro">${esc(catalogue.intro)}</p>` : ""}
    </div>
    <div class="actions">
    ${catalogue.link && catalogue.link.url ? `<a class="theme" href="${esc(catalogue.link.url)}" title="${esc(catalogue.link.label || "GitHub")}" aria-label="${esc(catalogue.link.label || "GitHub")}"><svg class="gh" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg></a>` : ""}
    <button class="theme" id="theme" type="button" title="Switch light or dark" aria-label="Switch light or dark"><svg class="sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg><svg class="moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg></button>
    </div>
  </header>
  <div class="layout">
    <aside>
      <h4>Categories</h4>
      <ul class="cats" id="cats">
        <li><button type="button" data-cat="" aria-pressed="true"><span>All</span><span class="n">${items.length}</span></button></li>
        ${catsUsed.map((c) => `<li><button type="button" data-cat="${esc(c.id)}" aria-pressed="false"><span>${esc(c.title)}</span><span class="n">${count((i) => i.category === c.id)}</span></button></li>`).join("\n        ")}
      </ul>
      <h4>Kind</h4>
      <div class="kinds" id="kinds">
        ${kindsUsed.map((k) => `<label><input type="checkbox" value="${esc(k)}"><span class="kind k-${esc(k)}" style="letter-spacing:0;text-transform:none;font:inherit">${esc(KINDS[k])}</span><span class="n">${count((i) => i.kind === k)}</span></label>`).join("\n        ")}
      </div>
    </aside>
    <main>
      <div class="bar">
        <input class="search" id="q" type="search" placeholder="Search  ( / )" aria-label="Search">
        <span class="shown" id="shown"></span>
      </div>
      <div class="active" id="active"></div>
      <div class="alltags" id="alltags" aria-label="Tags">${allTags.map((t, n) => `<button type="button" class="tag${n >= TOP_TAGS ? " more" : ""}" data-tag="${esc(t)}" title="${tagCount.get(t)} ${tagCount.get(t) === 1 ? "guide" : "guides"}">#${esc(t)}</button>`).join("")}${allTags.length > TOP_TAGS ? `<button type="button" class="moretags" id="moretags" aria-expanded="false">+${allTags.length - TOP_TAGS} more</button>` : ""}</div>
${catsUsed.map((c) => `      <section data-cat="${esc(c.id)}">
        <h2>${esc(c.title)} <span class="n"></span></h2>
        <div class="grid">${items.filter((i) => i.category === c.id).map(card).join("")}
        </div>
      </section>`).join("\n")}
      <p class="empty" id="empty">No guide matches. <a href="#" id="reset">Clear the filters</a></p>
      <footer>Each guide is one self-contained page: step through its flows with ← →, and press / to find a part.</footer>
    </main>
  </div>
</div>
<script>
(function () {
  var root = document.documentElement, $ = function (id) { return document.getElementById(id); };
  var state = { cat: "", kinds: [], tags: [], q: "" };
  $("theme").onclick = function () {
    var dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    root.dataset.theme = dark ? "light" : "dark";
  };
  // The filters live in the URL hash, so a filtered view can be shared.
  function read() {
    var p = new URLSearchParams(location.hash.slice(1));
    state.cat = p.get("category") || "";
    state.kinds = (p.get("kind") || "").split(",").filter(Boolean);
    state.tags = (p.get("tag") || "").split(",").filter(Boolean);
    state.q = p.get("q") || "";
  }
  function write() {
    var p = new URLSearchParams();
    if (state.cat) p.set("category", state.cat);
    if (state.kinds.length) p.set("kind", state.kinds.join(","));
    if (state.tags.length) p.set("tag", state.tags.join(","));
    if (state.q) p.set("q", state.q);
    var h = p.toString();
    history.replaceState(null, "", h ? "#" + h : location.pathname + location.search);
  }
  function apply() {
    var q = state.q.toLowerCase(), shown = 0;
    document.querySelectorAll("section").forEach(function (s) {
      var n = 0;
      s.querySelectorAll(".card").forEach(function (c) {
        var tags = c.dataset.tags.split(" ");
        var ok = (!state.cat || c.dataset.cat === state.cat)
          && (!state.kinds.length || state.kinds.indexOf(c.dataset.kind) >= 0)
          && state.tags.every(function (t) { return tags.indexOf(t) >= 0; })
          && (!q || q.split(/\\s+/).every(function (w) { return c.dataset.text.indexOf(w) >= 0; }));
        c.hidden = !ok; if (ok) n++;
      });
      s.hidden = !n; s.querySelector("h2 .n").textContent = n; shown += n;
    });
    $("shown").textContent = shown + " of " + document.querySelectorAll(".card").length;
    $("empty").style.display = shown ? "none" : "block";
    document.querySelectorAll("#cats button").forEach(function (b) { b.setAttribute("aria-pressed", b.dataset.cat === state.cat ? "true" : "false"); });
    document.querySelectorAll("#kinds input").forEach(function (i) { i.checked = state.kinds.indexOf(i.value) >= 0; });
    document.querySelectorAll(".tag").forEach(function (t) { t.setAttribute("aria-pressed", state.tags.indexOf(t.dataset.tag) >= 0 ? "true" : "false"); });
    if ($("q").value.trim() !== state.q) $("q").value = state.q;
    $("active").innerHTML = "";
    state.tags.forEach(function (t) {
      var b = document.createElement("button"); b.className = "pill"; b.type = "button"; b.textContent = "#" + t; b.title = "Remove this tag filter";
      b.onclick = function () { toggleTag(t); }; $("active").appendChild(b);
    });
    $("active").style.marginBottom = state.tags.length ? "14px" : "0";
  }
  function update() { write(); apply(); }
  function toggleTag(t) { var i = state.tags.indexOf(t); if (i >= 0) state.tags.splice(i, 1); else state.tags.push(t); update(); }
  $("cats").addEventListener("click", function (e) { var b = e.target.closest("button"); if (b) { state.cat = b.dataset.cat; update(); } });
  $("kinds").addEventListener("change", function () {
    state.kinds = [].filter.call(document.querySelectorAll("#kinds input"), function (i) { return i.checked; }).map(function (i) { return i.value; }); update();
  });
  document.addEventListener("click", function (e) { var t = e.target.closest(".tag"); if (t) { e.preventDefault(); toggleTag(t.dataset.tag); } });
  if ($("moretags")) $("moretags").onclick = function () {
    var open = $("alltags").classList.toggle("open");
    this.setAttribute("aria-expanded", open); this.textContent = open ? "fewer" : "+" + document.querySelectorAll("#alltags .tag.more").length + " more";
  };
  $("q").addEventListener("input", function (e) { state.q = e.target.value.trim(); update(); });
  $("reset").onclick = function (e) { e.preventDefault(); state = { cat: "", kinds: [], tags: [], q: "" }; update(); };
  document.addEventListener("keydown", function (e) { if (e.key === "/" && document.activeElement !== $("q")) { e.preventDefault(); $("q").focus(); } });
  addEventListener("hashchange", function () { read(); apply(); });
  read(); apply();
})();
</script>
</body>
</html>
`;

if (args.includes("--check")) {
  const current = existsSync(outFile) ? readFileSync(outFile, "utf8") : "";
  if (current !== html) fail("blueprints/index.html is missing or out of date: run node blueprints/build-index.mjs");
  console.error("blueprints/index.html is up to date");
} else {
  writeFileSync(outFile, html);
  console.error(`built blueprints/index.html: ${items.length} guides in ${catsUsed.length} categories, ${allTags.length} tags`);
}
