#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
lib/cloud_sync.py
=================
雲端收照片服務的本地端同步（只用標準函式庫 urllib）。
合約見雲端專案的 API.md §5.5：
  GET  {sync_url}/manifest?cursor=   分頁取得活動設定與照片清單
  GET  {sync_url}/photo/{hash}       下載單張照片
  POST {sync_url}/requirements       回寫各主題需要的張數

專案的 project.json 內以 `cloud` 欄位保存 {url, event_id, key, linked_at, last_sync_at}。
"""

import json
import os
import re
import shutil
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone, timedelta
from pathlib import Path

from . import store, photos as photos_lib

USER_AGENT = "MVStudio-mvctl/1.0"   # 部分 CDN 會擋掉預設的 Python-urllib 識別字串
RETRIES = 3
TIMEOUT = 40
VIDEO_EXTS = {".mp4", ".mov", ".webm", ".3gp", ".m4v"}
_SYNC_URL_RE = re.compile(r"^(https?://[^/\s]+)/api/sync/(ev_[A-Za-z0-9_-]{12})$")


class SyncError(Exception):
    """同步過程的一般錯誤（訊息可直接顯示給使用者）。"""


class SyncAuthError(SyncError):
    """同步金鑰錯誤（HTTP 401）。"""


def _now_tw() -> str:
    return datetime.now(tz=timezone(timedelta(hours=8))).isoformat(timespec="seconds")


# ───────────────────────────────────────────────────────────────
# 網址解析與 HTTP
# ───────────────────────────────────────────────────────────────

def parse_sync_url(raw: str) -> tuple[str, str]:
    """
    把使用者貼上的同步網址正規化成 (sync_url, event_id)。
    容許：前後空白／引號、結尾斜線、多貼了 /manifest、帶 query 或 #片段。
    """
    s = (raw or "").strip().strip("\"'<>").strip()
    s = s.split("#", 1)[0].split("?", 1)[0].rstrip("/")
    if s.endswith("/manifest"):
        s = s[: -len("/manifest")].rstrip("/")
    m = _SYNC_URL_RE.match(s)
    if not m:
        raise SyncError("同步網址格式不正確，應為 https://<主機>/api/sync/ev_xxxxxxxxxxxx（請從雲端管理頁整段複製）")
    return s, m.group(2)


CODE_HELP = "請到活動管理頁的「MV 交件」，按「複製連結碼」後整段貼上"


def parse_link_code(raw: str) -> tuple[str, str, str]:
    """
    解析連結碼 https://<主機>/api/sync/ev_xxx#k=<金鑰>，回傳 (sync_url, event_id, key)。
    也接受舊的兩段式（網址與金鑰一起貼上），或直接貼整份製作提示詞。
    """
    s = str(raw or "").strip()
    if not s:
        raise SyncError(f"還沒貼上連結碼。{CODE_HELP}")
    m = re.search(r"https?://[^/\s\"'<>]+/api/sync/ev_[A-Za-z0-9_-]{12}", s)
    if not m:
        if re.search(r"/admin#|/u/|[?&#]e=ev_", s):
            raise SyncError(f"這是管理連結或上傳連結，不是連結碼。{CODE_HELP}")
        raise SyncError(f"看不懂這段連結碼。{CODE_HELP}")
    url, event_id = parse_sync_url(m[0])
    host = urllib.parse.urlsplit(url)
    if host.scheme != "https" and host.hostname not in ("localhost", "127.0.0.1"):
        raise SyncError("連結碼的網址要以 https:// 開頭")
    rest = s[m.end():]
    k = re.search(r"#k=([A-Za-z0-9_-]{20,64})(?![A-Za-z0-9_-])", rest) \
        or re.search(r"(?:同步金鑰|金鑰|key)\s*[：:=]?\s*([A-Za-z0-9_-]{20,64})(?![A-Za-z0-9_-])", rest, re.I) \
        or re.match(r"[\s,，]+([A-Za-z0-9_-]{20,64})\s*$", rest)
    if not k:
        raise SyncError(f"連結碼不完整，少了後半段的金鑰。{CODE_HELP}")
    return url, event_id, k[1]


def _request(url: str, key: str, method: str = "GET", body: dict | None = None,
             sink: Path | None = None, expect_size: int = 0):
    """
    發出一次請求，網路錯誤與 5xx 重試 RETRIES 次（逐次等待 1、2 秒）。
    sink 有值時把回應串流寫到該檔案（.part 流程由呼叫端處理），否則回傳解析後的 JSON。
    """
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Authorization": f"Bearer {key}", "User-Agent": USER_AGENT, "Accept": "*/*"}
    if data is not None:
        headers["Content-Type"] = "application/json; charset=utf-8"
    last_err = None
    for attempt in range(1, RETRIES + 1):
        try:
            req = urllib.request.Request(url, data=data, headers=headers, method=method)
            with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
                if sink is not None:
                    got = 0
                    with open(sink, "wb") as f:
                        while True:
                            chunk = resp.read(64 * 1024)
                            if not chunk:
                                break
                            f.write(chunk)
                            got += len(chunk)
                    if expect_size and got != expect_size:
                        raise OSError(f"大小不符（收到 {got}，預期 {expect_size}）")
                    return got
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 401:
                raise SyncAuthError("同步金鑰不正確或已被主辦者重發") from None
            if e.code < 500:   # 4xx 重試也不會好，直接回報
                msg = ""
                try:
                    msg = json.loads(e.read().decode("utf-8")).get("message", "")
                except Exception:
                    pass
                err = SyncError(f"雲端回應 HTTP {e.code}" + (f"：{msg}" if msg else ""))
                err.status = e.code
                raise err from None
            last_err = e
        except (urllib.error.URLError, OSError, TimeoutError, ValueError) as e:
            last_err = e
        if attempt < RETRIES:
            time.sleep(attempt)
    raise SyncError(f"網路錯誤（已重試 {RETRIES} 次）：{last_err}")


def fetch_manifest_page(cloud: dict, cursor: str | None = None) -> dict:
    url = cloud["url"].rstrip("/") + "/manifest"
    if cursor:
        url += "?" + urllib.parse.urlencode({"cursor": cursor})
    return _request(url, cloud["key"])


def fetch_manifest(cloud: dict) -> dict:
    """走完所有分頁，回傳合併後的 manifest（event/segments/groups/shots 取第一頁，excluded 取聯集）。"""
    first = fetch_manifest_page(cloud)
    out = {k: first.get(k) for k in ("event", "segments", "groups", "shots", "rotations", "tag_sets", "group_rule", "auto_rules", "free_tags")}
    excluded = list(first.get("excluded") or [])
    photos = list(first.get("photos") or [])
    cursor = first.get("cursor")
    seen_cursors = set()
    while cursor and cursor not in seen_cursors:   # 防止伺服器回傳重複 cursor 造成無窮迴圈
        seen_cursors.add(cursor)
        page = fetch_manifest_page(cloud, cursor)
        photos.extend(page.get("photos") or [])
        for h in page.get("excluded") or []:
            if h not in excluded:
                excluded.append(h)
        cursor = page.get("cursor")
    out["excluded"] = excluded
    out["photos"] = photos
    return out


# ───────────────────────────────────────────────────────────────
# 環節判斷（合約 §3 segment_of）
# ───────────────────────────────────────────────────────────────

def _to_min(hm: str) -> int:
    return int(hm[:2]) * 60 + int(hm[3:5])


def rotation_segment_of(photo: dict, rotations: list[dict]):
    """輪站課程（與雲端 rotation.js 一致）：拍攝時間在某輪站區塊的第幾段（換站時間算前一段），再依小隊查輪站表。
    回傳 ("none", None) 不在輪站時段；("hit", 環節名稱)；("bye", 自由活動或 None)；("unknown", None) 判斷不了。"""
    t = photo.get("exif_time") or ""
    if len(t) < 16 or not rotations:
        return ("none", None)
    m, day = _to_min(t[11:16]), t[:10]
    for rot in rotations:
        slots = rot.get("slots") or []
        slot = None
        for i in range(len(slots) - 1, -1, -1):
            sl = slots[i]
            d = sl.get("date") or rot.get("date")
            if d and d != day:
                continue
            # 同一天的下一段開始前都算這一段（換站時間）；當天最後一段到它的結束時間（跨日輪站每段各有日期）
            nxt = slots[i + 1] if i + 1 < len(slots) and slots[i + 1].get("day") == sl.get("day") else None
            until = _to_min(nxt["start"]) if nxt else _to_min(sl["end"])
            if _to_min(sl["start"]) <= m < until:
                slot = i
                break
        if slot is None:
            continue
        results = {row["cells"][slot] for row in rot.get("rows") or [] if row.get("group") in (photo.get("groups") or [])}
        if len(results) != 1:
            return ("unknown", None)
        c = results.pop()
        if c == -1:
            return ("bye", rot.get("free_segment"))
        return ("hit", rot["stations"][c]["segment"])
    return ("none", None)


def segment_of(photo: dict, segments: list[dict], rotations: list[dict] | None = None) -> str | None:
    """手動選的環節（且仍存在）優先；否則用 exif_time 的 HH:MM 落在 [start,end) 的環節。
    多日活動（環節帶 date）時拍攝日期也要相同；沒有日期而多天同時段 → 無法判斷，回 None。與雲端 segmentOf 一致。"""
    names = {s.get("name") for s in segments}
    seg = photo.get("segment")
    if seg and seg != "auto" and seg in names:
        return seg
    kind, name = rotation_segment_of(photo, rotations or [])
    if kind == "hit" or (kind == "bye" and name):
        return name
    if kind == "bye":
        return None
    t = photo.get("exif_time") or ""
    m = re.search(r"T(\d{2}:\d{2})", t)
    if not m:
        return None
    hm = m.group(1)
    hits = [s for s in segments if not s.get("kind") and s.get("start", "") <= hm < s.get("end", "")]
    if not hits:
        return None
    if any(s.get("date") for s in hits):
        day = t[:10]
        return next((s["name"] for s in hits if s.get("date") == day), None)
    if len({s.get("day") for s in hits}) > 1:
        return None
    return hits[0]["name"]


def segments_to_schedule_text(segments: list[dict]) -> str:
    """還原成流程表文字；多日活動在每天前加日期標題（有日期寫 M/D，否則寫「第N天」）。"""
    lines, last_day = [], object()
    for s in segments:
        day = s.get("day")
        if day and day != last_day:
            d = s.get("date")
            lines.append(f"{int(d[5:7])}/{int(d[8:10])}" if d else f"第{day}天")
        last_day = day
        lines.append(f"{s['start']}-{s['end']} {s.get('title') or s['name'] if day else s['name']}")
    return "\n".join(lines)


# ───────────────────────────────────────────────────────────────
# link
# ───────────────────────────────────────────────────────────────

def _shots(manifest: dict) -> list[dict]:
    segments = manifest.get("segments") or []
    return [{
        **sh, "theme": sh.get("segment", ""), "title": sh.get("segment", ""),
        "time_range": next((f"{s['start']}-{s['end']}" for s in segments if s["name"] == sh.get("segment")), ""),
        "target_photos": sh.get("target", 0),
    } for sh in (manifest.get("shots") or [])]


def apply_manifest_to_project(pid: str, proj: dict, manifest: dict) -> dict:
    """把雲端活動資訊寫入專案（event_info、themes）。回傳更新後的專案。"""
    from . import event_prep
    ev = event_prep.ensure_event_info(proj)
    info = manifest.get("event") or {}
    segments = manifest.get("segments") or []
    ev["event_name"] = info.get("name") or ev.get("event_name", "")
    ev["event_date"] = info.get("date") or ""
    ev["event_end_date"] = info.get("end_date") or ""
    ev["event_location"] = info.get("location") or ""
    ev["organizer"] = info.get("organizer") or ""
    plain = [s for s in segments if not s.get("kind")]   # 輪站關卡不寫進流程表文字與時段表（依小隊判斷）
    ev["schedule_text"] = segments_to_schedule_text(plain)
    ev["rotations"] = manifest.get("rotations") or []
    ev["schedule_slots"] = [{
        "time_start": s["start"], "time_end": s["end"], "time_range": f"{s['start']}-{s['end']}",
        "title": s.get("title") or s["name"], "theme": s["name"], "keywords": [],
        "day": s.get("day"), "date": s.get("date"),
    } for s in plain]
    ev["expected_groups"] = list(manifest.get("groups") or [])
    # 保留雲端欄位（segment/target/source），同時補上本地既有格式（theme/title/target_photos）以相容舊畫面
    ev["shot_checklist"] = _shots(manifest)

    patch = {"event_info": ev}
    if not proj.get("themes") and segments:
        # 被當成輪站時段的流程環節（rotation_slot）只是收容判斷不了的照片，主題改由各關卡負責
        patch["themes"] = [{"name": s["name"], "keywords": []} for s in segments if not s.get("rotation_slot")]
    if not proj.get("photos_dir"):
        patch["photos_dir"] = str(store.project_dir(pid) / "photos")
    Path(patch.get("photos_dir") or proj["photos_dir"]).mkdir(parents=True, exist_ok=True)
    return store.update_project(pid, patch)


def is_own_dir(pid: str, d) -> bool:
    """照片資料夾在專案裡面＝MV Studio 自己的；在外面＝使用者的，不往裡面放檔案。"""
    try:
        Path(d).resolve().relative_to(store.project_dir(pid).resolve())
        return True
    except ValueError:
        return False


def cloud_dir(pid: str, proj: dict) -> Path:
    """雲端照片放哪裡：照片資料夾是使用者自己的，就改放專案內的 photos/，不動到他的資料夾。"""
    d = proj.get("photos_dir")
    return Path(d) if d and is_own_dir(pid, d) else store.project_dir(pid) / "photos"


def link(pid: str, raw_url: str, key: str = "") -> dict:
    """驗證並保存雲端連結，把活動資訊寫入專案。raw_url 可以是連結碼，或同步網址（另外給 key）。"""
    if (key or "").strip():
        url, event_id = parse_sync_url(raw_url)
        key = key.strip()
    else:
        url, event_id, key = parse_link_code(raw_url)
    cloud = {"url": url, "event_id": event_id, "key": key}
    first = fetch_manifest_page(cloud)           # 401 會在這裡丟 SyncAuthError
    proj = store.get_project(pid)
    old = proj.get("cloud") or {}
    keep = {k: old[k] for k in ("last_sync_at", "auto") if k in old} if old.get("event_id") == event_id else {}
    proj = store.update_project(pid, {"cloud": {**cloud, **keep, **_event_state(first), "linked_at": _now_tw()}})
    proj = apply_manifest_to_project(pid, proj, first)

    cards_error = None
    if is_own_dir(pid, proj["photos_dir"]):
        try:   # 片頭片尾失敗不影響連結；使用者自己的資料夾不放檔案進去
            from . import event_prep
            ev = event_prep.ensure_event_info(proj)
            event_prep.generate_event_cards(Path(proj["photos_dir"]), ev, proj)
        except Exception as e:
            cards_error = str(e)
    return {"proj": store.get_project(pid), "first": first, "cards_error": cards_error}


def unlink(pid: str):
    """中斷連結：只移除網址與金鑰，已下載的照片和活動資訊都留著。"""
    store.update_project(pid, {"cloud": None})


def _event_state(manifest: dict) -> dict:
    """收照片的狀態與上傳連結（舊版雲端沒有這些欄位時不寫）。"""
    ev = manifest.get("event") or {}
    return {k: ev.get(k) for k in ("upload_url", "closes_at", "is_open", "delete_at") if k in ev}


# ───────────────────────────────────────────────────────────────
# sync
# ───────────────────────────────────────────────────────────────

def _safe(s: str, n: int) -> str:
    """只保留字母數字（含中日韓文字）、底線與連字號，避免非法檔名字元。"""
    return re.sub(r"[^\w\-]", "", s or "", flags=re.UNICODE)[:n]


def local_filename(ph: dict) -> str:
    who = _safe(ph.get("device"), 6) or _safe(ph.get("uploader"), 6) or "cloud"
    ext = re.sub(r"[^a-z0-9]", "", (ph.get("ext") or "jpg").lower()) or "jpg"
    return f"{who}_{ph['hash'][:10]}.{ext}"


def _download(cloud: dict, ph: dict, dest: Path):
    part = dest.with_name(dest.name + ".part")
    url = cloud["url"].rstrip("/") + "/photo/" + ph["hash"]
    expect = int(ph.get("size") or 0)
    try:
        _request(url, cloud["key"], sink=part, expect_size=expect)
        os.replace(part, dest)
    finally:
        if part.exists():
            try:
                part.unlink()
            except OSError:
                pass


def _build_entry(ph: dict, dest: Path, hint: str | None, batch_id: int) -> dict:
    exif_time = ph.get("exif_time") or None   # 與 photos.get_exif_time 相同格式：YYYY-MM-DDTHH:MM:SS（活動當地時間）
    dims = photos_lib.get_image_dims(dest)
    w, h = ph.get("w") or (dims[0] if dims else None), ph.get("h") or (dims[1] if dims else None)
    fx, fy = photos_lib.estimate_photo_focus(dest)
    return {
        "filename": dest.name,
        "abs_path": str(dest.resolve()),
        "exif_time": exif_time,
        "time_src": ph.get("time_src") or ("exif" if exif_time else None),
        "file_mtime": photos_lib.get_file_mtime(dest),
        "dims": [w, h] if w and h else (list(dims) if dims else None),
        "width": w, "height": h,
        "size_kb": round(dest.stat().st_size / 1024, 1),
        "batch_id": batch_id,
        "is_slide": False,
        "theme": None,
        "theme_hint": hint,
        "description": "",
        "quality_score": None,
        "fit_scores": {},
        "focus_x": fx,
        "focus_y": fy,
        "protagonists": photos_lib.normalize_protagonists(ph.get("groups")),
        "cloud_groups": photos_lib.normalize_protagonists(ph.get("groups")),   # 上傳者標的小隊；視覺分析匯入時會保留
        "analyzed": False,
        "auto_tagged": False,
        "source": "cloud",
        "cloud_hash": ph["hash"],
        "uploader": ph.get("uploader") or "",
        "device": ph.get("device") or "",
        **_cloud_extras(ph),
    }


def _clean_tags(raw) -> dict:
    """雲端的集合式標籤 { 集合名稱: [值名稱] }（主辦者補標 > 上傳者 > 連動推論）；格式不對就丟掉。"""
    out = {}
    if isinstance(raw, dict):
        for k, v in raw.items():
            if isinstance(k, str) and isinstance(v, list):
                vals = [str(x)[:20] for x in v if isinstance(x, str) and x.strip()]
                if vals:
                    out[k[:20]] = vals[:20]
    return out


def _cloud_extras(ph: dict) -> dict:
    """雲端的上傳者備註、主辦者標的 MV 優先、相簿票數、集合式標籤、一般標籤（舊版雲端沒有這些欄位時給預設值）。"""
    note = str(ph.get("note") or "").strip()
    try:
        votes = max(0, int(ph.get("votes") or 0))
    except (TypeError, ValueError):
        votes = 0
    free = [str(x)[:12] for x in (ph.get("free_tags") or []) if isinstance(x, str) and x.strip()][:6]
    return {"cloud_note": note[:200], "cloud_priority": bool(ph.get("priority")), "cloud_votes": votes,
            "cloud_tags": _clean_tags(ph.get("tags")), "cloud_free_tags": free}


def tags_schema(manifest: dict) -> dict | None:
    """雲端的集合與平衡規則（MV 依同一組比例選片）；舊版雲端沒有時回 None。"""
    if manifest.get("tag_sets") is None and manifest.get("auto_rules") is None:
        return None
    return {
        "tag_sets": manifest.get("tag_sets") or [],
        "group_rule": manifest.get("group_rule") or {},
        "auto_rules": manifest.get("auto_rules") or {},
        "free_tags": manifest.get("free_tags") or [],
        "synced_at": _now_tw(),
    }


def _move_out(path: Path, photos_dir: Path):
    if not path.exists():
        return
    dst_dir = photos_dir / "_excluded"
    dst_dir.mkdir(parents=True, exist_ok=True)
    dst = dst_dir / path.name
    if dst.exists():
        dst = dst_dir / f"{path.stem}_{int(time.time())}{path.suffix}"
    shutil.move(str(path), str(dst))


def _is_video(ph: dict) -> bool:
    return ph.get("media") == "video" or f".{(ph.get('ext') or '').lower()}" in VIDEO_EXTS


def _commit(pid: str, new: list[dict], patches: dict, excluded: set, photos_dir: Path) -> list[str]:
    """把這一批結果併進最新的照片清單（下載期間使用者可能改過清單，不能整份蓋掉）。回傳被移除的檔名。"""
    path, removed = store.catalog_file(pid), []
    with photos_lib.CATALOG_LOCK:
        catalog = photos_lib.load_catalog(path)
        keep, have = [], set()
        for p in catalog["photos"]:
            h = p.get("cloud_hash")
            if h and h in excluded:
                _move_out(Path(p.get("abs_path") or (photos_dir / p["filename"])), photos_dir)
                removed.append(p["filename"])
                continue
            if h and Path(p["filename"]).suffix.lower() in VIDEO_EXTS:
                continue                    # 舊版把影片當成照片登記：移出照片清單，改由影片清單管理
            if h and h in patches:
                hint, groups, extras = patches[h]
                p["theme_hint"], p["cloud_groups"] = hint, groups
                if not p.get("analyzed"):
                    p["protagonists"] = list(groups)
                p.update(extras)            # 上傳者改了備註、主辦者改了 MV 優先、票數變動都隨雲端更新
            if h:
                have.add(h)
            keep.append(p)
        catalog["photos"] = keep + [e for e in new if e["cloud_hash"] not in have]
        photos_lib.save_catalog(path, catalog)
    return removed


def _sync_videos(pid: str, got: dict, excluded: set, photos_dir: Path) -> list[str]:
    """下載好的影片登記到影片清單（整理素材 → 影片）。got：{檔名: 雲端資料}。"""
    from . import videos as videos_lib
    path, removed = store.project_dir(pid) / "clip_catalog.json", []
    if got:
        videos_lib.scan_videos(photos_dir, path)
    if not path.exists():
        return removed
    with videos_lib._lock:
        data = videos_lib.load_catalog(path)
        keep, dirty = [], False
        for v in data["videos"]:
            ph = got.get(v["filename"])
            if ph and not v.get("cloud_hash"):
                v.update(cloud_hash=ph["hash"], source="cloud", uploader=ph.get("uploader") or "", theme_hint=ph.get("_hint"))
                v["exif_time"] = ph.get("exif_time") or v.get("exif_time")
                v["protagonists"] = v.get("protagonists") or photos_lib.normalize_protagonists(ph.get("groups"))
                dirty = True
            if v.get("cloud_hash") in excluded and not v.get("missing"):
                _move_out(Path(v["abs_path"]), photos_dir)
                removed.append(v["filename"])
                dirty = True
                if not any(c.get("source") == v["filename"] for c in data.get("clips") or []):
                    continue
                v["missing"] = True         # 已經挑過片段：留著紀錄，讓使用者自己換掉
            keep.append(v)
        if dirty:
            data["videos"] = keep
            videos_lib.save_catalog(path, data)
    return removed


_sync_guard = threading.Lock()
_syncing = set()


def sync_once(pid: str, log=print, progress=None, cancelled=lambda: False) -> dict:
    """執行一次同步。回傳統計 dict（added/skipped/excluded/failed/by_segment/by_group）。"""
    with _sync_guard:
        if pid in _syncing:
            raise SyncError("正在下載照片，請稍候")
        _syncing.add(pid)
    try:
        return _sync_once(pid, log, progress, cancelled)
    finally:
        with _sync_guard:
            _syncing.discard(pid)


def _sync_once(pid, log, progress, cancelled) -> dict:
    proj = store.get_project(pid)
    cloud = proj.get("cloud")
    if not cloud:
        raise SyncError(f"專案 {pid} 尚未連結雲端活動")
    manifest = fetch_manifest(cloud)
    segments = manifest.get("segments") or []
    photos_dir = cloud_dir(pid, proj)
    photos_dir.mkdir(parents=True, exist_ok=True)
    catalog = photos_lib.load_catalog(store.catalog_file(pid))
    known = {p["cloud_hash"] for p in catalog["photos"] if p.get("cloud_hash")}
    batch_id = photos_lib.next_batch_id(catalog)

    excluded = set(manifest["excluded"])
    todo = [ph for ph in manifest["photos"] if ph.get("hash") and ph["hash"] not in excluded]
    patches, new, videos, video_new = {}, [], {}, 0
    added = failed = 0
    fresh = []
    for ph in todo:
        hint = segment_of(ph, segments, manifest.get("rotations"))
        ph["_hint"] = hint
        if ph["hash"] in known and not _is_video(ph):
            patches[ph["hash"]] = (hint, photos_lib.normalize_protagonists(ph.get("groups")), _cloud_extras(ph))
        else:
            fresh.append(ph)
    removed = _commit(pid, [], patches, excluded, photos_dir)
    skipped = len(patches)
    need = []
    for ph in fresh:      # 影片每次都會走到這裡：檔案還在就不用再下載
        dest = photos_dir / local_filename(ph)
        ok_size = dest.exists() and (not int(ph.get("size") or 0) or dest.stat().st_size == int(ph["size"]))
        if _is_video(ph) and ok_size:
            videos[dest.name] = ph
            skipped += 1
        else:
            need.append((ph, dest, ok_size))
    for i, (ph, dest, ok_size) in enumerate(need, 1):
        if cancelled():
            break
        if progress:
            progress(i - 1, len(need))
        try:
            if not ok_size:
                _download(cloud, ph, dest)
            if _is_video(ph):
                videos[dest.name] = ph
                video_new += 1
            else:
                new.append(_build_entry(ph, dest, ph["_hint"], batch_id))
        except SyncAuthError:
            _commit(pid, new, {}, set(), photos_dir)
            raise
        except Exception as e:
            failed += 1
            log(f"   ⚠️ 下載失敗 {ph['hash'][:10]}：{e}")
            continue
        added += 1
        if len(new) >= 10:       # 定期存檔，中斷也不會丟進度
            _commit(pid, new, {}, set(), photos_dir)
            new = []
        if added % 20 == 0:
            log(f"   … 已下載 {added} 張（{i}/{len(need)}）")
    if new:
        _commit(pid, new, {}, set(), photos_dir)
    if progress:
        progress(len(need), len(need))
    try:
        removed += _sync_videos(pid, videos, excluded, photos_dir)
    except Exception as e:
        log(f"   ⚠️ 影片登記失敗：{e}")

    now = store.get_project(pid)
    if not now.get("cloud") or now["cloud"].get("event_id") != cloud["event_id"]:
        raise SyncError("下載途中已中斷連結")
    patch = {"cloud": {**now["cloud"], **_event_state(manifest), "last_sync_at": _now_tw(), "failed": failed,
                       "total": len(todo), "auto_error": None}}
    schema = tags_schema(manifest)
    if schema is not None:
        patch["cloud_tags_schema"] = schema   # 照片分配的「依比例選片」用
    patch["event_info"] = {**(now.get("event_info") or {}), "shot_checklist": _shots(manifest)}
    store.update_project(pid, patch)

    by_segment, by_group, by_tag = {}, {}, {}
    for p in photos_lib.load_catalog(store.catalog_file(pid))["photos"]:
        if p.get("source") != "cloud":
            continue
        by_segment[p.get("theme_hint") or "未分類"] = by_segment.get(p.get("theme_hint") or "未分類", 0) + 1
        for g in (p.get("cloud_groups") or ["（未標小隊）"]):
            by_group[g] = by_group.get(g, 0) + 1
        for dim, vals in (p.get("cloud_tags") or {}).items():
            d = by_tag.setdefault(dim, {})
            for v in vals:
                d[v] = d.get(v, 0) + 1
    return {"added": added, "videos": video_new, "skipped": skipped, "excluded": len(removed), "failed": failed,
            "by_segment": by_segment, "by_group": by_group, "by_tag": by_tag, "batch_id": batch_id if added else None,
            "cloud_total": len(todo), "cancelled": bool(cancelled())}


# ───────────────────────────────────────────────────────────────
# 網頁：背景下載、每 5 分鐘自動檢查、收集進度
# ───────────────────────────────────────────────────────────────

AUTO_EVERY = 300          # 秒
AUTO_GRACE = 2 * 86400    # 截止後再檢查兩天（補傳、主辦者排除照片）就停


def start_sync(pid: str) -> bool:
    from . import jobs

    def run(ctx):
        ctx.progress(0, 0, "查詢新照片")
        res = sync_once(pid, log=ctx.log, progress=lambda a, b: ctx.progress(a, b, "下載照片"), cancelled=ctx.is_cancelled)
        ctx.set_result({k: res[k] for k in ("added", "videos", "excluded", "failed", "cloud_total", "cancelled")})
    return jobs.start_job(store.job_file(pid, "cloud_sync"), run)


def _iso_ts(s) -> float | None:
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def auto_due(cloud: dict, now: float) -> bool:
    """現在該不該自動檢查這場活動。"""
    if not cloud or not cloud.get("auto") or cloud.get("auto_error"):
        return False
    end = _iso_ts(cloud.get("closes_at"))
    if end is None:      # 沒有截止時間：連結後 30 天為限
        end = (_iso_ts(cloud.get("linked_at")) or 0) + 30 * 86400
    last = _iso_ts(cloud.get("last_sync_at")) or 0
    return now < end + AUTO_GRACE and now - last >= AUTO_EVERY


def auto_tick(tried: dict):
    """每分鐘呼叫一次。tried：{專案: 上次嘗試時間}，連不上網時也不會一直重試。"""
    now = time.time()
    for entry in store.load_index().get("projects", []):
        pid = entry["id"]
        if entry.get("archived") or now - tried.get(pid, 0) < AUTO_EVERY:
            continue
        try:
            cloud = store.get_project(pid).get("cloud")
            if not auto_due(cloud, now):
                continue
            tried[pid] = now
            sync_once(pid, log=lambda *_: None)
        except SyncAuthError as e:      # 金鑰被重發：停下來，等使用者重新連結
            store.update_project(pid, {"cloud": {**store.get_project(pid)["cloud"], "auto_error": str(e)}})
        except Exception:
            continue


def start_auto_thread():
    def loop():
        tried = {}
        while True:
            time.sleep(60)
            try:
                auto_tick(tried)
            except Exception:
                pass
    threading.Thread(target=loop, daemon=True, name="cloud-auto-sync").start()


def progress_view(pid: str, proj: dict) -> dict:
    """「活動照片收集進度」：每個環節收了幾張、MV 需要幾張。"""
    from . import jobs
    c = proj.get("cloud")
    if not c:
        return {"linked": False}
    ev = proj.get("event_info") or {}
    got, unsorted_n, total = {}, 0, 0
    for p in photos_lib.load_catalog(store.catalog_file(pid))["photos"]:
        if p.get("source") != "cloud":
            continue
        total += 1
        t = p.get("theme") or p.get("theme_hint")
        if t:
            got[t] = got.get(t, 0) + 1
        else:
            unsorted_n += 1
    plan = {}
    f = store.content_plan_file(pid)
    if f.exists():
        try:
            plan = {k: int(v.get("photos_needed") or 0) for k, v in (json.loads(f.read_text(encoding="utf-8")).get("theme_requirements") or {}).items()}
        except (ValueError, AttributeError):
            plan = {}
    shots = {s.get("segment"): int(s.get("target") or 0) for s in ev.get("shot_checklist") or [] if s.get("segment")}
    names = [t["name"] for t in proj.get("themes") or []]
    names += [n for n in list(shots) + list(got) if n not in names]
    rows = [{"name": n, "got": got.get(n, 0), "need": plan.get(n, 0) if plan else shots.get(n, 0)} for n in dict.fromkeys(names)]
    job = jobs.read_status(store.job_file(pid, "cloud_sync"))
    if job["status"] == "running" and not jobs.is_running(store.job_file(pid, "cloud_sync")):
        job["status"] = "idle"           # 上次下載到一半程式就關了
    parts = urllib.parse.urlsplit(c["url"])
    return {
        "linked": True, "event_name": ev.get("event_name") or "", "event_date": ev.get("event_date") or "",
        "total": total, "cloud_total": c.get("total"), "unsorted": unsorted_n, "failed": c.get("failed") or 0,
        "last_sync_at": c.get("last_sync_at"), "auto": bool(c.get("auto")), "auto_error": c.get("auto_error"),
        "upload_url": c.get("upload_url") or "", "closes_at": c.get("closes_at"), "is_open": c.get("is_open"), "delete_at": c.get("delete_at"),
        "site": f"{parts.scheme}://{parts.netloc}/", "need_from": "plan" if plan else "shots", "rows": rows,
        "job": {k: job.get(k) for k in ("status", "progress", "error", "result")},
    }


# ───────────────────────────────────────────────────────────────
# push-requirements
# ───────────────────────────────────────────────────────────────

def push_requirements(pid: str) -> dict:
    proj = store.get_project(pid)
    cloud = proj.get("cloud")
    if not cloud:
        raise SyncError(f"專案 {pid} 尚未連結雲端，請先連結活動")
    plan_path = store.content_plan_file(pid)
    if not plan_path.exists():
        raise SyncError("尚未建立 content_plan，請先執行 mvctl plan")
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    reqs = plan.get("theme_requirements") or {}
    body = {"requirements": {name: {"photos_needed": int(r.get("photos_needed", 0))} for name, r in reqs.items()}}
    res = _request(cloud["url"].rstrip("/") + "/requirements", cloud["key"], method="POST", body=body)
    return {"sent": len(body["requirements"]), "updated": res.get("updated", 0)}
