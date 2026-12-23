#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""字幕工具測試：解析、對齊、輸出格式、畫面疊字（有 FFmpeg 時會實際燒一段影片）。"""
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "mv_studio"))
from lib import store, subtitle as S  # noqa: E402

n = 0


def ok(cond, name, extra=""):
    global n
    assert cond, f"{name} {extra}"
    n += 1


class Ctx:
    def __init__(self): self.lines, self.result, self.stop = [], None, False
    def log(self, s): self.lines.append(s)
    def progress(self, *a): pass
    def set_result(self, r): self.result = r
    def is_cancelled(self): return self.stop


# ── 解析 ──
ok(S.parse_lyrics("[主歌]\n今天 開始\n\n(間奏)\nHello world\r\n") == ["今天 開始", "Hello world"], "歌詞略過標記與空行")
ok("".join(S.tokens("啊，don't 走！")) == "啊，don't 走！" and S.tokens("啊，don't 走！") == ["啊，", "don't ", "走！"], "字單位", S.tokens("啊，don't 走！"))
srt = S.parse_srt("\ufeff1\n00:00:01,000 --> 00:00:03,500\n<i>第一句</i>\n\n2\n00:00:03,000 --> 00:00:05,000\n第二\n行\n")
ok([(l["text"], l["start"], l["end"]) for l in srt] == [("第一句", 1.0, 3.0), ("第二 行", 3.0, 5.0)], "SRT：去標籤、去重疊", srt)
lrc = S.parse_lrc("[ti:x]\n[00:10.50][00:20.00]重複句\n[00:15.00]\n")
ok([(l["start"], l["end"]) for l in lrc] == [(10.5, 15.0), (20.0, 22.0)], "LRC：多時間標籤、空白行當結束", lrc)
ass = S.parse_ass("[Events]\nDialogue: 0,0:00:01.00,0:00:03.00,KTV,,0,0,0,,{\\k50}{\\kf40}你{\\kf60}好 啊\n")
ok(ass[0]["text"] == "你好 啊" and ass[0]["chars"][0] == [1.5, 1.9] and ass[0]["chars"][1][0] == 1.9, "ASS：保留逐字時間", ass)

# ── 對齊：同音字、漏句、錯配的零星字 ──
def words(txt, t, step=0.3):
    return [{"word": c, "start": t + i * step, "end": t + (i + 1) * step} for i, c in enumerate(txt)]
raw = {"segments": [{"text": "", "words": words("今天我们一起出发", 10) + words("听见风的生音", 14)},
                    {"text": "", "words": words("谢谢你陪我走过", 40)}]}
lyr = ["今天我們一起出發", "聽見風的聲音", "這一句完全沒有唱到", "謝謝你陪我走過"]
al = S.align(lyr, raw, 60)
ok([l["text"] for l in al] == lyr, "每一句都保留")
ok(abs(al[0]["start"] - 10) < .05 and abs(al[1]["start"] - 14) < .05 and abs(al[3]["start"] - 40) < .05, "簡體與同音字對上", [l["start"] for l in al])
ok(al[2]["low"] and not al[0]["low"] and not al[3]["low"], "沒聽到的句子標成需檢查")
ok(all(a["end"] <= b["start"] + 1e-6 and a["end"] > a["start"] for a, b in zip(al, al[1:])), "時間遞增不重疊", al)
ok(all(len(l["chars"]) == len(S.tokens(l["text"])) for l in al if l["chars"]), "逐字時間數量正確")
ok(all(x[0] <= x[1] and x[1] <= y[0] + 1e-6 for l in al if l["chars"] for x, y in zip(l["chars"], l["chars"][1:])), "逐字時間遞增")
try:
    S.align(lyr, {"segments": []}, 60); ok(False, "沒有人聲要報錯")
except ValueError:
    ok(True, "")
# 只對到中間的字：頭尾往外推，仍不為負
al2 = S.align(["甲乙丙丁戊己庚辛", "壬癸"], {"segments": [{"words": words("丙丁戊", 0.3), "text": ""}]}, 20)
ok(al2[0]["start"] >= 0 and al2[1]["start"] > al2[0]["start"], "推估不會變成負數", al2)

# ── 輸出格式 ──
ok(S.parse_srt(S.to_srt(al)) and [l["start"] for l in S.parse_srt(S.to_srt(al))] == [l["start"] for l in al], "SRT 可讀回")
back = S.parse_ass(S.to_ass(al, "t"))
ok([l["text"] for l in back] == lyr and all(abs(a[0] - b[0]) < .02 for a, b in zip(back[0]["chars"], al[0]["chars"])), "ASS 逐字時間可讀回", (back[0]["chars"], al[0]["chars"]))
ok(S.to_lrc(al, "歌").startswith("[ti:歌]\n[00:10.00]今天"), "LRC")
ok(S.normalize([{"text": " 甲 ", "start": 1, "end": 2, "chars": [[1, 2], [2, 3]]}])[0]["chars"] is None, "字數對不上就不用逐字時間")
for bad in ([{"text": "x", "start": -1, "end": 2}], "x", [{"text": "x", "start": float("nan"), "end": 2}]):
    try:
        S.normalize(bad); ok(False, "壞資料要擋下", bad)
    except ValueError:
        ok(True, "")

# ── 疊字畫面 ──
long = [S.line("這是一句特別長的歌詞用來測試自動換行的效果好不好看", 1, 5), S.line("短句", 6, 8)]
for w, h in ((1920, 1080), (1080, 1920), (640, 360)):
    for mode in ("plain", "ktv"):
        ov = S.Overlay(w, h, long, {"mode": mode, "size": "l"})
        for t in (0, 1.0, 3.0, 4.99, 5.5, 7):
            f = ov.frame(t)
            ok(len(f) == w * ov.strip_h * 4, "橫幅大小")
        ok(ov.frame(5.0 if mode == "plain" else 10) == ov.blank and ov.frame(2) != ov.blank, "有字幕才畫")
        img, _ = S.Overlay(w, h, long, {"mode": mode, "size": "l"}).image(2)
        bb = img.getbbox()
        ok(bb[0] > 0 and bb[2] < w and bb[1] >= 0 and 0 <= ov.y <= h - ov.strip_h, "字沒有超出畫面", (w, h, bb))
kt = S.Overlay(1920, 1080, [S.line("甲乙", 2, 4, [[2, 3], [3, 4]])], {"mode": "ktv"})
teal = lambda im: im.convert("RGB").tobytes().count(bytes((0x7F, 0xD6, 0xCC)))
ok(teal(kt.image(1.5)[0]) == 0, "唱之前先顯示、還沒變色")
a, b = teal(kt.image(3.0)[0]), teal(kt.image(3.99)[0])
ok(0 < a < b, "隨時間變色", (a, b))

# ── 實際燒錄 ──
if shutil.which("ffmpeg"):
    with tempfile.TemporaryDirectory() as td:
        td = Path(td)
        store.PROJECTS_DIR = td / "projects"
        v = td / "測試 影片.mp4"
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=navy:s=640x360:r=25:d=6", "-f", "lavfi", "-i", "sine=440:d=6",
                        "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", str(v)], check=True)
        s = td / "a.srt"
        s.write_text("1\n00:00:01,000 --> 00:00:03,000\n啟臺裡為\n", encoding="utf-8")
        d = S.create(str(v), sub_file=str(s))
        r = S.do_burn(d["id"], False, Ctx())
        out = Path(r["output"])
        i = S.probe(out)
        ok(out.name == "測試 影片_字幕.mp4" and i["width"] == 640 and abs(i["duration"] - 6) < .2 and i["has_audio"], "燒錄輸出", i)
        ok(S.do_burn(d["id"], False, Ctx())["output"].endswith("_字幕 (2).mp4"), "不覆蓋既有檔案")
        def bright(path, t):
            raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(t), "-i", str(path), "-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-"], stdout=subprocess.PIPE).stdout
            return sum(1 for x in raw if x > 220)
        ok(bright(out, 2) > 200 and bright(out, .5) == 0 and bright(out, 4) == 0, "只在指定時間出現", [bright(out, t) for t in (.5, 2, 4)])
        c = Ctx(); c.stop = True
        try:
            S.do_burn(d["id"], False, c); ok(False, "取消")
        except S.Cancelled:
            ok(not list(td.glob("*.part*")) and not (td / "測試 影片_字幕 (3).mp4").exists(), "取消後不留半成品")
        ok(S.export_files(d["id"], ["srt", "lrc", "ass"]) and (td / "測試 影片_KTV.ass").exists(), "字幕檔存在影片旁邊")
        ok(len(S.still(v, d["lines"], {"mode": "ktv"}, 2)) > 2000, "樣式預覽圖")
        # 直拍：寬高依旋轉標記對調
        rot = td / "rot.mp4"
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-display_rotation", "90", "-i", str(v), "-c", "copy", str(rot)], check=False)
        if rot.exists():
            pi = S.probe(rot)
            ok((pi["width"], pi["height"]) == (360, 640), "直拍影片尺寸", pi)
            d2 = S.create(str(rot), sub_file=str(s)); o2 = S.probe(S.do_burn(d2["id"], False, Ctx())["output"])
            ok((o2["width"], o2["height"]) == (360, 640), "直拍影片輸出仍是直的", o2)
        # 已有辨識結果就不再辨識；改歌詞可重新對時
        d3 = S.create(str(v), "今天我們一起出發")
        (S.folder(d3["id"]) / "raw_small.json").write_text(json.dumps({"segments": [{"text": "", "words": words("今天我们一起出发", 1)}]}), encoding="utf-8")
        ok(S.do_align(d3["id"], "small", Ctx()) == {"count": 1, "low": 0} and S.load(d3["id"])["lines"][0]["start"] == 1.0, "對齊寫回")
        for bad in ("../x", "sub_zz", "proj_1"):
            try:
                S.load(bad); ok(False, "壞 id")
            except FileNotFoundError:
                ok(True, "")
else:
    print("（沒有 FFmpeg，略過實際燒錄）")
print(f"test_subtitle：{n} 項通過")
