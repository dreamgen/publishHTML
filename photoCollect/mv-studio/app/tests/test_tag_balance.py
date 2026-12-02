# -*- coding: utf-8 -*-
"""雲端拍攝平衡規則選片（manifest.tag_targets / assign_photos 的標籤加權）。執行：python3 tests/test_tag_balance.py"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from mv_studio.lib import manifest as m  # noqa: E402

SCHEMA = {
    "tag_sets": [
        {"id": "s1", "name": "主題", "values": [{"id": "v1", "label": "第一關"}, {"id": "v2", "label": "第二關"}, {"id": "v3", "label": "第三關"}],
         "balance": {"mode": "even", "tol": 20}},
        {"id": "s2", "name": "景別", "values": [{"id": "v1", "label": "全景"}, {"id": "v2", "label": "中景"}],
         "balance": {"mode": "ratio", "targets": {"v1": 50, "v2": 50}}},
        {"id": "s3", "name": "備註", "values": [{"id": "v1", "label": "x"}], "balance": {"mode": "none"}},
    ],
    "auto_rules": {"landscape_min": 70},
}


def test_targets():
    t = m.tag_targets(SCHEMA)
    assert set(t) == {"主題", "景別", "__orientation"}, t
    assert abs(t["主題"]["第一關"] - 1 / 3) < 1e-9
    assert t["景別"] == {"全景": 0.5, "中景": 0.5}
    assert t["__orientation"] == {"橫幅": 0.7}
    assert m.tag_targets(None) == {}


def _photo(i, topic, shot=None, free=()):
    tags = {"主題": [topic]}
    if shot:
        tags["景別"] = [shot]
    return {"filename": f"p{i}.jpg", "analyzed": True, "theme": "A", "quality_score": 7, "fit_scores": {"A": 8},
            "exif_time": f"2026-12-01T09:{i:02d}:00", "width": 400, "height": 300, "cloud_tags": tags,
            "cloud_free_tags": list(free)}


def test_assign_balances_topics():
    # 第一關照片很多、第三關只有 2 張：只選 6 張時，加權後三個關卡都應該出場
    photos = [_photo(i, "第一關") for i in range(10)] + [_photo(20, "第二關"), _photo(21, "第二關"), _photo(30, "第三關"), _photo(31, "第三關")]
    slots = [{"slot_id": i, "theme": "A", "duration": 3.0} for i in range(6)]
    a, stats = m.assign_photos(slots, photos, protagonist_weight=0, tag_schema=SCHEMA, tag_weight=2.0)
    topics = [next(p for p in photos if p["filename"] == x["filename"])["cloud_tags"]["主題"][0] for x in a]
    assert {"第一關", "第二關", "第三關"} <= set(topics), topics
    assert "tag_stats" in stats and stats["tag_stats"][0]["name"] == "主題"
    # 關閉加權：同分時沿用原本順序（全部第一關）
    a0, _ = m.assign_photos(slots, photos, protagonist_weight=0, tag_schema=SCHEMA, tag_weight=0)
    topics0 = [next(p for p in photos if p["filename"] == x["filename"])["cloud_tags"]["主題"][0] for x in a0]
    assert topics0.count("第一關") == 6, topics0


def test_free_tag_bonus():
    photos = [_photo(i, "第一關") for i in range(5)] + [_photo(9, "第一關", free=["精彩瞬間"])]
    slots = [{"slot_id": 0, "theme": "A", "duration": 3.0}]
    a, _ = m.assign_photos(slots, photos, protagonist_weight=0, tag_schema=SCHEMA, tag_weight=2.0)
    assert a[0]["filename"] == "p9.jpg", a


def test_tag_stats():
    photos = {"a.jpg": {"cloud_tags": {"景別": ["全景"]}, "width": 3, "height": 2}, "b.jpg": {"cloud_tags": {"景別": ["中景"]}, "width": 2, "height": 3}}
    st = m.compute_tag_stats([{"filename": "a.jpg"}, {"filename": "b.jpg"}, {"filename": "a.jpg"}], photos, SCHEMA)
    shot = next(d for d in st if d["name"] == "景別")
    assert [(v["label"], v["slots"], v["target"]) for v in shot["values"]] == [("全景", 2, 50.0), ("中景", 1, 50.0)], shot
    ori = next(d for d in st if d["name"] == "畫面方向")
    assert ori["values"][0]["label"] == "橫幅" and ori["values"][0]["slots"] == 2


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok ", name)
    print("全部通過")
