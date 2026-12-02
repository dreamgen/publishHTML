# -*- coding: utf-8 -*-
"""人工標註的集合式標籤（lib/tagging.py）：人工 > 雲端、批次、本機集合。執行：python3 tests/test_tagging.py"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import json  # noqa: E402
import tempfile  # noqa: E402
from pathlib import Path  # noqa: E402
from mv_studio.lib import tagging as t, manifest as m, videos as vl  # noqa: E402

PROJ = {
    "cloud_tags_schema": {"tag_sets": [{"id": "s1", "name": "主題", "values": [{"id": "v1", "label": "第一關"}, {"id": "v2", "label": "第二關"}],
                                        "balance": {"mode": "ratio", "targets": {"v1": 50, "v2": 50}}}],
                          "auto_rules": {}, "free_tags": ["笑容"]},
    "tag_sets": [{"name": "景別", "values": ["全景", "特寫"], "multi": False, "balance": {"mode": "even"}},
                 {"name": "主題", "values": ["x"], "multi": False, "balance": {"mode": "none"}}],
    "free_tags": ["感動"],
}


def test_schema():
    s = t.schema_of(PROJ)
    assert [(x["name"], x["source"]) for x in s["sets"]] == [("主題", "cloud"), ("景別", "local")], s   # 同名以雲端為準
    assert s["sets"][0]["balance"]["targets"] == {"第一關": 50, "第二關": 50}
    assert s["free_tags"] == ["笑容", "感動"] and s["local_free_tags"] == ["感動"]
    b = t.balance_schema(PROJ)
    assert [x["name"] for x in b["tag_sets"]] == ["主題", "景別"]
    assert m.tag_targets(b)["景別"] == {"全景": 0.5, "特寫": 0.5}
    assert t.balance_schema({}) is None


def test_normalize_local_sets():
    out = t.normalize_local_sets([{"name": "角色", "values": "學員、講師, 學員", "multi": True,
                                   "balance": {"mode": "ratio", "targets": {"學員": 70, "講師": 30}}}])
    assert out == [{"name": "角色", "values": ["學員", "講師"], "multi": True, "balance": {"mode": "ratio", "targets": {"學員": 70, "講師": 30}}}], out
    for bad in ([{"name": "", "values": ["a"]}], [{"name": "a", "values": []}],
                [{"name": "a", "values": ["x"]}, {"name": "a", "values": ["y"]}],
                [{"name": "a", "values": ["x", "y"], "balance": {"mode": "ratio", "targets": {"x": 10}}}]):
        try:
            t.normalize_local_sets(bad)
            raise AssertionError(f"應該失敗：{bad}")
        except ValueError:
            pass


def test_manual_over_cloud():
    sch = t.schema_of(PROJ)
    p = {"filename": "a.jpg", "cloud_tags": {"主題": ["第一關"]}, "cloud_free_tags": ["笑容"]}
    assert t.effective_tags(p) == {"主題": ["第一關"]} and t.effective_free(p) == ["笑容"]
    t.apply_update(p, {"tags": {"主題": ["第二關", "第一關"], "景別": ["特寫"], "不存在": ["z"]}}, sch)
    assert p["tags"] == {"主題": ["第二關"], "景別": ["特寫"]}, p          # 單選只留第一個、不存在的集合不收
    assert t.effective_tags(p) == {"主題": ["第二關"], "景別": ["特寫"]}
    assert t.tag_sources(p) == {"主題": "manual", "景別": "manual"}
    t.apply_update(p, {"tags": {"主題": []}}, sch)                         # 人工清除
    assert "主題" not in t.effective_tags(p)
    t.apply_update(p, {"tags": {"主題": None}}, sch)                       # 還原雲端
    assert t.effective_tags(p)["主題"] == ["第一關"]
    t.apply_update(p, {"free_tags": ["#感動", "感動"]})
    assert t.effective_free(p) == ["感動"]
    t.apply_update(p, {"free_tags": None})
    assert t.effective_free(p) == ["笑容"]
    # 排程時人工值生效
    assert m._photo_dim_values({"cloud_tags": {"主題": ["第一關"]}, "tags": {"主題": ["第二關"]}}, "主題") == ["第二關"]


def test_batch():
    sch = t.schema_of(PROJ)
    photos = [{"filename": f"{i}.jpg", "cloud_tags": {"主題": ["第一關"]}} for i in range(3)]
    assert t.batch_update(photos, ["0.jpg", "1.jpg", "x.jpg"], {"set": "景別", "values": ["全景"], "free_add": ["感動"]}, sch) == 2
    assert t.effective_tags(photos[0]) == {"主題": ["第一關"], "景別": ["全景"]} and photos[0]["free_tags"] == ["感動"]
    assert "tags" not in photos[2]
    t.batch_update(photos, ["0.jpg"], {"set": "主題", "values": []}, sch)
    assert "主題" not in t.effective_tags(photos[0])
    t.batch_update(photos, ["0.jpg"], {"set": "主題", "revert": True}, sch)
    assert t.effective_tags(photos[0])["主題"] == ["第一關"]
    t.batch_update(photos, ["0.jpg", "1.jpg"], {"reset": True}, sch)
    assert "tags" not in photos[0] and "free_tags" not in photos[1]


def test_clip_tags():
    sch = t.schema_of(PROJ)
    with tempfile.TemporaryDirectory() as d:
        cat = Path(d) / "clip_catalog.json"
        cat.write_text(json.dumps({"videos": [{"filename": "a.mp4", "duration": 10, "width": 1080, "height": 1920}], "clips": []}), encoding="utf-8")
        c = vl.add_clip(cat, "a.mp4", 1, 4, {"tags": {"景別": ["全景"]}}, tag_schema=sch)
        assert c["tags"] == {"景別": ["全景"]}
        c = vl.update_clip(cat, c["clip_id"], {"tags": {"主題": ["第二關"], "不存在": ["x"]}, "free_tags": ["感動"]}, tag_schema=sch)
        assert c["tags"] == {"景別": ["全景"], "主題": ["第二關"]} and c["free_tags"] == ["感動"], c
        ent = vl.tag_entries(vl.load_catalog(cat))
        ref = vl.clip_ref(c["clip_id"])
        assert ent[ref]["height"] == 1920 and m._photo_dim_values(ent[ref], "主題") == ["第二關"]
        assert m._photo_dim_values(ent[ref], "__orientation") == ["直幅"]


def test_fixed_clip_counts_toward_balance():
    # 時間軸上已固定一段「第一關」的影片片段，自動選的那一格應補「第二關」
    schema = {"tag_sets": [{"name": "主題", "values": [{"id": "v1", "label": "第一關"}, {"id": "v2", "label": "第二關"}],
                            "balance": {"mode": "even"}}]}
    photos = [{"filename": f"p{i}.jpg", "analyzed": True, "theme": "A", "quality_score": 7, "fit_scores": {"A": 8},
               "exif_time": f"2026-12-01T09:0{i}:00", "cloud_tags": {"主題": ["第一關" if i < 3 else "第二關"]}} for i in range(4)]
    slots = [{"slot_id": 0, "theme": "A", "duration": 3, "assigned_photo": "clip:a#c1"},
             {"slot_id": 1, "theme": "A", "duration": 3}]
    extra = {"clip:a#c1": {"clip_id": "a#c1", "tags": {"主題": ["第一關"]}}}
    a, st = m.assign_photos(slots, photos, protagonist_weight=0, tag_schema=schema, extra_items=extra)
    pick = next(p for p in photos if p["filename"] == a[1]["filename"])
    assert pick["cloud_tags"]["主題"] == ["第二關"], a
    topic = next(d for d in st["tag_stats"] if d["name"] == "主題")
    assert [(v["label"], v["slots"]) for v in topic["values"]] == [("第一關", 1), ("第二關", 1)], topic


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok ", name)
    print("全部通過")
