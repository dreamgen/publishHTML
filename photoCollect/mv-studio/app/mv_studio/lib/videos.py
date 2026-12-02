#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
lib/videos.py
=============
影片素材與「片段」（clip）管理。

- 影片和照片放在同一個素材資料夾（photos_dir），掃描時依副檔名分流。
- 每個專案一份 clip_catalog.json：
    {
      "videos": [ {filename, abs_path, duration, width, height, fps, has_audio,
                   orient, exif_time, theme, protagonists, flag, next_clip_no, ...} ],
      "clips":  [ {clip_id, source, in, out, theme, protagonists, flag, note,
                   status: "ok" | "suggested", origin: "manual" | "slot" | "ai",
                   created_at} ]
    }
- 時間軸用 "clip:<clip_id>" 當作 assignment 的 filename，與照片檔名不會衝突。
"""

import json
import hashlib
import subprocess
import threading
from pathlib import Path
from datetime import datetime, timezone, timedelta

VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi", ".3gp"}
CLIP_PREFIX = "clip:"
MIN_CLIP_LEN = 0.5

_lock = threading.Lock()


def _now_tw() -> str:
    return datetime.now(tz=timezone(timedelta(hours=8))).isoformat(timespec="seconds")


# ── clip 參照 ───────────────────────────────────────────────────────────

def is_clip_ref(filename) -> bool:
    return isinstance(filename, str) and filename.startswith(CLIP_PREFIX)


def clip_ref(clip_id: str) -> str:
    return f"{CLIP_PREFIX}{clip_id}"


def clip_id_of(ref: str) -> str:
    return ref[len(CLIP_PREFIX):] if is_clip_ref(ref) else ref


# ── catalog 讀寫 ────────────────────────────────────────────────────────

def load_catalog(path: Path) -> dict:
    if path.exists():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            data.setdefault("videos", [])
            data.setdefault("clips", [])
            return data
        except Exception:
            pass
    return {"version": 1, "videos": [], "clips": []}


def save_catalog(path: Path, data: dict):
    data["last_updated"] = _now_tw()
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def video_index(data: dict) -> dict:
    return {v["filename"]: v for v in data.get("videos", [])}


def clip_index(data: dict) -> dict:
    return {c["clip_id"]: c for c in data.get("clips", [])}


# ── ffprobe ────────────────────────────────────────────────────────────

def probe(path: Path) -> dict:
    """回傳 duration / 顯示尺寸（已考慮旋轉）/ fps / 是否有音軌 / 拍攝時間。"""
    cmd = ["ffprobe", "-v", "error", "-print_format", "json",
           "-show_format", "-show_streams", str(path)]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
    if res.returncode != 0:
        raise RuntimeError(f"ffprobe 失敗：{path.name}")
    info = json.loads(res.stdout or "{}")
    streams = info.get("streams", [])
    fmt = info.get("format", {})
    v = next((s for s in streams if s.get("codec_type") == "video"), None)
    if v is None:
        raise RuntimeError(f"沒有影像軌：{path.name}")
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)

    w, h = int(v.get("width") or 0), int(v.get("height") or 0)
    rot = 0
    try:
        rot = int(float((v.get("tags") or {}).get("rotate", 0)))
    except Exception:
        rot = 0
    for sd in v.get("side_data_list", []) or []:
        if "rotation" in sd:
            try:
                rot = int(float(sd["rotation"]))
            except Exception:
                pass
    if abs(rot) % 180 == 90:
        w, h = h, w

    fps = 30.0
    rate = v.get("avg_frame_rate") or v.get("r_frame_rate") or "30/1"
    try:
        num, den = rate.split("/")
        if float(den) > 0 and float(num) > 0:
            fps = round(float(num) / float(den), 3)
    except Exception:
        pass

    duration = 0.0
    for cand in (fmt.get("duration"), v.get("duration")):
        try:
            duration = float(cand)
            if duration > 0:
                break
        except (TypeError, ValueError):
            continue

    tags = fmt.get("tags") or {}
    ctime = tags.get("com.apple.quicktime.creationdate") or tags.get("creation_time")

    return {
        "duration": round(duration, 3),
        "width": w, "height": h,
        "rotation": rot,
        "fps": fps,
        "codec": v.get("codec_name"),
        "has_audio": a is not None,
        "orient": "portrait" if h > w else ("square" if h == w else "landscape"),
        "creation_time": ctime,
    }


# ── 掃描 ───────────────────────────────────────────────────────────────

def resolve_video_path(filename: str, data: dict, media_dir: Path):
    v = video_index(data).get(filename)
    if v and v.get("abs_path"):
        p = Path(v["abs_path"])
        if p.exists():
            return p
    p = media_dir / filename
    return p if p.exists() else None


def scan_videos(media_dir: Path, catalog_path: Path) -> dict:
    if not media_dir.exists():
        raise FileNotFoundError(f"素材目錄不存在：{media_dir}")
    with _lock:
        data = load_catalog(catalog_path)
        known = {v["filename"] for v in data["videos"]}
        added, failed = [], []
        for f in sorted(media_dir.iterdir()):
            if f.name.startswith(".") or f.suffix.lower() not in VIDEO_EXTS or f.name in known:
                continue
            try:
                meta = probe(f)
            except Exception as e:
                failed.append({"filename": f.name, "error": str(e)})
                continue
            mtime = datetime.fromtimestamp(f.stat().st_mtime, tz=timezone(timedelta(hours=8)))
            data["videos"].append({
                "filename": f.name,
                "abs_path": str(f.resolve()),
                "size_mb": round(f.stat().st_size / 1048576, 1),
                "file_mtime": mtime.isoformat(timespec="seconds"),
                "exif_time": meta.pop("creation_time") or mtime.isoformat(timespec="seconds"),
                **meta,
                "theme": None,
                "protagonists": [],
                "description": "",
                "flag": None,
                "next_clip_no": 1,
                "added_at": _now_tw(),
            })
            added.append(f.name)
        present = {f.name for f in media_dir.iterdir()}
        for v in data["videos"]:
            v["missing"] = v["filename"] not in present and not Path(v.get("abs_path", "")).exists()
        save_catalog(catalog_path, data)
    return {"added": added, "failed": failed, "total_videos": len(data["videos"])}


# ── 縮圖（影片某個時間點的畫格）────────────────────────────────────────

def poster(src: Path, t: float, cache_dir: Path, max_w: int = 320):
    cache_dir.mkdir(parents=True, exist_ok=True)
    t = max(0.0, round(float(t), 1))
    key = hashlib.sha1(f"{src}|{src.stat().st_mtime}|{t}|{max_w}|v1".encode("utf-8")).hexdigest()
    out = cache_dir / f"v_{key}.jpg"
    if out.exists() and out.stat().st_size > 300:
        return out
    cmd = ["ffmpeg", "-y", "-v", "error", "-ss", f"{t:.2f}", "-i", str(src),
           "-frames:v", "1", "-vf", f"scale='min({max_w},iw)':-2", "-q:v", "4", str(out)]
    subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if not (out.exists() and out.stat().st_size > 300) and t > 0:
        # 時間點超出影片尾端時退回第一格
        return poster(src, 0.0, cache_dir, max_w)
    return out if out.exists() else None


# ── 影片欄位更新 ───────────────────────────────────────────────────────

VIDEO_EDITABLE = {"theme", "protagonists", "description", "flag"}


def update_video(catalog_path: Path, filename: str, fields: dict) -> dict:
    with _lock:
        data = load_catalog(catalog_path)
        v = video_index(data).get(filename)
        if not v:
            raise KeyError(f"找不到影片：{filename}")
        for k in VIDEO_EDITABLE:
            if k in fields:
                v[k] = fields[k]
        save_catalog(catalog_path, data)
        return v


# ── 片段 CRUD ──────────────────────────────────────────────────────────

CLIP_EDITABLE = {"theme", "protagonists", "flag", "note", "status"}


def _validate_range(v: dict, t_in, t_out):
    t_in, t_out = round(float(t_in), 2), round(float(t_out), 2)
    dur = float(v.get("duration") or 0)
    t_in = max(0.0, t_in)
    if dur > 0:
        t_out = min(dur, t_out)
    if t_out - t_in < MIN_CLIP_LEN:
        raise ValueError(f"片段至少要 {MIN_CLIP_LEN} 秒")
    return t_in, t_out


def add_clip(catalog_path: Path, source: str, t_in, t_out, fields: dict = None, origin: str = "manual",
             tag_schema: dict = None) -> dict:
    fields = fields or {}
    with _lock:
        data = load_catalog(catalog_path)
        v = video_index(data).get(source)
        if not v:
            raise KeyError(f"找不到影片：{source}")
        t_in, t_out = _validate_range(v, t_in, t_out)
        n = int(v.get("next_clip_no") or 1)
        ids = {c["clip_id"] for c in data["clips"]}
        stem = Path(source).stem
        while f"{stem}#c{n}" in ids:
            n += 1
        clip = {
            "clip_id": f"{stem}#c{n}",
            "source": source,
            "in": t_in, "out": t_out,
            "theme": fields.get("theme", v.get("theme")),
            "protagonists": fields.get("protagonists", list(v.get("protagonists") or [])),
            "flag": fields.get("flag"),
            "note": fields.get("note", ""),
            "status": fields.get("status", "ok"),
            "origin": origin,
            "created_at": _now_tw(),
        }
        if fields.get("tags") or fields.get("free_tags"):
            from . import tagging   # 集合式標籤與一般標籤
            tagging.apply_update(clip, {k: fields[k] for k in ("tags", "free_tags") if k in fields}, tag_schema)
        v["next_clip_no"] = n + 1
        data["clips"].append(clip)
        save_catalog(catalog_path, data)
        return clip


def update_clip(catalog_path: Path, clip_id: str, fields: dict, tag_schema: dict = None) -> dict:
    with _lock:
        data = load_catalog(catalog_path)
        c = clip_index(data).get(clip_id)
        if not c:
            raise KeyError(f"找不到片段：{clip_id}")
        if "in" in fields or "out" in fields:
            v = video_index(data).get(c["source"]) or {}
            c["in"], c["out"] = _validate_range(v, fields.get("in", c["in"]), fields.get("out", c["out"]))
        for k in CLIP_EDITABLE:
            if k in fields:
                c[k] = fields[k]
        if "tags" in fields or "free_tags" in fields:
            from . import tagging   # 片段沒有雲端值，人工標註就是全部
            tagging.apply_update(c, fields, tag_schema)
        save_catalog(catalog_path, data)
        return c


def delete_clip(catalog_path: Path, clip_id: str) -> bool:
    with _lock:
        data = load_catalog(catalog_path)
        before = len(data["clips"])
        data["clips"] = [c for c in data["clips"] if c["clip_id"] != clip_id]
        save_catalog(catalog_path, data)
        return len(data["clips"]) < before


def tag_entries(data: dict) -> dict:
    """{ 'clip:<id>': 片段 }，附上來源影片的寬高；給比例選片與標籤儀表板把片段當成一般素材計算。"""
    vids = video_index(data)
    out = {}
    for c in data.get("clips") or []:
        v = vids.get(c.get("source")) or {}
        out[clip_ref(c["clip_id"])] = {**c, "width": v.get("width"), "height": v.get("height")}
    return out


def clip_length(c: dict) -> float:
    return round(float(c["out"]) - float(c["in"]), 3)


def resolve_clip(ref_or_id: str, data: dict, media_dir: Path):
    """回傳 (clip, video, 影片路徑)；任何一項找不到則為 None。"""
    c = clip_index(data).get(clip_id_of(ref_or_id))
    if not c:
        return None, None, None
    v = video_index(data).get(c["source"])
    p = resolve_video_path(c["source"], data, media_dir) if v else None
    return c, v, p


def fit_speed(clip_len: float, slot_len: float) -> float:
    """片段比 slot 短時，剛好填滿所需的播放速度（≤1）。"""
    if clip_len <= 0 or slot_len <= 0:
        return 1.0
    return round(min(1.0, clip_len / slot_len), 3)
