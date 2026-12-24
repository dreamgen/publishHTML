# -*- coding: utf-8 -*-
"""雲端活動照片：連結碼、下載、合併、影片、排除、自動檢查、收集素材總覽（不需要網路）。"""
import hashlib
import io
import json
import shutil
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "mv_studio"), str(ROOT)]
from PIL import Image  # noqa: E402
from lib import cloud_sync as C, jobs, materials as M, photos as P, render, store, videos as V  # noqa: E402

N = 0


def ok(c, name, extra=""):
    global N
    assert c, f"{name} {extra}"
    N += 1


def raises(fn, text, name):
    try:
        fn()
    except (C.SyncError, ValueError) as e:
        return ok(text in str(e), name, e)
    ok(False, name + "：沒有擋下")


TMP = Path(tempfile.mkdtemp())
store.PROJECTS_DIR, store.INDEX_FILE = TMP / "projects", TMP / "projects" / "index.json"   # 不碰使用者真正的專案
KEY, EV = "k" * 32, "ev_ABCDEFGHIJKL"
FILES, STATE = {}, {"excluded": [], "key": KEY, "event": {}, "hook": None, "gets": 0}


def add(color, ext="jpg", data=None, **kw):
    if data is None:
        b = io.BytesIO()
        Image.new("RGB", (64, 48), color).save(b, "JPEG")
        data = b.getvalue()
    h = hashlib.sha256(data).hexdigest()
    FILES[h] = (data, {"hash": h, "ext": ext, "size": len(data), "uploader": "小明", "device": "", "groups": ["第一小隊"],
                       "segment": "auto", "exif_time": "2026-12-20T09:10:00", "uploaded_at": "", **kw})
    return h


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        if self.headers.get("Authorization") != f"Bearer {STATE['key']}":
            self.send_response(401); self.end_headers(); return
        if "/manifest" in self.path:
            body = json.dumps({
                "event": {"id": EV, "name": "歲末感恩", "date": "2026-12-20", **STATE["event"]},
                "segments": [{"name": "報到", "start": "09:00", "end": "10:00"}, {"name": "感恩分享", "start": "10:00", "end": "11:00"}],
                "groups": ["第一小隊"], "shots": [{"segment": "報到", "target": 2}, {"segment": "感恩分享", "target": 5}],
                "excluded": STATE["excluded"], "photos": [m for _, m in FILES.values()], "cursor": None}).encode()
        else:
            STATE["gets"] += 1
            if STATE["hook"]:
                STATE["hook"]()
            body = FILES[self.path.rsplit("/", 1)[1]][0]
        self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)


srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f"http://127.0.0.1:{srv.server_port}/api/sync/{EV}"
CODE = f"{URL}#k={KEY}"
W = f"https://x.example.dev/api/sync/{EV}"

# ── 連結碼 ──
ok(C.parse_link_code(f"  {W}#k={KEY}\n") == (W, EV, KEY), "連結碼")
ok(C.parse_link_code(f"{W}\n{KEY}")[2] == KEY, "兩段式：換行")
ok(C.parse_link_code(f"照片同步網址：{W}\n同步金鑰：{KEY}（請只存在專案設定裡）")[2] == KEY, "整份提示詞")
raises(lambda: C.parse_link_code(""), "還沒貼上", "空白")
raises(lambda: C.parse_link_code(W), "少了後半段", "少金鑰")
raises(lambda: C.parse_link_code(f"https://x.dev/admin#e={EV}&k={KEY}"), "管理連結", "貼成管理連結")
raises(lambda: C.parse_link_code("你好"), "看不懂", "亂貼")
raises(lambda: C.parse_link_code(CODE.replace("127.0.0.1", "10.0.0.9")), "https", "不加密的網址")

# ── 連結與下載 ──
pid = store.create_project("測試")["id"]
a = add("red"); b = add("green", exif_time="2026-12-20T10:30:00")
C.link(pid, CODE)
pj = store.get_project(pid)
ok([t["name"] for t in pj["themes"]] == ["報到", "感恩分享"] and pj["cloud"]["key"] == KEY, "連結帶入環節")
r = C.sync_once(pid, log=lambda *_: None)
ok((r["added"], r["skipped"], r["failed"]) == (2, 0, 0) and r["by_segment"] == {"報到": 1, "感恩分享": 1}, "下載兩張", r)
g = C.progress_view(pid, store.get_project(pid))
ok(g["rows"] == [{"name": "報到", "got": 1, "need": 2}, {"name": "感恩分享", "got": 1, "need": 5}] and "key" not in json.dumps(g) and KEY not in json.dumps(g), "進度，且不含金鑰", g)
r = C.sync_once(pid, log=lambda *_: None)
ok(r["added"] == 0 and r["skipped"] == 2 and STATE["gets"] == 2, "沒有新照片不重抓")

# ── 下載期間使用者改了清單，不能被蓋掉 ──
cat = store.catalog_file(pid)
first = P.load_catalog(cat)["photos"][0]["filename"]
add("blue")
STATE["hook"] = lambda: P.update_photo(cat, first, {"theme": "感恩分享", "description": "我改的"}, ["報到", "感恩分享"])
C.sync_once(pid, log=lambda *_: None); STATE["hook"] = None
e = {p["filename"]: p for p in P.load_catalog(cat)["photos"]}
ok(len(e) == 3 and e[first]["description"] == "我改的" and e[first]["theme"] == "感恩分享", "同時編輯不互相蓋掉")
hits = []


def hammer(i):
    for _ in range(15):
        P.update_photo(cat, sorted(e)[i], {"description": str(i)}, []); hits.append(1)


ts = [threading.Thread(target=hammer, args=(i,)) for i in range(3)]
[t.start() for t in ts]; [t.join() for t in ts]
ok(sorted(p["description"] for p in P.load_catalog(cat)["photos"]) == ["0", "1", "2"] and len(hits) == 45, "三個人同時改")

# ── 主辦者排除 ──
STATE["excluded"] = [a]
r = C.sync_once(pid, log=lambda *_: None)
ok(r["excluded"] == 1 and all(p["cloud_hash"] != a for p in P.load_catalog(cat)["photos"]) and list((store.project_dir(pid) / "photos" / "_excluded").iterdir()), "排除的照片移走")

# ── 影片 ──
if shutil.which("ffmpeg"):
    mp4 = TMP / "v.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=red:s=64x48:d=1", "-pix_fmt", "yuv420p", str(mp4)], check=True)
    v = add("", ext="mp4", data=mp4.read_bytes(), media="video")
    r = C.sync_once(pid, log=lambda *_: None)
    clips = V.load_catalog(store.project_dir(pid) / "clip_catalog.json")["videos"]
    ok(r["videos"] == 1 and len(clips) == 1 and clips[0]["cloud_hash"] == v and clips[0]["protagonists"] == ["第一小隊"], "影片登記到影片清單", r)
    ok(not any(p["filename"].endswith(".mp4") for p in P.load_catalog(cat)["photos"]), "影片不混進照片清單")
    n = STATE["gets"]; r = C.sync_once(pid, log=lambda *_: None)
    ok(r["videos"] == 0 and STATE["gets"] == n, "影片不重抓")
    STATE["excluded"].append(v); C.sync_once(pid, log=lambda *_: None)
    ok(not V.load_catalog(store.project_dir(pid) / "clip_catalog.json")["videos"], "排除影片")

# ── 使用者自己的資料夾：不放檔案、可以加很多個、同名會回報 ──
mine, more = TMP / "我的照片", TMP / "更多"
for d in (mine, more):
    d.mkdir()
    Image.new("RGB", (40, 30), "white").save(d / "IMG_1.jpg")
Image.new("RGB", (40, 30), "black").save(more / "IMG_2.jpg")
p2 = store.create_project("自己的資料夾")["id"]
r = M.add_folder(p2, store.get_project(p2), str(mine))
ok(r["added"] == 1 and store.get_project(p2)["photos_dir"] == str(mine.resolve()), "第一個資料夾")
C.link(p2, CODE); C.sync_once(p2, log=lambda *_: None)
ok([f.name for f in mine.iterdir()] == ["IMG_1.jpg"], "不往使用者的資料夾放檔案", list(mine.iterdir()))
r = M.add_folder(p2, store.get_project(p2), str(more))
ok(r["added"] == 1 and r["same_count"] == 1 and store.get_project(p2)["extra_photo_dirs"] == [str(more.resolve())], "第二個資料夾，同名回報", r)
ok(M.add_folder(p2, store.get_project(p2), str(more))["again"], "重複加入")
o = M.overview(p2, store.get_project(p2))
ok(o["photos"]["counts"] == {"cloud": 2, "folder": 2, "album": 0, "wifi": 0} and len(o["photos"]["folders"]) == 2 and not o["music"]["ok"] and o["lyrics"]["state"] == "none", "收集素材總覽", o["photos"])
paths = P.paths_by_name(store.catalog_file(p2))
ok(Path(paths["IMG_2.jpg"]).parent == more.resolve() and len(paths) == 4, "輸出時找得到每個資料夾的照片")
(TMP / "空的" / "子資料夾").mkdir(parents=True)
raises(lambda: M.add_folder(p2, store.get_project(p2), str(TMP / "空的")), "子資料夾", "空資料夾")
raises(lambda: M.add_folder(p2, store.get_project(p2), "/沒有/這裡"), "找不到", "不存在")
if shutil.which("ffmpeg"):
    class Ctx:
        def log(self, *_): pass
        def progress(self, *a): pass
        def set_result(self, *_): pass
        def is_cancelled(self): return False
    wav = TMP / "a.wav"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "sine=d=2", str(wav)], check=True)
    logs = []
    c = Ctx(); c.log = logs.append
    render.render_project(mine, TMP / "x.srt", wav, TMP / "o.mp4", [{"filename": "IMG_1.jpg", "duration": 1.0}, {"filename": "IMG_2.jpg", "duration": 1.0}], [], c, paths=paths)
    ok((TMP / "o.mp4").exists() and not any("找不到照片" in x for x in logs), "跨資料夾輸出影片", logs)

# ── 自動檢查 ──
now = 1_800_000_000
iso = lambda t: C.datetime.fromtimestamp(t, tz=C.timezone.utc).isoformat()  # noqa: E731
base = {"auto": True, "linked_at": iso(now - 86400), "last_sync_at": iso(now - 400)}
ok(C.auto_due(base, now), "該檢查")
ok(not C.auto_due({**base, "last_sync_at": iso(now - 60)}, now), "剛檢查過")
ok(not C.auto_due({**base, "auto": False}, now) and not C.auto_due({k: v for k, v in base.items() if k != "auto"}, now), "沒開")
ok(not C.auto_due({**base, "closes_at": iso(now - 3 * 86400)}, now) and C.auto_due({**base, "closes_at": iso(now - 86400)}, now), "截止兩天後停")
ok(not C.auto_due({**base, "linked_at": iso(now - 40 * 86400)}, now), "沒有截止時間，30 天後停")
STATE["event"] = {"upload_url": "https://x.dev/u/abc", "closes_at": "2099-01-01T00:00:00+08:00", "is_open": True}
STATE["key"] = "z" * 32
c = store.get_project(pid)["cloud"]; store.update_project(pid, {"cloud": {**c, "auto": True, "last_sync_at": None}})
C.auto_tick({})
ok("重發" in store.get_project(pid)["cloud"]["auto_error"], "金鑰重發就停下來")
STATE["key"] = KEY
C.link(pid, CODE); C.sync_once(pid, log=lambda *_: None)
g = C.progress_view(pid, store.get_project(pid))
ok(g["upload_url"].endswith("/u/abc") and g["is_open"] and not g["auto_error"] and g["auto"], "重新連結後恢復，帶上傳連結", g)
ok(C.start_sync(pid), "背景下載")
jobs._threads[str(store.job_file(pid, "cloud_sync"))].join(10)
ok(C.progress_view(pid, store.get_project(pid))["job"]["status"] == "done", "背景下載完成")
C.unlink(pid)
ok(C.progress_view(pid, store.get_project(pid)) == {"linked": False} and P.load_catalog(cat)["photos"], "中斷連結，照片留著")
srv.shutdown()
shutil.rmtree(TMP, ignore_errors=True)
print(f"test_cloud：{N} 項通過")
