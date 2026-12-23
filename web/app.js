"use strict";
// ── DOM helpers (text is always inserted as text, never as HTML) ─────────────
const $ = s => document.querySelector(s);
const NS = "http://www.w3.org/2000/svg";
function fill(el, attrs, kids) {
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value" || k === "checked") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat(9).filter(k => k != null && k !== false));
  return el;
}
const h = (tag, attrs, ...kids) => fill(document.createElement(tag), attrs, kids);
const s = (tag, attrs, ...kids) => fill(document.createElementNS(NS, tag), attrs, kids);
const PATHS = {
  play: "M7 4.500v15l12-7.500z", star: "M12 3l2.700 5.700 6.300.8-4.600 4.300 1.200 6.200-5.600-3.100L6.400 20l1.200-6.200L3 9.500l6.300-.8z", back: "M15 5l-7 7 7 7",
  gear: "M4 7h9M17 7h3M4 17h3M11 17h9M13 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0", ok: "M5 12.500l4.500 4.500L19 7.500",
  warn: "M12 4L2.500 20h19zM12 10v4.500M12 17.200v.1", info: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 11v5.500M12 7.700v.1", trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1", refresh: "M20 11a8 8 0 1 0-2 6M20 5v6h-6", hide: "M3 3l18 18M10 6a10 10 0 0 1 11 6 14 14 0 0 1-2.500 3.500M6 7.500A14 14 0 0 0 3 12c2 4 5.500 6 9 6 1.500 0 2.800-.3 4-.9"
};
const icon = (n, cls = "") => s("svg", {viewBox: "0 0 24 24", class: "i " + cls, "aria-hidden": "true"}, s("path", {d: PATHS[n]}));
const btn = (label, onclick, o = {}) => h("button", {class: "btn " + (o.cls || ""), onclick, disabled: o.disabled, "aria-pressed": o.pressed == null ? null : String(o.pressed), title: o.title}, o.icon && icon(o.icon), label);
const card = (title, ...kids) => h("section", {class: "card"}, title && h("h2", {}, title), ...kids);
const kv = rows => h("dl", {class: "kv"}, rows.filter(r => r[1] !== "" && r[1] != null).map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));

// ── backend calls ────────────────────────────────────────────────────────────
let bridge, seq = 0;
const waiting = new Map();
const call = (name, ...args) => new Promise((ok, no) => { waiting.set(++seq, [ok, no]); bridge.call(seq, name, JSON.stringify(args)); });
const attempt = async (name, ...args) => { try { return await call(name, ...args); } catch (e) { toast(e.message); throw e; } };
function toast(text) {
  const t = h("div", {class: "toast"}, text);
  $("#toasts").append(t);
  setTimeout(() => t.remove(), 6500);
}

// ── formatting ───────────────────────────────────────────────────────────────
const hours = x => x < 60 ? "None yet" : x < 3600 ? Math.round(x / 60) + " min" : (x / 3600).toFixed(x < 36000 ? 1 : 0) + " h";
const n0 = x => x == null ? "–" : Math.round(x).toLocaleString();
const gb = b => { const v = b / 2 ** 30; return v >= 1000 ? (v / 1024).toFixed(1) + " TB" : v.toFixed(0) + " GB"; };
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
function ago(t) {
  if (!t) return "Never played";
  const d = Math.floor((new Date().setHours(24, 0, 0, 0) - t * 1000) / 864e5);
  return d <= 0 ? "Today" : d === 1 ? "Yesterday" : d < 30 ? d + " days ago" : new Date(t * 1000).toLocaleDateString(undefined, {month: "short", day: "numeric", year: "numeric"});
}

// ── state ────────────────────────────────────────────────────────────────────
let cfg, games = [], specs, updates, checking = false, screens = [];
let route = ["home"], onLeave = [], onTick = [];
const history = [];
const THEMES = {ember: "Ember", volt: "Volt", frost: "Frost", nebula: "Nebula", sunset: "Sunset", black: "Blackout", day: "Daylight"};
const TABS = {home: ["Home"], games: ["Games"], perf: ["Performance", {metrics: "Metrics", tuning: "Tuning", profiles: "Profiles"}], system: ["System", {specs: "Specs", updates: "Drivers and updates"}]};

function theme() {
  const r = document.documentElement;
  r.dataset.theme = cfg.theme;
  document.body.classList.toggle("motion", cfg.motion);
  for (const p of ["--accent", "--accent2", "--on"]) r.style.removeProperty(p);
  if (/^#[0-9a-f]{6}$/i.test(cfg.accent)) {
    const [R, G, B] = [1, 3, 5].map(i => parseInt(cfg.accent.slice(i, i + 2), 16));
    r.style.setProperty("--accent", cfg.accent);
    r.style.setProperty("--accent2", `color-mix(in srgb, ${cfg.accent} 65%, white)`);
    r.style.setProperty("--on", R * .299 + G * .587 + B * .114 > 140 ? "#111" : "#fff");
  }
}
async function save(changes) { cfg = await attempt("save_settings", changes); theme(); }
async function reload() { games = await attempt("games"); }

// ── routing ──────────────────────────────────────────────────────────────────
function go(...r) {
  route = r;
  if (TABS[r[0]]?.[1] && !r[1]) route = [r[0], Object.keys(TABS[r[0]][1])[0]];
  onLeave.forEach(f => f()); onLeave = []; onTick = [];
  const tab = route[0] === "game" ? "games" : route[0];
  $("#tabs").replaceChildren(...Object.entries(TABS).map(([k, [label]]) => h("button", {onclick: () => go(k), "aria-current": k === tab ? "page" : null}, label)));
  $("#sub").replaceChildren(...Object.entries(TABS[tab]?.[1] || {}).map(([k, label]) => h("button", {onclick: () => go(tab, k), "aria-current": k === route[1] ? "page" : null}, label)));
  $("#gear").setAttribute("aria-pressed", String(tab === "settings"));
  const page = PAGES[tab === "games" && route[0] === "game" ? "game" : tab === "perf" || tab === "system" ? route[1] : tab];
  const here = route;
  const show = (...nodes) => { if (route === here) $("#page").replaceChildren(...nodes); };
  $("#page").scrollTop = 0;
  Promise.resolve(page(show, ...route.slice(1))).catch(e => show(h("div", {class: "empty"}, e.message)));
}

// ── shared pieces ────────────────────────────────────────────────────────────
function tile(g) {
  const a = g.art;
  return h("button", {class: "tile" + (g.missing ? " missing" : ""), onclick: () => go("game", g.id)},
    h("div", {class: "art"},
      a.cover ? h("img", {src: a.cover, alt: "", loading: "lazy"}) : a.icon ? h("img", {src: a.icon, alt: "", class: "ico"}) : h("span", {class: "word"}, g.name),
      g.missing && h("span", {class: "tag"}, "Files missing"), g.favorite && icon("star", "star"),
      g.avg && h("span", {class: "fps"}, n0(g.avg) + " FPS")),
    h("div", {class: "cut", title: g.name}, g.name), h("div", {class: "dim small"}, g.seconds < 60 ? ago(g.last) : hours(g.seconds)));
}
async function play(g, b) {
  b.disabled = true;
  try { const r = await attempt("launch", g.id); toast(`Starting ${r.name}`); if (r.note) toast(r.note); }
  finally { setTimeout(() => b.disabled = false, 4000); }
}
function hero(g, big) {
  const bg = cfg.art && (g.art.hero || g.art.cover || g.art.header);
  return h("section", {class: "hero"},
    bg && h("img", {class: "bg" + (g.art.hero ? "" : " blur"), src: bg, alt: ""}),
    h("div", {class: "body"},
      g.art.cover && h("img", {class: "poster", src: g.art.cover, alt: ""}),
      h("div", {class: "grow"},
        h("div", {class: "dim"}, big ? g.source : "Last played"), h("h1", {}, g.name),
        h("div", {class: "stats"},
          [["Playtime", hours(g.seconds)], ["Last played", ago(g.last)], ["Average FPS", g.avg ? n0(g.avg) : "Not recorded"], g.low1 && ["1% low", n0(g.low1)]]
            .filter(Boolean).map(([k, v]) => h("div", {}, h("span", {class: "dim small"}, k), h("b", {}, v)))),
        h("div", {class: "row wrap"},
          btn("Play", e => play(g, e.currentTarget), {cls: "main big", icon: "play", disabled: g.missing, title: g.missing ? "The game's files can't be found" : null}),
          !big && btn("Details", () => go("game", g.id), {cls: "big"}),
          big && btn(g.favorite ? "Favorited" : "Favorite", async () => { await attempt("toggle", "favorites", g.id); await reload(); go("game", g.id); }, {icon: "star", pressed: g.favorite}),
          big && btn(g.hidden ? "Unhide" : "Hide", async () => { await attempt("toggle", "hidden", g.id); await reload(); go("game", g.id); }, {icon: "hide"})))));
}
function line(points, {max, height = 64, label} = {}) {
  const W = 300, top = max || Math.max(1, ...points) * 1.1, n = Math.max(1, points.length - 1);
  const xy = points.map((v, i) => `${(i / n * W).toFixed(1)},${(height - 2 - Math.min(1, v / top) * (height - 6)).toFixed(1)}`);
  return s("svg", {class: "spark", viewBox: `0 0 ${W} ${height}`, preserveAspectRatio: "none", style: `height:${height}px`, role: "img", "aria-label": label || "Chart"},
    points.length > 1 && [s("polygon", {points: `0,${height} ${xy.join(" ")} ${W},${height}`, style: "fill:var(--accent);opacity:.14"}),
      s("polyline", {points: xy.join(" "), style: "fill:none;stroke:var(--accent);stroke-width:2", "vector-effect": "non-scaling-stroke"})]);
}
function confirmBox(title, text, yes, no = "Cancel") {
  return new Promise(done => {
    const d = h("dialog", {onclose: () => { d.remove(); done(d.returnValue === "yes"); }}, h("h2", {}, title), h("p", {class: "dim"}, text),
      h("div", {class: "row", style: "justify-content:flex-end"}, btn(no, () => d.close("no")), btn(yes, () => d.close("yes"), {cls: "main"})));
    document.body.append(d); d.showModal();
  });
}

// ── advice ───────────────────────────────────────────────────────────────────
function advice() {
  const out = [], d = specs.driver, disk = specs.disks[0], waiting = updates ? updates.system.length + updates.aur.length + updates.flatpak.length : 0;
  if (d.reboot) out.push(["warn", "Restart needed", "A driver or kernel update is installed but not running yet."]);
  const full = disk && disk.used / (disk.used + disk.free);
  if (full > .8) out.push(["warn", `Your drive is ${Math.round(full * 100)}% full`, `${gb(disk.free)} left. Btrfs can slow down when it's nearly full.`]);
  if (waiting) out.push(["info", `${plural(waiting, "update")} available`, "See System, then Drivers and updates."]);
  if (specs.rebar) out.push(["ok", "Resizable BAR is on", "The CPU can reach all of the GPU's memory."]);
  else out.push(["warn", "Resizable BAR is off", "Turning it on in the BIOS can raise FPS in some games."]);
  if (specs.pcie && +specs.pcie_max < +specs.pcie_card) out.push(["info", `GPU slot runs at PCIe ${specs.pcie_max}.0`, `The card supports ${specs.pcie_card}.0, but this system tops out lower. It usually costs only a few percent.`]);
  if (!d.reboot && d.loaded) out.push(["ok", "Graphics driver is healthy", `Version ${d.loaded} is installed and running.`]);
  return out.map(([k, t, x]) => h("div", {class: "note"}, h("span", {class: k === "ok" ? "good" : k === "warn" ? "warn" : "dim"}, icon(k)), h("div", {}, h("h3", {}, t), h("div", {class: "dim small"}, x))));
}
async function checkUpdates() {
  if (checking) return;
  checking = true;
  try { updates = await call("updates"); } catch (e) { toast(e.message); } finally { checking = false; }
  if (route[0] === "home" || route[1] === "updates") go(...route);
}

// ── pages ────────────────────────────────────────────────────────────────────
const PAGES = {
  async home(show) {
    specs ||= await call("specs");
    const mine = games.filter(g => !g.hidden), last = mine.find(g => !g.missing), top = [...mine].sort((a, b) => b.seconds - a.seconds).slice(0, 5).filter(g => g.seconds >= 60);
    const live = h("div", {class: "grid", style: "gap:11px"}), total = mine.reduce((t, g) => t + g.seconds, 0);
    const bar = (label, text, pct) => h("div", {}, h("div", {class: "row between small", style: "margin-bottom:4px"}, h("span", {}, label), h("span", {class: "dim num"}, text)), h("div", {class: "bar"}, h("i", {style: `width:${Math.min(100, pct || 0)}%`})));
    onTick.push(m => live.replaceChildren(
      bar("GPU", m.gpu_error ? "Unavailable" : `${n0(m.gpu_load)}%, ${n0(m.gpu_temp)}°C`, m.gpu_load), bar("CPU", `${n0(m.cpu_load)}%, ${n0(m.cpu_temp)}°C`, m.cpu_load),
      bar("VRAM", m.vram_total ? `${m.vram_used.toFixed(1)} of ${n0(m.vram_total)} GB` : "–", m.vram_used / m.vram_total * 100), bar("RAM", `${m.ram_used.toFixed(1)} of ${n0(m.ram_total)} GB`, m.ram_used / m.ram_total * 100)));
    show(h("div", {class: "grid home"},
      h("div", {class: "grid", style: "align-content:start"},
        last ? hero(last) : card("", h("div", {class: "empty"}, "No games found yet. Install one through Steam or Lutris and it will show up here.")),
        card("Recently played", h("div", {class: "tiles one"}, mine.filter(g => g !== last && g.last && !g.missing).slice(0, 5).map(tile))),
        card(`Most played (${hours(total)} in total)`, h("div", {class: "grid", style: "gap:12px"}, top.map(g => bar(g.name, hours(g.seconds), g.seconds / top[0].seconds * 100))))),
      h("div", {class: "grid", style: "align-content:start"},
        card("Graphics driver", kv([["Card", specs.gpu], ["Version", specs.driver.loaded], ["Status", specs.driver.reboot ? h("span", {class: "warn"}, "Restart needed") : !updates ? "Checking for updates" : updates.system.some(u => u.graphics) ? h("span", {class: "warn"}, "Update available") : h("span", {class: "good"}, "Up to date")]]),
          h("div", {style: "margin-top:14px"}, btn("Drivers and updates", () => go("system", "updates")))),
        card("Right now", live), card("Health check", advice()))));
  },

  games(show) {
    const list = h("div", {class: "tiles"}), count = h("span", {class: "dim"});
    const sel = (label, opts) => h("select", {"aria-label": label, onchange: draw}, opts.map(o => h("option", {value: o[0]}, o[1])));
    const filter = sel("Show", [["all", "All games"], ["fav", "Favorites"], ["Steam", "Steam"], ["Lutris", "Lutris"], ["App", "Other apps"], ["fps", "With FPS history"], ["hidden", "Hidden"]]);
    const sort = sel("Sort by", [["last", "Recently played"], ["seconds", "Most played"], ["avg", "Highest FPS"], ["name", "Name"]]);
    const all = h("div", {}, h("div", {class: "row", style: "margin-bottom:16px"}, filter, sort, count, h("span", {class: "grow"}), btn("Refresh", async () => { await reload(); draw(); }, {icon: "refresh"})), list);
    function draw() {
      const q = $("#search").value.trim().toLowerCase(), f = filter.value, k = sort.value;
      const out = games.filter(g => g.name.toLowerCase().includes(q) && (f === "hidden" ? g.hidden : !g.hidden && (f === "all" || f === "fav" && g.favorite || f === "fps" && g.avg || g.source.startsWith(f))));
      out.sort((a, b) => (a.missing || 0) - (b.missing || 0) || (k === "name" ? a.name.localeCompare(b.name) : (b[k] || 0) - (a[k] || 0)));
      list.replaceChildren(...out.map(tile)); count.textContent = plural(out.length, "game");
      if (!out.length) list.append(h("div", {class: "empty", style: "grid-column:1/-1"}, "No games match."));
    }
    $("#search").oninput = draw; onLeave.push(() => $("#search").oninput = searchElsewhere);
    draw(); show(all);
  },

  async game(show, id) {
    const g = games.find(x => x.id === id), [r, p] = await Promise.all([call("sessions", id), call("profiles").catch(e => ({error: e.message, profiles: []}))]);
    const chart = h("div"), rows = h("tbody");
    const pick = x => { [...rows.children].forEach((t, i) => t.classList.toggle("on", r.sessions[i] === x));
      chart.replaceChildren(h("div", {class: "row between small dim"}, h("span", {}, `FPS on ${new Date(x.start * 1000).toLocaleString()}`), h("span", {}, `Peak ${n0(Math.max(...x.series))}`)), line(x.series, {height: 130, label: `FPS over time, average ${n0(x.avg)}`})); };
    rows.append(...r.sessions.map(x => h("tr", {class: "pick", onclick: () => pick(x)}, h("td", {}, new Date(x.start * 1000).toLocaleDateString(undefined, {month: "short", day: "numeric", hour: "numeric", minute: "2-digit"})),
      [x.secs < 60 ? Math.round(x.secs) + " s" : hours(x.secs), n0(x.avg), n0(x.low1), n0(x.low01), x.gpu_temp ? n0(x.gpu_temp) + "°C" : "–"].map(v => h("td", {class: "r num"}, v)),
      h("td", {class: "r"}, h("button", {class: "icon", "aria-label": "Delete session", title: "Delete session", onclick: async e => { e.stopPropagation(); if (await confirmBox("Delete this session?", "Its FPS results will be removed for good.", "Delete")) { await attempt("delete_session", x.id); await reload(); go("game", id); } }}, icon("trash"))))));
    if (r.sessions.length) pick(r.sessions[0]);
    const steam = g.source.startsWith("Steam"), proc = h("input", {value: g.process || "", placeholder: "Game.exe", "aria-label": "Process name", class: "grow"});
    const cur = p.profiles.find(x => x.processes?.includes(g.process));
    const prof = h("select", {"aria-label": "GPU profile"}, h("option", {value: ""}, "No change"), p.profiles.filter(x => !x.custom).map(x => h("option", {value: x.name, selected: x === cur}, x.name)));
    show(h("div", {class: "grid"},
      h("div", {}, btn("All games", () => go("games"), {icon: "back"})), hero(g, true),
      h("div", {class: "grid two"},
        card("FPS history", r.sessions.length ? [chart, h("table", {style: "margin-top:14px"}, h("thead", {}, h("tr", {}, ["Session", "Length", "Average", "1% low", "0.1% low", "GPU", ""].map((t, i) => h("th", {class: i ? "r" : ""}, t)))), rows)]
          : h("div", {class: "empty"}, steam ? "Add the launch option on this page, then play. Results appear after you quit." : "Press Play here to record a session. Results appear after you quit.")),
        h("div", {class: "grid", style: "align-content:start"},
          steam && r.launch_option && card("Record FPS in Steam", h("p", {class: "dim small", style: "margin-bottom:10px"}, "In Steam, right-click the game, open Properties and paste this into Launch Options. If it already has options, keep them and put this first."),
            h("code", {}, r.launch_option), h("div", {style: "margin-top:10px"}, btn("Copy", () => { bridge.copy(r.launch_option); toast("Launch option copied"); }, {icon: "copy"}))),
          card("GPU profile", p.error ? h("p", {class: "dim"}, p.error) : !p.profiles.length ? [h("p", {class: "dim small", style: "margin-bottom:10px"}, "Create a GPU profile first. It can then switch on by itself whenever this game runs."), btn("Create a profile", () => go("perf", "profiles"))]
            : [h("p", {class: "dim small", style: "margin-bottom:10px"}, "Switches to this profile whenever the process below is running."), h("div", {class: "row wrap"}, prof, proc, btn("Save", async () => { await attempt("assign_profile", id, prof.value, proc.value); await reload(); toast("Profile saved"); go("game", id); }, {cls: "main"}))]),
          card("Details", kv([["Source", g.source], ["Size on disk", g.size ? gb(g.size) : ""], ["Process", g.process], ["Recorded sessions", String(g.sessions)]]))))));
  },

  metrics(show) {
    const defs = [["GPU load", "%", "gpu_load", 100], ["GPU temperature", "°C", "gpu_temp", 100, m => m.hotspot && `Hotspot ${n0(m.hotspot)}, memory ${n0(m.vram_temp)}`], ["GPU clock", "MHz", "gpu_clock", 3200, m => `Memory ${n0(m.mem_clock)} MHz`],
      ["GPU power", "W", "gpu_power", 0, m => `Limit ${n0(m.power_cap)} W`], ["VRAM", "GB", "vram_used", 0, m => m.vram_total && `of ${n0(m.vram_total)} GB`], ["GPU voltage", "mV", "gpu_volt", 1200], ["GPU fan", "%", "gpu_fan", 100, m => m.gpu_rpm ? `${n0(m.gpu_rpm)} RPM` : "Stopped"],
      ["CPU load", "%", "cpu_load", 100], ["CPU temperature", "°C", "cpu_temp", 100], ["CPU clock", "MHz", "cpu_clock", 5000, () => "Fastest core"], ["RAM", "GB", "ram_used", 0, m => `of ${n0(m.ram_total)} GB`],
      ["Board fans", "RPM", "fan", 0, m => m.fans.map((f, i) => f && `Fan ${i + 1}: ${n0(f)}`).filter(Boolean).join(", ")]];
    const cards = defs.map(d => { const c = h("section", {class: "card metric"}); c.d = d; return c; });
    const draw = m => cards.forEach(c => { const [label, unit, key, max, extra] = c.d, past = history.map(x => x[key] || 0), v = m[key];
      const top = max || (key === "vram_used" ? m.vram_total : key === "ram_used" ? m.ram_total : key === "gpu_power" ? m.power_cap * 1.1 : 0);
      c.replaceChildren(h("div", {class: "row between"}, h("h2", {}, label), h("span", {class: "dim small"}, extra?.(m) || "")), h("div", {class: "val"}, v == null ? "–" : unit === "GB" ? v.toFixed(1) : n0(v), h("small", {}, " " + unit)), line(past, {max: top, label: label + " over the last two minutes"})); });
    onTick.push(draw); if (history.length) draw(history.at(-1));
    show(h("div", {class: "grid metrics"}, cards));
  },

  async tuning(show) {
    const t = await call("tuning"), P = t.power;
    const v = {power: P.value, core: t.core?.current || 0, mem: t.mem?.current || 0, clock: t.clock.value || t.clock.range?.[1], mode: t.mode,
      fan: {enabled: t.fan.enabled, points: Object.entries(t.fan.curve || {40: .3, 55: .4, 65: .55, 75: .75, 85: 1}).map(([k, y]) => [+k, y]).sort((a, b) => a[0] - b[0])}};
    const controls = {};
    const slider = (key, label, min, max, step, text) => {
      const out = h("output"), inp = h("input", {type: "range", min, max, step, "aria-label": label, oninput: () => { v[key] = +inp.value; out.textContent = text(v[key]); }});
      controls[key] = () => { inp.value = v[key]; out.textContent = text(v[key]); }; controls[key]();
      return h("label", {class: "slider"}, h("span", {}, label), out, inp);
    };
    const sync = () => Object.values(controls).forEach(f => f()), sign = x => (x > 0 ? "+" : "") + x + " MHz";
    const stock = {core: 0, mem: 0, clock: t.clock.range?.[1]};
    const preset = (name, title, power) => btn(name, () => { Object.assign(v, stock, {power}); sync(); toast(`${name} loaded. Press Apply to use it.`); }, {title});
    const W = 460, H = 220, X = c => 34 + (c - 30) / 65 * (W - 48), Y = f => 12 + (1 - f) * (H - 40), svg = s("svg", {class: "curve", viewBox: `0 0 ${W} ${H}`, role: "group", "aria-label": "Fan curve"});
    const drawFan = () => svg.replaceChildren(
      ...[0, .5, 1].flatMap(f => [s("line", {x1: 34, x2: W - 14, y1: Y(f), y2: Y(f), stroke: "var(--line)"}), s("text", {x: 28, y: Y(f) + 4, "text-anchor": "end"}, f * 100 + "%")]), ...[40, 60, 80].map(c => s("text", {x: X(c), y: H - 6, "text-anchor": "middle"}, c + "°C")),
      s("polyline", {points: v.fan.points.map(([c, f]) => `${X(c)},${Y(f)}`).join(" "), style: "fill:none;stroke:var(--accent);stroke-width:3"}),
      ...v.fan.points.map(([c, f], i) => s("circle", {cx: X(c), cy: Y(f), r: 9, tabindex: 0, role: "slider", "aria-label": `Fan speed at ${c} degrees`, "aria-valuenow": Math.round(f * 100), "aria-valuemin": t.fan.min, "aria-valuemax": 100,
        onpointerdown: e => { drag = i; svg.setPointerCapture(e.pointerId); }, onkeydown: e => { const d = {ArrowUp: .02, ArrowDown: -.02}[e.key]; if (d) { e.preventDefault(); move(i, c, f + d); svg.querySelectorAll("circle")[i].focus(); } }})),
      ...(drag == null ? [] : [s("text", {x: Math.min(W - 60, Math.max(70, X(v.fan.points[drag][0]))), y: Math.max(12, Y(v.fan.points[drag][1]) - 15), "text-anchor": "middle", style: "fill:var(--text)"}, `${v.fan.points[drag][0]}°C, ${Math.round(v.fan.points[drag][1] * 100)}%`)]));
    let drag = null;
    function move(i, c, f) {
      const p = v.fan.points, a = p[i - 1], b = p[i + 1], last = i === p.length - 1;
      p[i] = [Math.round(Math.max(a ? a[0] + 2 : 30, Math.min(b ? b[0] - 2 : 95, last ? Math.max(80, c) : c))), Math.round(Math.max(a ? a[1] : t.fan.min / 100, last ? .7 : 0, Math.min(b ? b[1] : 1, f)) * 100) / 100];
      drawFan();
    }
    svg.addEventListener("pointermove", e => { if (drag == null) return; const r = svg.getBoundingClientRect(); move(drag, 30 + ((e.clientX - r.left) / r.width * W - 34) / (W - 48) * 65, 1 - ((e.clientY - r.top) / r.height * H - 12) / (H - 40)); });
    svg.addEventListener("pointerup", () => { drag = null; drawFan(); }); drawFan();
    const fanBox = h("div", {}, svg, h("p", {class: "dim small", style: "margin-top:8px"}, `Drag the points. A custom curve keeps the fans at ${t.fan.min}% or more, so they no longer stop when idle. If CoolerControl also manages the GPU fan, use only one of them.`));
    const fanAuto = h("p", {class: "dim"}, "The card controls its own fans, and they can stop when it's cool.");
    const fanSwitch = h("input", {type: "checkbox", class: "switch", "aria-label": "Custom fan curve", onchange: () => { v.fan.enabled = fanSwitch.checked; controls.fan(); }});
    controls.fan = () => { fanSwitch.checked = fanAuto.hidden = v.fan.enabled; fanBox.hidden = !v.fan.enabled; }; controls.fan();
    const mode = h("select", {"aria-label": "Power mode", onchange: () => v.mode = mode.value}, t.modes.map(m => h("option", {value: m}, m.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/ (\w)/g, (_, c) => " " + c.toLowerCase()))));
    controls.mode = () => mode.value = v.mode; controls.mode();
    const apply = btn("Apply", async () => {
      apply.disabled = true;
      try { const r = await attempt("apply_tuning", {...v, fan: {enabled: v.fan.enabled, curve: Object.fromEntries(v.fan.points)}}); await keep(r.seconds); } catch {} finally { if (route[1] === "tuning") go("perf", "tuning"); }
    }, {cls: "main"});
    show(h("div", {}, h("div", {class: "row wrap", style: "margin-bottom:14px"}, h("span", {class: "dim"}, `Editing profile: ${t.profile || "Default"}`), h("span", {class: "grow"}),
      preset("Quiet", "Lower power limit, less heat and noise", Math.max(P.min, Math.round(P.default * .8))), preset("Stock", "Factory settings", P.default), preset("Performance", "Highest power limit, no overclock", P.max)),
      h("div", {class: "grid two"},
        card("GPU", slider("power", "Power limit", P.min, P.max, 1, x => `${Math.round(x)} W`),
          t.supported && [slider("core", "Core clock offset", Math.max(t.core.min, -300), Math.min(t.core.max, 400), 5, sign), slider("mem", "Memory clock offset", Math.max(t.mem.min, -1000), Math.min(t.mem.max, 3000), 25, sign),
            slider("clock", "Maximum core clock", 1200, t.clock.range[1], 15, x => x >= t.clock.range[1] ? "No limit" : x + " MHz")],
          h("label", {class: "row between", style: "padding-top:11px"}, "Power mode", mode),
          h("p", {class: "dim small", style: "margin-top:14px"}, "To undervolt, lower the maximum clock and raise the core offset a little. Raise offsets in small steps and test in a demanding game.")),
        card("", h("div", {class: "row between", style: "margin-bottom:12px"}, h("h2", {}, "Custom fan curve"), fanSwitch), fanBox, fanAuto)),
      h("div", {class: "sticky row"}, h("span", {class: "dim small grow"}, "You'll be asked to confirm. If the screen freezes or you don't answer, the old settings come back."), btn("Discard changes", () => go("perf", "tuning")), apply)));
  },

  async profiles(show) {
    const p = await call("profiles"), redraw = () => go("perf", "profiles"), name = h("input", {placeholder: "New profile name", "aria-label": "New profile name", maxlength: 40, class: "grow", onkeydown: e => e.key === "Enter" && add()});
    const add = async () => { await attempt("create_profile", name.value); toast("Profile created. Switch to it, then set it up under Tuning."); redraw(); };
    const row = (label, value, sub, custom) => h("div", {class: "note", style: "align-items:center"}, h("div", {class: "grow"}, h("h3", {}, label), h("div", {class: "dim small"}, sub)),
      p.current === value ? h("span", {class: "good row"}, icon("ok"), "Active") : btn("Switch", async () => { await attempt("set_profile", value, false); redraw(); }),
      value && h("button", {class: "icon", "aria-label": `Delete ${value}`, title: "Delete", onclick: async () => { if (await confirmBox(`Delete ${value}?`, "Its tuning settings will be removed for good.", "Delete")) { await attempt("delete_profile", value); redraw(); } }}, icon("trash")));
    show(h("div", {class: "grid two"},
      card("GPU profiles", row("Default", null, "Used when no other profile applies"), p.profiles.map(x => row(x.name, x.name, x.custom ? "Custom rule, edit it in LACT" : x.processes.length ? "Runs with " + x.processes.join(", ") : "Not linked to a game")),
        h("div", {class: "row", style: "margin-top:12px"}, name, btn("Create", add, {cls: "main"}))),
      h("div", {class: "grid", style: "align-content:start"},
        card("", h("label", {class: "row between"}, h("div", {}, h("h2", {}, "Switch automatically"), h("div", {class: "dim small"}, "Uses a linked profile while its game runs, then goes back. Link one from a game's page.")),
          h("input", {type: "checkbox", class: "switch", checked: p.auto, onchange: async e => { try { await attempt("set_profile", p.current, e.target.checked); } finally { redraw(); } }}))),
        p.cpu && card("CPU power profile", h("div", {class: "row wrap"}, p.cpus.map(c => btn(({performance: "Performance", balanced: "Balanced", "power-saver": "Power saver"})[c] || c, async () => { await attempt("set_cpu", c); redraw(); }, {pressed: c === p.cpu}))),
          h("p", {class: "dim small", style: "margin-top:12px"}, "This is the same setting as KDE's power profile.")))));
  },

  async specs(show) {
    specs = await call("specs");
    const x = specs, groups = [["Graphics", [["Card", x.gpu], ["Memory", x.vram && Math.round(x.vram / 1024) + " GB"], ["Driver", x.driver.loaded], ["Slot", x.pcie && `PCIe ${x.pcie}.0 x${x.pcie_width}`], ["Resizable BAR", x.rebar ? "On" : "Off"], ["Highest power limit", x.power_max && Math.round(x.power_max) + " W"], ["Video BIOS", x.vbios]]],
      ["Processor and memory", [["CPU", x.cpu], ["Cores", `${x.cores} cores, ${x.threads} threads`], ["RAM", x.ram + " GB usable"]]], ["Motherboard", [["Board", x.board], ["BIOS", x.bios]]],
      ["Software", [["System", x.os], ["Kernel", x.kernel], ["Desktop", x.desktop], ["Session", x.session === "wayland" ? "Wayland" : x.session]]], ["Displays", screens.map(d => [d.name, `${d.w} × ${d.h} at ${d.hz} Hz`])]];
    const text = groups.map(([t, r]) => `${t}\n` + r.filter(y => y[1]).map(y => `  ${y[0]}: ${y[1]}`).join("\n")).join("\n\n");
    show(h("div", {}, h("div", {class: "row", style: "margin-bottom:14px;justify-content:flex-end"}, btn("Copy specs", () => { bridge.copy(text); toast("Specs copied"); }, {icon: "copy"})),
      h("div", {class: "grid two"}, groups.map(([t, r]) => card(t, kv(r))), card("Storage", h("div", {class: "grid"}, x.disks.map(d => { const f = d.used / (d.used + d.free); return h("div", {}, h("div", {class: "row between small", style: "margin-bottom:5px"}, h("span", {class: "cut"}, d.mount), h("span", {class: "dim"}, `${gb(d.free)} free of ${gb(d.total)}`)), h("div", {class: "bar"}, h("i", {style: `width:${f * 100}%`}))); }))))));
  },

  async updates(show) {
    specs = await call("specs");
    const d = specs.driver, u = updates, gfx = u?.system.filter(x => x.graphics) || [];
    const group = (title, kind, items, note) => card("", h("div", {class: "row between", style: "margin-bottom:10px"}, h("div", {}, h("h2", {}, title), h("div", {class: "dim small"}, note)), btn(items.length ? "Update" : "Up to date", async () => { await attempt("run_update", kind); toast("Finish the update in the terminal window."); }, {cls: items.length ? "main" : "", disabled: !items.length})),
      items.length > 0 && h("table", {}, h("tbody", {}, items.slice(0, 60).map(x => h("tr", {}, h("td", {}, x.name), h("td", {class: "r dim small"}, x.old ? `${x.old} → ${x.new}` : x.new))))));
    show(h("div", {class: "grid"}, h("div", {class: "grid two"},
      card("NVIDIA driver", kv([["Running", d.loaded], ["Installed", d.installed], ["Status", d.reboot ? h("span", {class: "warn"}, "Restart to finish an update") : !u ? "Checking" : gfx.length ? h("span", {class: "warn"}, plural(gfx.length, "graphics update") + " available") : h("span", {class: "good"}, "Up to date")]]),
        h("p", {class: "dim small", style: "margin-top:12px"}, u && !u.arch ? "Update the driver with your distribution's package manager." : "The driver updates together with the system, so it always matches your kernel.")),
      card("Proton versions", h("p", {class: "dim small", style: "margin-bottom:10px"}, `${plural(specs.protons.length, "extra version")} installed. Removing old ones frees disk space.`), h("div", {class: "small", style: "max-height:96px;overflow:auto"}, specs.protons.join(", ")), h("div", {style: "margin-top:12px"}, btn("Manage in ProtonUp-Qt", () => attempt("open_tool", "protonup"))))),
      h("div", {class: "row"}, h("span", {class: "dim grow"}, checking ? "Checking for updates" : u ? `Checked at ${new Date(u.checked * 1000).toLocaleTimeString([], {hour: "numeric", minute: "2-digit"})}` + (u.errors.length ? `. Couldn't check: ${u.errors.join(", ")}` : "") : ""), btn("Check again", () => { checkUpdates(); go("system", "updates"); }, {icon: "refresh", disabled: checking})),
      u?.arch && group("System", "system", u.system, "Drivers, kernel, Proton and everything else from your repositories"), u?.arch && group("AUR", "aur", u.aur, "Community packages"), u && group("Flatpak", "flatpak", u.flatpak, "Flatpak apps")));
  },

  settings(show) {
    const opt = (key, title, text) => h("label", {class: "note row between", style: "align-items:center"}, h("div", {}, h("h3", {}, title), h("div", {class: "dim small"}, text)), h("input", {type: "checkbox", class: "switch", checked: cfg[key], onchange: e => save({[key]: e.target.checked})}));
    const color = h("input", {type: "color", value: cfg.accent || getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(), "aria-label": "Accent color", onchange: async () => { await save({accent: color.value}); go("settings"); }});
    show(h("div", {class: "grid"},
      card("Theme", h("div", {class: "themes"}, Object.entries(THEMES).map(([k, n]) => h("button", {class: "theme", "data-theme": k, "aria-pressed": String(cfg.theme === k), onclick: async () => { await save({theme: k, accent: ""}); go("settings"); }}, h("i"), h("span", {}, n)))),
        h("div", {class: "row", style: "margin-top:16px"}, color, h("span", {class: "grow"}, "Custom accent color"), cfg.accent && btn("Use theme color", async () => { await save({accent: ""}); go("settings"); }))),
      h("div", {class: "grid two"},
        card("Appearance", opt("art", "Game artwork backgrounds", "Show large artwork behind the featured game"), opt("motion", "Animations", "Small movements when pages open")),
        card("FPS recording", opt("record", "Record games started from Redline", "Saves average FPS and lows with MangoHud"), opt("overlay", "Show the overlay in game", "Displays FPS, temperatures and memory. Press Right Shift + F12 to hide it."))),
      card("Other tools", h("div", {class: "row wrap"}, [["lact", "LACT"], ["coolercontrol", "CoolerControl"], ["goverlay", "GOverlay"], ["nvidia", "NVIDIA Settings"], ["lutris", "Lutris"], ["steam", "Steam"]].map(([k, n]) => btn(n, () => attempt("open_tool", k).catch(() => {}))))),
      h("p", {class: "dim small"}, "Redline is a personal app and isn't affiliated with AMD or NVIDIA. Your history stays on this PC.")));
  }
};

async function keep(seconds) {
  if (!seconds) return toast("Settings applied");
  const text = h("p", {class: "dim"}), end = Date.now() + seconds * 1000, left = () => Math.max(0, Math.ceil((end - Date.now()) / 1000));
  const show = () => text.textContent = `The old settings come back in ${plural(left(), "second")}.`;
  show();
  const yes = await new Promise(done => {
    const d = h("dialog", {onclose: () => { clearInterval(timer); d.remove(); done(d.returnValue); }}, h("h2", {}, "Keep these settings?"), text,
      h("div", {class: "row", style: "justify-content:flex-end"}, btn("Undo", () => d.close("no")), btn("Keep", () => d.close("yes"), {cls: "main"})));
    const timer = setInterval(() => left() ? show() : d.close("timeout"), 200);
    document.body.append(d); d.showModal();
  });
  if (yes === "timeout") { await new Promise(r => setTimeout(r, 900)); return toast("No answer, so the old settings were restored."); }
  await attempt("confirm_tuning", yes === "yes");
  toast(yes === "yes" ? "Settings saved" : "Old settings restored");
}

// ── start ────────────────────────────────────────────────────────────────────
function searchElsewhere() { if ($("#search").value) go("games"); }
let busy = false;
async function tick() {
  if (busy || document.hidden || !onTick.length) return;     // no polling in the background, so games aren't disturbed
  busy = true;
  try {
    const m = await call("metrics"); m.fan = Math.max(0, ...m.fans);
    history.push(m); if (history.length > 120) history.shift();
    onTick.forEach(f => f(m));
  } catch (e) { console.warn(e.message); } finally { busy = false; }
}
new QWebChannel(qt.webChannelTransport, async ch => {
  bridge = ch.objects.bridge;
  bridge.reply.connect((id, text) => { const [ok, no] = waiting.get(id) || []; waiting.delete(id); const r = JSON.parse(text); "error" in r ? no?.(new Error(r.error)) : ok?.(r.ok); });
  bridge.screens(x => screens = JSON.parse(x));
  $("#gear").append(icon("gear")); $("#gear").onclick = () => go("settings"); $("#search").oninput = searchElsewhere;
  cfg = await call("settings"); theme();
  await reload(); go("home"); setInterval(tick, 1000); checkUpdates();
  document.addEventListener("visibilitychange", async () => { if (!document.hidden) { await reload(); if (["home", "games", "game"].includes(route[0])) go(...route); } });
});
