# -*- coding: utf-8 -*-
"""「收集素材」：歌曲、歌詞、照片三樣備齊了沒，照片各從哪裡來。"""
import json
import re
from pathlib import Path

from . import cloud_sync, lyrics as lyrics_lib, photos as photos_lib, store

CARDS = {"片頭.png", "片尾.png"}


def _duration(path: Path) -> float:
    try:
        from . import subtitle
        return round(float(subtitle.probe(path).get("duration") or 0), 1)
    except Exception:
        return 0.0


def _source(p: dict) -> str:
    if p.get("source") == "cloud":
        return "cloud"
    if p.get("source") == "google_photos":
        return "album"
    return "wifi" if p.get("uploaded_at") else "folder"


def overview(pid: str, proj: dict) -> dict:
    m = proj.get("music_file") or ""
    mp = Path(m) if m else None
    music = {"path": m, "name": mp.name if mp else "", "ok": bool(mp and mp.is_file())}
    if music["ok"]:
        music["duration"] = _duration(mp)

    srt, lines = store.resolved_srt_file(proj), 0
    if srt.is_file():
        try:
            lines = len(lyrics_lib.parse_srt(srt))
        except Exception:
            lines = 0
    lt = proj.get("lyrics_text_file")
    text = Path(lt).read_text(encoding="utf-8", errors="replace") if lt and Path(lt).is_file() else ""
    n_text = sum(1 for x in text.splitlines() if x.strip() and not re.fullmatch(r"\[[^\]]*\]", x.strip()))
    lyrics = {"state": "timed" if lines else "text" if n_text else "none", "lines": lines or n_text,
              "srt": str(srt) if lines else "", "from_subtitle": proj.get("from_subtitle") or ""}

    counts = {"cloud": 0, "folder": 0, "album": 0, "wifi": 0}
    for p in photos_lib.load_catalog(store.catalog_file(pid))["photos"]:
        if p["filename"] not in CARDS:
            counts[_source(p)] += 1
    videos = 0
    clip = store.project_dir(pid) / "clip_catalog.json"
    if clip.is_file():
        try:
            videos = sum(1 for v in json.loads(clip.read_text(encoding="utf-8")).get("videos", []) if not v.get("missing"))
        except ValueError:
            pass
    own = proj.get("photos_dir") and cloud_sync.is_own_dir(pid, proj["photos_dir"])
    folders = ([] if own or not proj.get("photos_dir") else [proj["photos_dir"]]) + list(proj.get("extra_photo_dirs") or [])
    return {
        "music": music, "lyrics": lyrics,
        "photos": {"total": sum(counts.values()), "counts": counts, "videos": videos,
                   "folders": [{"path": f, "ok": Path(f).is_dir()} for f in folders], "album_url": proj.get("gphotos_url") or ""},
        "cloud": cloud_sync.progress_view(pid, proj),
    }


def add_folder(pid: str, proj: dict, raw: str) -> dict:
    """加入一個照片資料夾：第一個當成專案的照片資料夾，之後的列為其他資料夾。只登記位置，不搬動檔案。"""
    from . import videos as videos_lib
    d = Path(str(raw or "").strip().strip("\"'")).expanduser()
    if not str(raw or "").strip():
        raise ValueError("請先選擇資料夾")
    if not d.is_dir():
        raise ValueError(f"找不到這個資料夾：{d}")
    d = d.resolve()
    extra = list(proj.get("extra_photo_dirs") or [])
    first = not proj.get("photos_dir")
    known = first is False and (str(d) in extra or Path(proj["photos_dir"]).resolve() == d)
    has = any(f.is_file() and f.suffix.lower() in photos_lib.PHOTO_EXTS | videos_lib.VIDEO_EXTS for f in d.iterdir())
    if not has:
        sub = any(f.is_dir() and not f.name.startswith(".") for f in d.iterdir())
        raise ValueError("這個資料夾裡沒有照片或影片。" + ("照片在子資料夾裡的話，請直接選那個子資料夾。" if sub else ""))
    cat = store.catalog_file(pid)
    res = photos_lib.scan_new_photos(d, cat, photos_lib.next_batch_id(photos_lib.load_catalog(cat)))
    vids = videos_lib.scan_videos(d, store.project_dir(pid) / "clip_catalog.json")
    if first:
        store.update_project(pid, {"photos_dir": str(d)})
    elif not known:
        store.update_project(pid, {"extra_photo_dirs": extra + [str(d)]})
    return {"added": res["added_pending"], "videos": len(vids["added"]), "same_name": res["same_name"][:20], "same_count": len(res["same_name"]), "again": bool(known)}
