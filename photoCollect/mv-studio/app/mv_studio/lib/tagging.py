#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
lib/tagging.py
==============
照片的集合式標籤與一般標籤（人工標註）：

- 集合（schema）＝雲端 photoCollect 帶回的集合（cloud_tags_schema.tag_sets，唯讀）
               ＋本機自訂集合（project.json 的 tag_sets，可在網頁「整理素材」編輯）
- catalog 每張照片：
    cloud_tags / cloud_free_tags  雲端同步帶回（sync 每次覆寫）
    tags                          人工標註 { 集合名稱: [值] }；某集合有 key 就以人工為準（空陣列＝人工清除）
    free_tags                     人工的一般標籤；有這個 key 就整組取代雲端的
- 實際採用：人工 > 雲端。同步不會碰人工欄位，所以手動改過的不會被雲端蓋掉；
  「還原雲端」＝把人工 key 移除。
"""

import re

MAX_LOCAL_SETS = 12
MAX_VALUES = 20
MAX_FREE = 8
LABEL_MAX = 20

MODES = ("none", "even", "ratio", "min")


def _clean(s, n=LABEL_MAX) -> str:
    s = re.sub(r"[\x00-\x1f\x7f]", " ", str(s or "")).strip()
    return s[:n]


# ── 集合定義 ─────────────────────────────────────────────

def normalize_local_sets(items) -> list:
    """驗證本機自訂集合：[{name, values:[文字], multi, balance:{mode, targets:{值:%}, min}}]。"""
    if not isinstance(items, list):
        raise ValueError("tag_sets 需為陣列")
    if len(items) > MAX_LOCAL_SETS:
        raise ValueError(f"本機集合最多 {MAX_LOCAL_SETS} 個")
    out, names = [], set()
    for it in items:
        if not isinstance(it, dict):
            raise ValueError("集合格式錯誤")
        name = _clean(it.get("name"), 12)
        if not name:
            raise ValueError("每個集合都需要名稱")
        if name in names:
            raise ValueError(f"集合名稱「{name}」重複了")
        names.add(name)
        vals = []
        raw = it.get("values") or []
        if isinstance(raw, str):
            raw = re.split(r"[,，、\n]", raw)
        for v in raw:
            v = _clean(v.get("label") if isinstance(v, dict) else v)
            if v and v not in vals:
                vals.append(v)
        if not vals:
            raise ValueError(f"「{name}」至少要有一個選項")
        vals = vals[:MAX_VALUES]
        b = it.get("balance") or {}
        mode = b.get("mode") if b.get("mode") in MODES else "none"
        bal = {"mode": mode}
        if mode == "ratio":
            t = b.get("targets") or {}
            targets = {}
            for v in vals:
                try:
                    targets[v] = max(0, min(100, int(t.get(v, 0) or 0)))
                except (TypeError, ValueError):
                    targets[v] = 0
            if sum(targets.values()) != 100:
                raise ValueError(f"「{name}」的指定比例合計需為 100%（目前 {sum(targets.values())}%）")
            bal["targets"] = targets
        elif mode == "min":
            try:
                bal["min"] = max(1, min(9999, int(b.get("min") or 10)))
            except (TypeError, ValueError):
                bal["min"] = 10
        out.append({"name": name, "values": vals, "multi": bool(it.get("multi")), "balance": bal})
    return out


def normalize_free_list(items) -> list:
    out = []
    for t in items or []:
        t = _clean(str(t).lstrip("#").strip(), 12)
        if t and t not in out:
            out.append(t)
    return out[:30]


def schema_of(proj: dict) -> dict:
    """網頁用的合併集合清單：[{name, values:[文字], multi, source:'cloud'|'local', rule}]、一般標籤建議。"""
    cloud = (proj.get("cloud_tags_schema") or {})
    sets, seen = [], set()
    for s in cloud.get("tag_sets") or []:
        name = s.get("name")
        if not name or name in seen:
            continue
        seen.add(name)
        sets.append({
            "name": name, "values": [v.get("label") for v in s.get("values") or [] if v.get("label")],
            "multi": bool(s.get("multi")), "source": "cloud", "balance": _cloud_balance_labels(s),
        })
    for s in proj.get("tag_sets") or []:
        if s.get("name") in seen:
            continue   # 與雲端同名時以雲端為準
        seen.add(s["name"])
        sets.append({**s, "source": "local"})
    free = []
    for t in list(cloud.get("free_tags") or []) + list(proj.get("free_tags") or []):
        if t not in free:
            free.append(t)
    return {"sets": sets, "free_tags": free, "local_free_tags": list(proj.get("free_tags") or []), "has_cloud": bool(cloud)}


def _cloud_balance_labels(s: dict) -> dict:
    """雲端規則（值 id）換成以值名稱表示，方便網頁顯示。"""
    b = dict(s.get("balance") or {})
    if b.get("mode") == "ratio":
        id2l = {v.get("id"): v.get("label") for v in s.get("values") or []}
        b["targets"] = {id2l.get(k, k): v for k, v in (b.get("targets") or {}).items()}
    return b


def balance_schema(proj: dict):
    """給 manifest.tag_targets 用的規則：雲端 schema 格式（值帶 id），本機集合的 id 就是值名稱。"""
    cloud = proj.get("cloud_tags_schema") or {}
    sets = list(cloud.get("tag_sets") or [])
    names = {s.get("name") for s in sets}
    for s in proj.get("tag_sets") or []:
        if s.get("name") in names:
            continue
        sets.append({"name": s["name"], "values": [{"id": v, "label": v} for v in s["values"]],
                     "multi": s.get("multi", False), "balance": s.get("balance") or {"mode": "none"}})
    if not sets and not cloud:
        return None
    return {"tag_sets": sets, "auto_rules": cloud.get("auto_rules") or {}, "free_tags": cloud.get("free_tags") or []}


# ── 照片上的標籤 ─────────────────────────────────────────

def effective_tags(photo: dict) -> dict:
    """{ 集合名稱: [值] }：人工有 key 就用人工（空陣列＝清除），否則用雲端。"""
    out = {k: list(v) for k, v in (photo.get("cloud_tags") or {}).items() if v}
    for k, v in (photo.get("tags") or {}).items():
        if v:
            out[k] = list(v)
        else:
            out.pop(k, None)
    return out


def effective_free(photo: dict) -> list:
    if "free_tags" in photo and photo.get("free_tags") is not None:
        return list(photo.get("free_tags") or [])
    return list(photo.get("cloud_free_tags") or [])


def tag_sources(photo: dict) -> dict:
    """每個集合的來源：manual / cloud。"""
    src = {k: "cloud" for k, v in (photo.get("cloud_tags") or {}).items() if v}
    for k in (photo.get("tags") or {}):
        src[k] = "manual"
    return src


def apply_update(entry: dict, fields: dict, schema: dict | None = None):
    """套用人工標註（就地修改 entry）。
    fields["tags"]：{ 集合: [值] }（部分更新；[]＝人工清除；None＝移除人工，回到雲端）
    fields["free_tags"]：[文字]（整組取代）或 None（回到雲端）"""
    sets = {s["name"]: s for s in (schema or {}).get("sets", [])} if schema else None
    if "tags" in fields:
        raw = fields.get("tags")
        if raw is None:
            entry.pop("tags", None)
        elif isinstance(raw, dict):
            cur = dict(entry.get("tags") or {})
            for k, v in raw.items():
                k = _clean(k, 12)
                if not k:
                    continue
                if v is None:
                    cur.pop(k, None)
                    continue
                vals = [_clean(x) for x in (v if isinstance(v, list) else [v]) if _clean(x)]
                if sets is not None:
                    s = sets.get(k)
                    if not s:
                        continue   # 不存在的集合不收
                    vals = [x for x in vals if x in s["values"]]
                    if not s.get("multi"):
                        vals = vals[:1]
                cur[k] = list(dict.fromkeys(vals))[:MAX_VALUES]
            if cur:
                entry["tags"] = cur
            else:
                entry.pop("tags", None)
    if "free_tags" in fields:
        f = fields.get("free_tags")
        if f is None:
            entry.pop("free_tags", None)
        else:
            entry["free_tags"] = normalize_free_list(f)[:MAX_FREE]


def batch_update(photos: list, filenames, body: dict, schema: dict) -> int:
    """批次：body = {set, values}（values 空＝人工清除；revert=True＝回到雲端）、free_add、free_remove、reset。"""
    want = set(filenames or [])
    n = 0
    for p in photos:
        if p.get("filename") not in want:
            continue
        if body.get("reset"):
            p.pop("tags", None)
            p.pop("free_tags", None)
        if body.get("set"):
            if body.get("revert"):
                apply_update(p, {"tags": {body["set"]: None}}, schema)
            else:
                apply_update(p, {"tags": {body["set"]: body.get("values") or []}}, schema)
        if body.get("free_add") or body.get("free_remove"):
            cur = effective_free(p)
            add = normalize_free_list(body.get("free_add") or [])
            rm = set(normalize_free_list(body.get("free_remove") or []))
            apply_update(p, {"free_tags": [t for t in list(dict.fromkeys(cur + add)) if t not in rm]})
        n += 1
    return n
