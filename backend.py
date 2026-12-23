"""Redline backend: game library, FPS sessions, GPU control (via LACT), specs and updates."""
import csv, glob, json, os, platform, re, shlex, shutil, socket, sqlite3, struct, subprocess, sys, threading, time
from pathlib import Path

HOME = Path.home()
DATA = Path(os.environ.get("XDG_DATA_HOME", HOME / ".local/share")) / "redline"
LOGS, CONFS = DATA / "logs", DATA / "mangohud"
SETTINGS = DATA / "settings.json"
STEAM = HOME / ".local/share/Steam"
LUTRIS = HOME / ".local/share/lutris"
APPS = HOME / ".local/share/applications"
for d in (LOGS, CONFS):
    d.mkdir(parents=True, exist_ok=True)

DEFAULTS = {"theme": "ember", "accent": "", "art": True, "motion": True, "overlay": False,
            "record": True, "hidden": [], "favorites": [], "processes": {}}
_lock = threading.RLock()


# ── small helpers ────────────────────────────────────────────────────────────
def read(path, default=""):
    try:
        return Path(path).read_text(errors="replace").strip()
    except OSError:
        return default


def clean_env():
    """Environment for other programs, without the libraries bundled in the AppImage."""
    env = {k: v for k, v in os.environ.items() if not k.startswith(("QTWEBENGINE", "_PYI"))}
    if getattr(sys, "frozen", False):
        for k in ("LD_LIBRARY_PATH", "QT_PLUGIN_PATH", "QML2_IMPORT_PATH", "QML_IMPORT_PATH", "APPDIR", "APPIMAGE", "ARGV0", "OWD"):
            env.pop(k, None)
            if os.environ.get(k + "_ORIG"):
                env[k] = os.environ[k + "_ORIG"]
            env.pop(k + "_ORIG", None)
    return env


def run(cmd, timeout=20):
    """Return (exit code, stdout). Code is None if the command could not finish."""
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, errors="replace", env=clean_env())
        return p.returncode, p.stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return None, ""


def norm(name):
    return re.sub(r"[^a-z0-9]", "", name.lower())


def uri(path):
    return Path(path).as_uri() if path and Path(path).is_file() else ""


# ── settings and database ────────────────────────────────────────────────────
def settings():
    with _lock:
        try:
            saved = json.loads(SETTINGS.read_text())
        except (OSError, ValueError):
            saved = {}
        return {**DEFAULTS, **{k: v for k, v in saved.items() if k in DEFAULTS}}


def save_settings(**changes):
    with _lock:
        s = settings()
        s.update({k: v for k, v in changes.items() if k in DEFAULTS})
        tmp = SETTINGS.with_suffix(".tmp")
        tmp.write_text(json.dumps(s, indent=1))
        tmp.replace(SETTINGS)
        return s


def db():
    c = sqlite3.connect(DATA / "history.db", timeout=10)
    c.executescript("""
      create table if not exists fps(id integer primary key, gid text, start real, secs real, avg real,
        low1 real, low01 real, gpu_temp real, gpu_power real, series text, unique(gid, start));
      create table if not exists play(id integer primary key, gid text, start real, secs real);""")
    return c


# ── game discovery ───────────────────────────────────────────────────────────
def parse_vdf(text):
    root, stack, key = {}, [], None
    cur = root
    for quoted, brace in re.findall(r'"((?:[^"\\]|\\.)*)"|([{}])', text):
        if brace == "{":
            stack.append(cur)
            cur = cur.setdefault((key or "").lower(), {})
            key = None
        elif brace == "}":
            cur = stack.pop() if stack else root
        elif key is None:
            key = quoted
        else:
            cur[key.lower()] = quoted.replace("\\\\", "\\")
            key = None
    return root


def parse_shortcuts(data):
    """Steam's binary shortcuts.vdf."""
    pos = 0

    def text():
        nonlocal pos
        end = data.index(b"\0", pos)
        s = data[pos:end].decode(errors="replace")
        pos = end + 1
        return s

    def node():
        nonlocal pos
        out = {}
        while pos < len(data):
            kind = data[pos]
            pos += 1
            if kind == 8:
                break
            key = text().lower()
            if kind == 0:
                out[key] = node()
            elif kind == 1:
                out[key] = text()
            elif kind == 2:
                out[key] = struct.unpack_from("<I", data, pos)[0]
                pos += 4
            else:
                raise ValueError("unknown field type")
        return out
    return node().get("shortcuts", {})


def steam_art(appid):
    found = {}
    base = STEAM / "appcache/librarycache" / str(appid)
    names = {"library_600x900.jpg": "cover", "library_capsule.jpg": "cover", "library_hero.jpg": "hero",
             "header.jpg": "header", "library_header.jpg": "header", "logo.png": "logo"}
    for f in base.rglob("*"):
        if f.name in names:
            found.setdefault(names[f.name], f.as_uri())
    return found


NOT_GAMES = re.compile(r"^(proton|steam linux runtime|steamworks|steamvr|lossless scaling|wallpaper engine)", re.I)


def steam_games():
    libs = parse_vdf(read(STEAM / "steamapps/libraryfolders.vdf")).get("libraryfolders", {})
    paths = [v["path"] for v in libs.values() if isinstance(v, dict) and "path" in v]
    played = {}
    for f in STEAM.glob("userdata/*/config/localconfig.vdf"):
        node = parse_vdf(read(f)).get("userlocalconfigstore", {})
        for k in ("software", "valve", "steam", "apps"):
            node = node.get(k, {}) if isinstance(node, dict) else {}
        for appid, v in node.items():
            if isinstance(v, dict):
                played[appid] = (int(v.get("playtime", 0) or 0) * 60, int(v.get("lastplayed", 0) or 0))
    out = []
    for lib in paths:
        for f in Path(lib, "steamapps").glob("appmanifest_*.acf"):
            a = parse_vdf(read(f)).get("appstate", {})
            name, appid = a.get("name", ""), a.get("appid", "")
            if not name or NOT_GAMES.match(name):
                continue
            secs, last = played.get(appid, (0, 0))
            out.append({"id": f"steam-{appid}", "name": name, "source": "Steam", "seconds": secs, "last": last,
                        "size": int(a.get("sizeondisk", 0) or 0), "art": steam_art(appid),
                        "cmd": ["steam", f"steam://rungameid/{appid}"], "process": ""})
    for f in STEAM.glob("userdata/*/config/shortcuts.vdf"):
        try:
            items = parse_shortcuts(f.read_bytes()).values()
        except (ValueError, OSError, struct.error, IndexError):
            continue
        for s in items:
            exe, name = s.get("exe", "").strip('"'), s.get("appname", "").strip()
            if not name or not os.path.exists(exe):
                continue
            appid = s.get("appid", 0)
            out.append({"id": f"steam-{appid}", "name": name, "source": "Steam shortcut", "seconds": 0,
                        "last": s.get("lastplaytime", 0), "size": 0, "art": steam_art(appid),
                        "cmd": ["steam", f"steam://rungameid/{(appid << 32) | 0x02000000}"],
                        "process": os.path.basename(exe) if exe.lower().endswith(".exe") else ""})
    return out


def lutris_games():
    path = LUTRIS / "pga.db"
    if not path.exists():
        return []
    c = sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True)
    rows = c.execute("select id,name,slug,playtime,lastplayed,configpath from games "
                     "where installed=1 and coalesce(service,'')!='steam'").fetchall()
    c.close()
    out = []
    for gid, name, slug, hours, last, conf in rows:
        exe = ""
        for base in (LUTRIS / "games", HOME / ".config/lutris/games"):
            m = re.search(r"^\s+exe:\s*(.+)$", read(base / f"{conf}.yml"), re.M)
            if m:
                exe = m.group(1).strip("'\" ")
        art = {}
        for kind, folder in (("cover", "coverart"), ("header", "banners")):
            u = uri(LUTRIS / folder / f"{slug}.jpg")
            if u:
                art[kind] = u
        out.append({"id": f"lutris-{gid}", "name": name, "source": "Lutris", "seconds": round((hours or 0) * 3600),
                    "last": last or 0, "size": 0, "art": art, "cmd": ["lutris", f"lutris:rungameid/{gid}"],
                    "process": os.path.basename(exe), "missing": bool(exe) and exe.startswith("/") and not os.path.exists(exe)})
    return out


def find_icon(icon):
    if icon.startswith("/"):
        return uri(icon)
    for root in (HOME / ".local/share/icons/hicolor", Path("/usr/share/icons/hicolor")):
        for size in ("512x512", "256x256", "scalable", "192x192", "128x128", "64x64", "48x48"):
            for ext in ("png", "svg"):
                u = uri(root / size / "apps" / f"{icon}.{ext}")
                if u:
                    return u
    return uri(f"/usr/share/pixmaps/{icon}.png")


def desktop_games():
    out, tools = [], re.compile(r"launcher|browser|builder|downloader|emulator|editor|controls|manager|appimagetool|nexus|ryujinx|yuzu|^lichii", re.I)
    for f in [*APPS.glob("*.desktop"), *(HOME / "Desktop").glob("*.desktop")]:
        entry, section = {}, ""
        for line in read(f).splitlines():
            if line.startswith("["):
                section = line
            elif section == "[Desktop Entry]" and "=" in line:
                k, v = line.split("=", 1)
                entry[k.strip()] = v.strip()
        name, line = entry.get("Name", ""), entry.get("Exec", "")
        # desktop shortcuts often have no category, so accept those; the user can hide any that aren't games
        if "Game" not in entry.get("Categories", "" if f.parent == APPS else "Game").split(";"):
            continue
        if (tools.search(name) and name != "Minecraft Launcher") or re.search(r"steam://|lutris:", line):
            continue
        try:
            cmd = [re.sub(r"%[a-zA-Z]", "", a) for a in shlex.split(line)]
        except ValueError:
            continue
        cmd = [a for a in cmd if a]
        prog = next((a for a in cmd if a != "env" and "=" not in a), "")
        if not prog or not shutil.which(prog):
            continue
        icon = find_icon(entry.get("Icon", ""))
        out.append({"id": "app-" + (norm(name) or norm(f.stem)), "name": name, "source": "App", "seconds": 0, "last": 0,
                    "size": 0, "art": {"icon": icon} if icon else {}, "cmd": cmd, "cwd": entry.get("Path", ""),
                    "process": os.path.basename(prog)})
    return out


def _library():
    seen, out = set(), []
    for source in (steam_games, lutris_games, desktop_games):
        try:
            found = source()
        except Exception as e:  # one broken launcher must not hide the others
            print(f"redline: {source.__name__}: {e}")
            continue
        # real Steam and Lutris entries win over plain shortcuts to the same game
        for g in sorted(found, key=lambda g: g["source"] == "Steam shortcut"):
            if norm(g["name"]) not in seen:
                seen.add(norm(g["name"]))
                out.append(g)
    lutris = {norm(g["name"]): g for g in lutris_games()}
    for g in out:   # a Steam shortcut has no playtime, so borrow it from the Lutris entry
        twin = lutris.get(norm(g["name"]))
        if g["source"] == "Steam shortcut" and twin:
            i = out.index(g)
            out[i] = twin
    return out


def games():
    ingest_logs()
    s = settings()
    c = db()
    stats = {r[0]: r[1:] for r in c.execute(
        "select gid,count(*),sum(avg*secs)/sum(secs),sum(low1*secs)/sum(secs),sum(secs),max(start) from fps group by gid")}
    play = {r[0]: r[1:] for r in c.execute("select gid,sum(secs),max(start) from play group by gid")}
    c.close()
    out = []
    for g in _library():
        n, avg, low, fsecs, flast = stats.get(g["id"], (0, None, None, 0, 0))
        psecs, plast = play.get(g["id"], (0, 0))
        if g["source"] in ("App", "Steam shortcut"):    # no launcher tracks these, so Redline does
            g["seconds"] = max(psecs or 0, fsecs or 0)
        g.update(sessions=n, avg=avg, low1=low, last=max(g["last"] or 0, flast or 0, plast or 0),
                 favorite=g["id"] in s["favorites"], hidden=g["id"] in s["hidden"],
                 process=s["processes"].get(g["id"], g["process"]))
        g.pop("cmd"), g.pop("cwd", None)
        out.append(g)
    return sorted(out, key=lambda g: -g["last"])


def lookup(gid):
    for g in _library():
        if g["id"] == gid:
            return g
    raise ValueError("That game is no longer installed")


# ── FPS recording ────────────────────────────────────────────────────────────
def write_conf(gid):
    folder = LOGS / gid
    folder.mkdir(exist_ok=True)
    lines = [f"output_folder={folder}", "autostart_log=1", "log_interval=0", "toggle_hud=Shift_R+F12"]
    # no_display also disables logging in MangoHud, so the hidden overlay is drawn fully transparent
    lines += (["fps", "frametime", "frame_timing", "gpu_stats", "gpu_temp", "cpu_stats", "cpu_temp", "vram", "ram"]
              if settings()["overlay"] else ["alpha=0", "background_alpha=0"])
    path = CONFS / f"{gid}.conf"
    path.write_text("\n".join(lines) + "\n")
    return path


def parse_log(path):
    fts, temps, powers, series = [], [], [], []
    with open(path, errors="replace", newline="") as f:
        next(f, None), next(f, None)
        bucket, bucket_s = [], -1
        for r in csv.DictReader(f):
            try:
                ft, t = float(r["frametime"]), int(r["elapsed"]) / 1e9
            except (TypeError, ValueError, KeyError):
                continue    # last line can be cut short when a game is killed
            if not 0 < ft < 10000:
                continue
            fts.append(ft)
            try:
                if float(r["gpu_temp"]) > 0:
                    temps.append(float(r["gpu_temp"])), powers.append(float(r["gpu_power"]))
            except (TypeError, ValueError):
                pass
            if int(t) != bucket_s:
                if bucket:
                    series.append(1000 * len(bucket) / sum(bucket))
                bucket, bucket_s = [], int(t)
            bucket.append(ft)
        if bucket:
            series.append(1000 * len(bucket) / sum(bucket))
    secs = sum(fts) / 1000
    if secs < 20:
        return None
    slow = sorted(fts, reverse=True)

    def low(share):
        worst = slow[:max(1, int(len(slow) * share))]
        return 1000 * len(worst) / sum(worst)
    step = max(1, len(series) // 300)
    series = [round(sum(series[i:i + step]) / len(series[i:i + step]), 1) for i in range(0, len(series), step)]
    mean = lambda v: sum(v) / len(v) if v else None
    return secs, 1000 * len(fts) / sum(fts), low(.01), low(.001), mean(temps), mean(powers), series


def ingest_logs():
    with _lock:
        c = db()
        for f in LOGS.glob("*/*.csv"):
            try:
                if time.time() - f.stat().st_mtime < 20:    # still being written
                    continue
                if not f.name.endswith("_summary.csv"):
                    m = re.search(r"(\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d)\.csv$", f.name)
                    start = time.mktime(time.strptime(m.group(1), "%Y-%m-%d_%H-%M-%S")) if m else f.stat().st_mtime
                    row = parse_log(f)
                    if row:
                        c.execute("insert or ignore into fps(gid,start,secs,avg,low1,low01,gpu_temp,gpu_power,series) "
                                  "values(?,?,?,?,?,?,?,?,?)", (f.parent.name, start, *row[:6], json.dumps(row[6])))
                        c.commit()
                f.unlink()    # raw logs are large; the results are stored in history.db
            except (OSError, ValueError) as e:
                print(f"redline: log {f.name}: {e}")
        c.close()


def sessions(gid):
    c = db()
    rows = c.execute("select id,start,secs,avg,low1,low01,gpu_temp,gpu_power,series from fps "
                     "where gid=? order by start desc limit 30", (gid,)).fetchall()
    c.close()
    keys = ("id", "start", "secs", "avg", "low1", "low01", "gpu_temp", "gpu_power")
    return {"sessions": [{**dict(zip(keys, r)), "series": json.loads(r[8])} for r in rows],
            "launch_option": f"MANGOHUD=1 MANGOHUD_CONFIGFILE={write_conf(gid)} %command%" if re.fullmatch(r"[a-z]+-[a-z0-9]+", gid) else ""}


def delete_session(sid):
    c = db()
    c.execute("delete from fps where id=?", (int(sid),))
    c.commit()
    c.close()
    return True


def launch(gid):
    g = lookup(gid)
    env, note = clean_env(), ""
    if settings()["record"]:
        env.update(MANGOHUD="1", MANGOHUD_CONFIGFILE=str(write_conf(gid)))
        if g["source"].startswith("Steam"):
            note = "Steam games record FPS only after you add the launch option shown on the game's page."
        elif g["source"] == "Lutris" and run(["pgrep", "-f", "bin/lutris"])[0] == 0:
            note = "Lutris was already open, so this session may not record FPS. Close Lutris first next time."
    cwd = g.get("cwd") if g.get("cwd") and os.path.isdir(g["cwd"]) else str(HOME)
    start = time.time()
    p = subprocess.Popen(g["cmd"], env=env, cwd=cwd, start_new_session=True,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def track():
        p.wait()
        secs = time.time() - start
        if g["source"] == "App" and secs > 60:
            c = db()
            c.execute("insert into play(gid,start,secs) values(?,?,?)", (gid, start, secs))
            c.commit()
            c.close()
    threading.Thread(target=track, daemon=True).start()
    return {"name": g["name"], "note": note}


def toggle(kind, gid):
    if kind not in ("favorites", "hidden"):
        raise ValueError("unknown list")
    with _lock:
        items = settings()[kind]
        items = [i for i in items if i != gid] if gid in items else items + [gid]
        return save_settings(**{kind: items})


# ── LACT (GPU control) ───────────────────────────────────────────────────────
def lact(command, args=None):
    msg = {"command": command}
    if args is not None:
        msg["args"] = args
    try:
        s = socket.socket(socket.AF_UNIX)
        s.settimeout(8)
        s.connect("/run/lactd.sock")
    except OSError:
        raise RuntimeError("Can't reach LACT. Start it with: sudo systemctl enable --now lactd")
    with s:
        s.sendall(json.dumps(msg).encode() + b"\n")
        buf = b""
        while not buf.endswith(b"\n"):
            part = s.recv(65536)
            if not part:
                break
            buf += part
    r = json.loads(buf)
    if r["status"] != "ok":
        parts, e = [], r["data"]
        while isinstance(e, dict):
            parts.append(e.get("description", ""))
            e = e.get("source")
        raise RuntimeError(": ".join(p for p in parts if p))
    return r.get("data")


_gpu = None


def gpu_id():
    global _gpu
    if not _gpu:
        devices = lact("list_devices")
        if not devices:
            raise RuntimeError("LACT found no GPU")
        _gpu = next((d for d in devices if d.get("device_type") == "Dedicated"), devices[0])["id"]
    return _gpu


def tuning():
    i = gpu_id()
    st, cfg = lact("device_stats", {"id": i}), lact("get_gpu_config", {"id": i}) or {}
    try:
        table = (lact("device_clocks_info", {"id": i}).get("table") or {})
    except RuntimeError:
        table = {}
    v = table.get("value", {}) if table.get("type") == "nvidia" else {}
    core, mem = v.get("gpu_offsets", {}).get("0"), v.get("mem_offsets", {}).get("0")
    fan = cfg.get("fan_control_settings") or {}
    p = st["power"]
    return {"supported": bool(core), "power": {"value": p["cap_current"], "min": p["cap_min"], "max": p["cap_max"], "default": p["cap_default"]},
            "core": core, "mem": mem, "clock": {"value": cfg.get("max_core_clock"), "range": v.get("gpu_clock_range")},
            "fan": {"enabled": cfg.get("fan_control_enabled", False), "min": round((st["fan"].get("pwm_min") or 0) / 2.55),
                    "curve": fan.get("curve") if fan.get("mode") == "curve" else None},
            "mode": st.get("active_power_mizer_mode"), "modes": st.get("supported_power_mizer_modes") or [],
            "profile": lact("list_profiles", {"include_state": False})["current_profile"]}


def apply_tuning(t):
    """Apply everything as one change. LACT undoes it by itself unless it is confirmed in time."""
    i, now = gpu_id(), tuning()
    cfg = lact("get_gpu_config", {"id": i}) or {}

    def clamp(v, lo, hi):
        return max(lo, min(hi, v))
    cfg["power_cap"] = float(clamp(float(t["power"]), now["power"]["min"], now["power"]["max"]))
    if now["supported"]:
        cfg["gpu_clock_offsets"] = {**(cfg.get("gpu_clock_offsets") or {}), "0": int(clamp(int(t["core"]), now["core"]["min"], now["core"]["max"]))}
        cfg["mem_clock_offsets"] = {**(cfg.get("mem_clock_offsets") or {}), "0": int(clamp(int(t["mem"]), now["mem"]["min"], now["mem"]["max"]))}
        lo, hi = now["clock"]["range"]
        if t.get("clock") and int(t["clock"]) < hi:
            cfg["max_core_clock"] = int(clamp(int(t["clock"]), lo, hi))
            cfg.setdefault("min_core_clock", lo)    # NVIDIA needs both ends of the range
        else:
            cfg.pop("max_core_clock", None)
            cfg.pop("min_core_clock", None)
    if t.get("mode") in now["modes"]:
        cfg["power_mizer_mode"] = t["mode"]
    cfg["fan_control_enabled"] = bool(t["fan"]["enabled"])
    if t["fan"]["enabled"]:
        floor = now["fan"]["min"] / 100
        points = sorted((int(k), clamp(float(v), floor, 1.0)) for k, v in t["fan"]["curve"].items())
        if len(points) < 2 or any(b[1] < a[1] for a, b in zip(points, points[1:])):
            raise ValueError("The fan curve must rise with temperature")
        if points[-1][0] < 80 or points[-1][1] < .7:
            raise ValueError("The fan curve must reach at least 70% by its last point, at 80°C or higher")
        cfg["fan_control_settings"] = {**(cfg.get("fan_control_settings") or {"static_speed": .5, "temperature_key": "GPU", "interval_ms": 500}),
                                       "mode": "curve", "curve": {str(k): v for k, v in points}}
    r = lact("set_gpu_config", {"id": i, "config": cfg})
    return {"seconds": r if isinstance(r, int) else 0}


def confirm_tuning(keep):
    lact("confirm_pending_config", {"command": "confirm" if keep else "revert"})
    return True


def rule_names(rule):
    """Process names in a rule, or None if it is a kind Redline doesn't edit."""
    if not rule:
        return []
    items = rule.get("filter", []) if rule["type"] == "or" else [rule]
    if any(r["type"] != "process" or (r.get("filter") or {}).get("args") for r in items):
        return None
    return [r["filter"]["name"] for r in items]


def profiles():
    p = lact("list_profiles", {"include_state": False})
    code, cpu = run(["powerprofilesctl", "get"])
    _, listing = run(["powerprofilesctl", "list"])
    return {"profiles": [{"name": n, "processes": rule_names(r), "custom": rule_names(r) is None} for n, r in p["profiles"].items()],
            "current": p["current_profile"], "auto": p["auto_switch"], "cpu": cpu if code == 0 else "",
            "cpus": re.findall(r"^[* ]*\s*([\w-]+):$", listing, re.M)}


def create_profile(name):
    name = name.strip()
    if not re.fullmatch(r"[\w .+\-']{1,40}", name):
        raise ValueError("Use 1 to 40 letters, numbers or spaces")
    if name in lact("list_profiles", {"include_state": False})["profiles"]:
        raise ValueError("A profile with that name already exists")
    cur = lact("list_profiles", {"include_state": False})["current_profile"]
    lact("create_profile", {"name": name, "base": {"profile": cur} if cur else "default"})
    return profiles()


def delete_profile(name):
    lact("delete_profile", {"name": name})
    return profiles()


def set_profile(name, auto):
    lact("set_profile", {"name": name or None, "auto_switch": bool(auto)})
    return profiles()


def assign_profile(gid, profile, process):
    """Make LACT switch to `profile` whenever `process` runs."""
    process = process.strip()
    if profile and not process:
        raise ValueError("Enter the game's process name first, such as Game.exe")
    old = settings()["processes"].get(gid) or lookup(gid)["process"]
    state = lact("list_profiles", {"include_state": False})
    if profile and rule_names(state["profiles"].get(profile)) is None:
        raise ValueError("That profile has a custom rule. Edit it in LACT")
    for name, rule in state["profiles"].items():
        have = rule_names(rule)
        if have is None:
            continue
        want = [p for p in have if p not in (old, process)] + ([process] if name == profile else [])
        if want != have:
            items = [{"type": "process", "filter": {"name": p}} for p in want]
            args = {"name": name, "rule": None if not items else items[0] if len(items) == 1 else {"type": "or", "filter": items}}
            if state.get("profile_hooks", {}).get(name):
                args["hooks"] = state["profile_hooks"][name]
            lact("set_profile_rule", args)
    with _lock:
        save_settings(processes={**settings()["processes"], gid: process})
    if profile and not state["auto_switch"]:
        lact("set_profile", {"name": state["current_profile"], "auto_switch": True})
    return profiles()


def set_cpu(profile):
    if profile not in profiles()["cpus"]:
        raise ValueError("Unknown CPU profile")
    if run(["powerprofilesctl", "set", profile])[0] != 0:
        raise RuntimeError("Couldn't change the CPU profile")
    return profiles()


# ── live metrics ─────────────────────────────────────────────────────────────
_cpu_prev = None
_hwmon = {read(p + "/name"): p for p in glob.glob("/sys/class/hwmon/hwmon*")}


def metrics():
    global _cpu_prev
    t = [int(x) for x in read("/proc/stat").splitlines()[0].split()[1:9]]
    idle, total = t[3] + t[4], sum(t)
    load = 0
    if _cpu_prev and total > _cpu_prev[1]:
        load = 100 * (1 - (idle - _cpu_prev[0]) / (total - _cpu_prev[1]))
    _cpu_prev = (idle, total)
    mem = {k: int(v) for k, v in re.findall(r"^(\w+):\s+(\d+)", read("/proc/meminfo"), re.M)}
    freqs = [int(read(f, "0") or 0) for f in glob.glob("/sys/devices/system/cpu/cpu*/cpufreq/scaling_cur_freq")]
    out = {"cpu_load": load, "cpu_clock": max(freqs, default=0) / 1000,
           "ram_used": (mem["MemTotal"] - mem["MemAvailable"]) / 2**20, "ram_total": mem["MemTotal"] / 2**20}
    if "k10temp" in _hwmon:
        out["cpu_temp"] = int(read(_hwmon["k10temp"] + "/temp1_input", "0") or 0) / 1000
    board = next((p for n, p in _hwmon.items() if n.startswith(("it86", "nct6"))), None)
    out["fans"] = [int(read(f"{board}/fan{n}_input", "0") or 0) for n in (1, 2, 3)] if board else []
    try:
        s = lact("device_stats", {"id": gpu_id()})
        out.update(gpu_load=s["busy_percent"], gpu_clock=s["clockspeed"]["gpu_clockspeed"], mem_clock=s["clockspeed"]["vram_clockspeed"],
                   gpu_temp=s["temps"]["GPU"]["current"], hotspot=s["temps"].get("GPU Hotspot", {}).get("current"),
                   vram_temp=s["temps"].get("VRAM", {}).get("current"), gpu_power=s["power"]["current"], power_cap=s["power"]["cap_current"],
                   vram_used=s["vram"]["used"] / 2**30, vram_total=s["vram"]["total"] / 2**30,
                   gpu_volt=s["voltage"].get("gpu"), gpu_fan=round((s["fan"].get("pwm_current") or 0) / 2.55), gpu_rpm=s["fan"].get("speed_current"))
    except (RuntimeError, KeyError, TypeError, OSError) as e:
        out["gpu_error"] = str(e)
    return out


# ── specs, drivers, updates ──────────────────────────────────────────────────
def driver():
    loaded = re.search(r"Kernel Module\D*?(?:for \S+\s+)?(\d+\.\d+(?:\.\d+)?)", read("/proc/driver/nvidia/version"))
    code, pkg = run(["pacman", "-Q", "nvidia-utils"])
    installed = pkg.split()[-1].rsplit("-", 1)[0].split(":")[-1] if code == 0 else ""
    loaded = loaded.group(1) if loaded else ""
    return {"loaded": loaded, "installed": installed, "reboot": bool(loaded and installed and loaded != installed)
            or not os.path.isdir(f"/usr/lib/modules/{platform.release()}")}


def specs():
    dmi = lambda k: read(f"/sys/class/dmi/id/{k}")
    cpuinfo = read("/proc/cpuinfo")
    cpu = re.search(r"model name\s*: (.+)", cpuinfo)
    cores = re.search(r"cpu cores\s*: (\d+)", cpuinfo)
    _, q = run(["nvidia-smi", "--query-gpu=name,vbios_version,memory.total,pcie.link.gen.current,pcie.link.gen.max,pcie.link.gen.gpumax,"
                "pcie.link.width.current,power.max_limit,pci.bus_id", "--format=csv,noheader,nounits"])
    g = [x.strip() for x in q.split(",")] if q.count(",") == 8 else [""] * 9
    bar = 0
    if g[8]:
        for line in read(f"/sys/bus/pci/devices/{g[8][-12:].lower()}/resource").splitlines()[:6]:
            a = [int(x, 16) for x in line.split()]
            bar = max(bar, a[1] - a[0] + 1 if a[1] else 0)
    osr = dict(re.findall(r'^(\w+)="?([^"\n]*)', read("/etc/os-release"), re.M))
    disks, seen = [], set()
    for line in read("/proc/mounts").splitlines():
        dev, mount = line.split()[:2]
        mount = mount.replace("\\040", " ")
        if not dev.startswith("/dev/") or dev in seen or mount.startswith("/boot"):
            continue
        try:
            u = shutil.disk_usage(mount)
        except OSError:
            continue
        seen.add(dev)
        disks.append({"dev": dev[5:], "mount": mount, "used": u.used, "total": u.total, "free": u.free})
    _, plasma = run(["plasmashell", "--version"])
    protons = sorted((p.name for d in (STEAM / "compatibilitytools.d", Path("/usr/share/steam/compatibilitytools.d"))
                      if d.is_dir() for p in d.iterdir()), key=lambda n: [int(x) if x.isdigit() else x for x in re.split(r"(\d+)", n)], reverse=True)
    mem = re.search(r"MemTotal:\s+(\d+)", read("/proc/meminfo"))
    return {"cpu": cpu.group(1) if cpu else "", "cores": int(cores.group(1)) if cores else 0, "threads": os.cpu_count(),
            "board": f"{dmi('board_vendor')} {dmi('board_name')}", "bios": f"{dmi('bios_version')} ({dmi('bios_date')})",
            "ram": round(int(mem.group(1)) / 2**20, 1), "gpu": g[0], "vbios": g[1], "vram": g[2], "pcie": g[3], "pcie_max": g[4],
            "pcie_card": g[5], "pcie_width": g[6], "power_max": g[7], "rebar": bar > 2**28, "bar_gb": bar / 2**30,
            "os": osr.get("PRETTY_NAME", "Linux"), "kernel": platform.release(), "host": "", "desktop": plasma.replace("plasmashell", "KDE Plasma"),
            "session": os.environ.get("XDG_SESSION_TYPE", ""), "disks": disks, "protons": protons, "driver": driver()}


GRAPHICS = re.compile(r"^(lib32-)?(nvidia|mesa|vulkan|libdrm|egl)|^linux-cachyos.*nvidia")


def updates():
    out = {"checked": time.time(), "errors": []}
    out["arch"] = bool(shutil.which("checkupdates"))
    code, text = run(["checkupdates"], 120) if out["arch"] else (2, "")
    if code not in (0, 2):
        out["errors"].append("system packages")
    pkg = lambda text: [{"name": m[0], "old": m[1], "new": m[2], "graphics": bool(GRAPHICS.match(m[0]))}
                        for m in re.findall(r"^(\S+) (\S+) -> (\S+)", text, re.M)]
    out["system"] = pkg(text)
    code, text = run(["paru", "-Qua"], 90) if shutil.which("paru") else (1, "")
    if code is None:
        out["errors"].append("AUR")
    out["aur"] = pkg(text)
    code, text = run(["flatpak", "remote-ls", "--updates", "--columns=application,version"], 90)
    if code != 0:
        out["errors"].append("Flatpak")
    out["flatpak"] = [{"name": l.split("\t")[0], "old": "", "new": (l.split("\t") + [""])[1]} for l in text.splitlines() if l.strip()]
    return out


UPDATE_COMMANDS = {"system": "sudo pacman -Syu", "aur": "paru -Sua", "flatpak": "flatpak update"}


def run_update(kind):
    """Open the update in a terminal, where the user reviews it and types their own password."""
    cmd = UPDATE_COMMANDS[kind]
    term = ["konsole", "-e"] if shutil.which("konsole") else ["kitty"]
    subprocess.Popen([*term, "bash", "-c", f"echo '$ {cmd}'; {cmd}; echo; read -rp 'Finished. Press Enter to close.'"], start_new_session=True, env=clean_env())
    return True


def open_tool(name):
    tools = {"lact": ["lact", "gui"], "goverlay": ["goverlay"], "protonup": ["protonup-qt"], "coolercontrol": ["coolercontrol"],
             "lutris": ["lutris"], "steam": ["steam"], "nvidia": ["nvidia-settings"]}
    if not shutil.which(tools[name][0]):
        raise RuntimeError(f"{tools[name][0]} isn't installed")
    subprocess.Popen(tools[name], env=clean_env(), start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return True


API = {f.__name__: f for f in (settings, games, sessions, delete_session, launch, toggle, tuning, apply_tuning, confirm_tuning,
                               profiles, create_profile, delete_profile, set_profile, assign_profile, set_cpu, metrics, specs, updates,
                               run_update, open_tool)}
API["save_settings"] = lambda changes: save_settings(**changes)    # the page sends one object
