#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
lib/subtitle.py
===============
「只做字幕」：不需要照片與主題，把歌詞自動對上歌曲或影片，校對後輸出字幕檔，或直接燒進影片。

- 每份字幕存在 mv_studio/projects/sub_<id>/（與 MV 專案同一個資料夾，更新程式時一樣會保留）：
    subtitle.json   名稱、來源檔、歌詞、逐句字幕、樣式、已輸出的檔案
    raw_<模型>.json Whisper 辨識結果；改歌詞後重新對時不用再辨識一次
    jobs/           背景工作狀態
- 一句字幕：{text, start, end, chars, low}
    chars = 每個字單位（見 tokens）的 [開始, 結束]；數量對不上文字就改用平均分配
    low   = 沒把握，畫面會請使用者優先檢查
- 字幕用 Pillow 畫好再疊到影片上，不靠 FFmpeg 的 libass：各版本 FFmpeg 都能用，
  字型沿用 portable.choose_cjk_font 的缺字檢驗，外觀也和 MV Studio 做的 MV 一致。
"""

import importlib.util
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path

from PIL import Image, ImageDraw

from lib import jobs as jobs_lib
from lib import portable, song_order, store
from lib.fs_browser import AUDIO_EXTS, VIDEO_EXTS
from lib.lyrics import format_srt_timestamp

ROOT = Path(__file__).resolve().parents[2]
ID_RE = re.compile(r"^sub_[0-9a-f]{10}$")
MODELS = ("small", "medium", "large")
MEDIA_EXTS = AUDIO_EXTS | VIDEO_EXTS | {".webm", ".avi"}

STYLE_DEFAULT = {"mode": "plain", "size": "m", "position": "bottom", "color": "teal"}
SIZES = {"s": 0.060, "m": 0.078, "l": 0.096}       # 字高占畫面基準高度的比例；m 與 MV 成片相同
COLORS = {"teal": "#7FD6CC", "yellow": "#FFD54A", "pink": "#FF9EC7", "blue": "#8EC5FF"}  # KTV 已唱顏色
KTV_LEAD = 1.0          # KTV：唱之前先顯示幾秒，讓人看得到要唱什麼
JOIN_GAP = 1.5          # 與下一句相隔不到這個秒數就連著顯示，避免一閃一閃
TAIL = 0.5              # 唱完後多留的時間
MIN_SHOW = 1.0
OVERLAY_FPS = 30
PREVIEW_SECONDS = 15


# ─────────────────────────────────────────────────────────────
# 解析
# ─────────────────────────────────────────────────────────────

def read_text(path) -> str:
    raw = Path(path).read_bytes()
    for enc in ("utf-8-sig", "utf-16") if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else ("utf-8-sig", "cp950", "gb18030"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="ignore")


def _clean(t) -> str:
    return re.sub("[\u200b\u2060\ufeff]", "", str(t or "")).replace("\r\n", "\n").replace("\r", "\n")


def line(text, start=None, end=None, chars=None, low=False) -> dict:
    return {"text": text, "start": start, "end": end, "chars": chars, "low": bool(low)}


def parse_lyrics(text) -> list[str]:
    """一行一句；空行與 [副歌]、(間奏) 這類整行標記略過。"""
    out = []
    for s in _clean(text).split("\n"):
        s = s.strip()
        if s and not re.fullmatch(r"\[[^\]]*\]", s) and not re.fullmatch(r"[（(][^）)]*[）)]", s):
            out.append(s)
    return out


def _stamp(s):
    m = re.fullmatch(r"(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})", s.strip())
    if not m:
        return None
    return round(int(m[1] or 0) * 3600 + int(m[2]) * 60 + int(m[3]) + int(m[4].ljust(3, "0")) / 1000, 3)


def parse_srt(text) -> list[dict]:
    out = []
    for block in re.split(r"\n[ \t]*\n+", _clean(text).strip()):
        rows = block.split("\n")
        at = next((i for i, r in enumerate(rows) if "-->" in r), -1)
        if at < 0:
            continue
        a, b = rows[at].split("-->", 1)
        s, e = _stamp(a), _stamp((b.strip().split() or [""])[0])
        body = " ".join(filter(None, (re.sub(r"<[^>]+>", "", r).strip() for r in rows[at + 1:])))
        if s is not None and body:
            out.append(line(body, s, e if e and e > s else None))
    return _finish(out)


def parse_lrc(text) -> list[dict]:
    rows = []
    for r in _clean(text).split("\n"):
        tags = re.findall(r"\[(\d{1,3}:\d{2}(?:[.:]\d{1,3})?)\]", r)
        body = re.sub(r"<\d+:\d+[.:]\d+>", "", re.sub(r"\[[^\]]*\]", "", r)).strip()
        for t in tags:
            m, s = t.split(":", 1)
            rows.append((int(m) * 60 + float(s.replace(":", ".")), body))
    rows.sort(key=lambda x: x[0])
    out = []
    for i, (t, body) in enumerate(rows):
        if body:
            out.append(line(body, round(t, 3), round(rows[i + 1][0], 3) if i + 1 < len(rows) and not rows[i + 1][1] else None))
    return _finish(out)


def parse_ass(text) -> list[dict]:
    """讀 ASS；有 \\k／\\kf／\\ko 就保留逐字時間。原檔的字型、顏色、特效不沿用。"""
    out = []
    for r in _clean(text).split("\n"):
        if not r.startswith("Dialogue:"):
            continue
        f = r[9:].split(",", 9)
        if len(f) < 10:
            continue
        s, e, body = _stamp(f[1]), _stamp(f[2]), f[9].replace("\\N", " ").replace("\\n", " ").replace("\\h", " ")
        if s is None or e is None or e <= s:
            continue
        plain, spans, t = "", [], s   # spans：[(起始字元位置, 開始, 結束)]
        for tag, txt in re.findall(r"(\{[^}]*\})?([^{]*)", body):
            k = re.search(r"\\(?:kf|ko|K|k)(\d+)", tag or "")
            if k:
                d = int(k[1]) / 100
                spans.append((len(plain), t, t + d))
                t += d
            plain += txt
        text_ = plain.strip()
        if not text_:
            continue
        chars = None
        if spans:
            lead = len(plain) - len(plain.lstrip())
            chars, pos = [], 0
            for tok in tokens(text_):
                hit = [x for x in spans if x[0] - lead <= pos]
                a, b = (hit[-1][1], hit[-1][2]) if hit else (s, s)
                chars.append([round(a, 3), round(b, 3)])
                pos += len(tok)
        out.append(line(text_, s, e, chars))
    out.sort(key=lambda x: x["start"])
    return _finish(out)


def parse_subtitle_file(path) -> list[dict]:
    ext, text = Path(path).suffix.lower(), read_text(path)
    lines = {".srt": parse_srt, ".lrc": parse_lrc, ".ass": parse_ass}.get(ext, lambda t: [])(text)
    if not lines and "-->" in text:
        lines = parse_srt(text)
    if not lines:
        raise ValueError("這個檔案裡找不到有時間的字幕，請選 SRT、LRC 或 ASS 檔")
    return lines


def _is_cjk(c) -> bool:
    return "\u3040" <= c <= "\u30ff" or "\u3400" <= c <= "\u9fff" or "\uf900" <= c <= "\ufaff" or c >= "\U00020000"


_WORD = r"[A-Za-z0-9\u00c0-\u024f'’-]+"


def tokens(text) -> list[str]:
    """逐字單位：中日文一字一單位，英數以單字為單位；標點與空白併入前一單位。串起來等於原文。"""
    out, lead = [], ""
    for s in re.findall(_WORD + r"|.", str(text), flags=re.S):
        if re.match(r"[A-Za-z0-9\u00c0-\u024f]", s) or _is_cjk(s) or s.isalnum():
            out.append(lead + s)
            lead = ""
        elif out:
            out[-1] += s
        else:
            lead += s
    if lead and not out:
        out.append(lead)
    return out


def _weight(tok) -> int:
    w = re.search(_WORD, tok)
    return max(1, round(len(w[0]) / 3)) if w and w[0].isascii() else 1


def char_times(l) -> list[list[float]]:
    """這一句每個字單位的時間；沒有逐字資料就依字數平均分配。"""
    tk, ch = tokens(l["text"]), l.get("chars")
    if ch and len(ch) == len(tk):
        return ch
    total, acc, out = sum(map(_weight, tk)) or 1, 0, []
    s, d = l["start"], l["end"] - l["start"]
    for t in tk:
        a = acc
        acc += _weight(t)
        out.append([s + d * a / total, s + d * acc / total])
    return out


def _finish(lines, duration=0) -> list[dict]:
    """補上沒有的結束時間、去掉重疊；回傳新的清單（依開始時間排序）。"""
    lines = sorted((dict(x) for x in lines if x.get("start") is not None), key=lambda x: x["start"])
    for i, l in enumerate(lines):
        nxt = lines[i + 1]["start"] if i + 1 < len(lines) else (duration or float("inf"))
        sing = min(8.0, max(2.0, 0.45 * len(tokens(l["text"]))))
        end = l.get("end")
        if end is None or end <= l["start"]:
            end = nxt if nxt - l["start"] <= 6 else l["start"] + sing
        l["end"] = round(max(l["start"] + 0.05, min(end, nxt)), 3)
        l["start"] = round(l["start"], 3)
    return lines


def normalize(lines, duration=0) -> list[dict]:
    """檢查前端送來的字幕：型別、長度、時間範圍。"""
    if not isinstance(lines, list) or len(lines) > 3000:
        raise ValueError("字幕資料格式不正確")
    out = []
    for x in lines:
        text = re.sub(r"\s+", " ", _clean(x.get("text"))).strip()[:200]
        if not text:
            continue
        s, e = float(x["start"]), float(x["end"])
        if not (0 <= s < 86400 and 0 <= e < 86400):
            raise ValueError("字幕時間超出範圍")
        ch = x.get("chars")
        if ch is not None:
            ch = [[round(float(a), 3), round(float(b), 3)] for a, b in ch]
            if len(ch) != len(tokens(text)):
                ch = None
        l = line(text, s, e, ch, x.get("low"))
        if isinstance(x.get("grp"), int) and x.get("sec"):
            l.update(grp=x["grp"], sec=str(x["sec"])[:30], auto=bool(x.get("auto")))
        out.append(l)
    return _finish(out, duration)


# ─────────────────────────────────────────────────────────────
# 自動對時
# ─────────────────────────────────────────────────────────────

def _main_cluster(hits, gap=2.5):
    """同一句的字不會隔太久；被錯配到別段的零星字會讓開始時間跑掉，只留字數最多的一群。"""
    groups = [[hits[0]]]
    for h in hits[1:]:
        (groups[-1].append(h) if h[1] - groups[-1][-1][2] <= gap else groups.append([h]))
    return max(groups, key=len)


def align(lyrics: list[str], raw: dict, duration=0) -> list[dict]:
    """把辨識結果對到正確歌詞。沒對到的句子用前後句推估並標成 low，不會漏掉任何一句。"""
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))
    import align_lyrics_dp as dp
    T = dp.build_chars_from_words(raw.get("segments") or [])
    if not T:
        raise ValueError("聽不到歌聲或人聲。請確認檔案有聲音，或換一個人聲較清楚的版本。")
    L, pairs = dp.align_pairs(lyrics, T)
    per = {}     # 句 → [(句內第幾個字, 開始, 結束, 是否真的對上)]
    first, seen = {}, 0
    for i, (_, li) in enumerate(L):
        first.setdefault(li, i)
    for a, b in pairs:
        if a is not None and b is not None:
            c, li = L[a]
            per.setdefault(li, []).append((a - first[li], T[b]["start"], T[b]["end"], dp.score_match(c, T[b]["char"]) > 0))
    count = {}
    for _, li in L:
        count[li] = count.get(li, 0) + 1

    out = []
    for li, text in enumerate(lyrics):
        hits = per.get(li) or []
        good = sum(1 for h in hits if h[3])
        if good == 0:
            out.append(line(text, low=True))
            continue
        hits = _main_cluster(hits)
        good = sum(1 for h in hits if h[3])
        if good == 0:
            out.append(line(text, low=True))
            continue
        s, e = hits[0][1], hits[-1][2]
        n = count[li]
        # 頭尾沒對到的字：依這句的速度往外推一點
        per_char = (e - s) / max(1, hits[-1][0] - hits[0][0] + 1)
        per_char = min(0.6, max(0.08, per_char))
        s = max(0.0, s - min(0.6, per_char * hits[0][0]))
        e = e + min(1.5, per_char * (n - 1 - hits[-1][0]))
        l = line(text, s, e, low=good / n < 0.5)
        l["_hits"], l["_n"] = hits, n
        out.append(l)
    _fill_missing(out, duration)
    _settle(out, duration)
    return out


def _fill_missing(out, duration):
    n, i = len(out), 0
    while i < n:
        if out[i]["start"] is not None:
            i += 1
            continue
        j = i
        while j < n and out[j]["start"] is None:
            j += 1
        w = [max(1, len(tokens(x["text"]))) for x in out[i:j]]
        need = sum(w) * 0.45
        lo = out[i - 1]["end"] if i else 0.0
        hi = out[j]["start"] if j < n else (duration or lo + need)
        if i == 0 and j < n:                    # 開頭漏掉的句子緊貼在第一句之前
            lo = max(0.0, hi - need)
        elif hi - lo > need:                    # 空檔很長（間奏）：靠近前一句
            hi = lo + need
        if hi <= lo:
            hi = lo + 0.3 * len(w)
        t = lo
        for k, x in enumerate(out[i:j]):
            x["start"], t = t, t + (hi - lo) * w[k] / sum(w)
            x["end"] = t
        i = j


def _settle(out, duration):
    """時間遞增、不重疊、不閃爍，並算出每個字的時間。"""
    for a, b in zip(out, out[1:]):
        if b["start"] < a["start"] + 0.1:
            b["start"] = a["start"] + 0.1
            b["low"] = True
        a["end"] = max(a["start"] + 0.05, min(a["end"], b["start"]))
        b["end"] = max(b["end"], b["start"] + 0.05)
    for i, l in enumerate(out):
        nxt = out[i + 1]["start"] if i + 1 < len(out) else (duration or l["end"] + TAIL)
        l["chars"] = _char_times_from_hits(l)
        end = nxt if nxt - l["end"] <= JOIN_GAP else l["end"] + TAIL
        l["end"] = round(max(l["start"] + 0.05, min(max(end, l["start"] + MIN_SHOW), max(nxt, l["start"] + 0.05))), 3)
        l["start"] = round(l["start"], 3)


def _char_times_from_hits(l):
    hits, n = l.pop("_hits", None), l.pop("_n", 0)
    s, e = l["start"], l["end"]
    if not hits or not n:
        return None
    # 每個字的開始時間：對到的用辨識結果，沒對到的內插
    known = {0: s, n: e}
    for k, a, _, _ in hits:
        if 0 < k < n:
            known[k] = min(e, max(s, a))
    ks, starts, last = sorted(known), [], s
    for k in range(n + 1):
        if k in known:
            v = known[k]
        else:
            lo = max(x for x in ks if x < k)
            hi = min(x for x in ks if x > k)
            v = known[lo] + (known[hi] - known[lo]) * (k - lo) / (hi - lo)
        last = max(last, v)
        starts.append(last)
    out, pos = [], 0
    for tok in tokens(l["text"]):
        m = sum(1 for c in tok if c.isalnum() or "\u4e00" <= c <= "\u9fff")
        out.append([round(starts[min(pos, n)], 3), round(starts[min(pos + m, n)], 3)])
        pos += m
    return out


# ─────────────────────────────────────────────────────────────
# 字幕檔輸出
# ─────────────────────────────────────────────────────────────

def _sung_end(l) -> float:
    return min(l["end"], char_times(l)[-1][1]) if l.get("chars") else l["end"]


def display_start(lines, i) -> float:
    prev = lines[i - 1]["end"] if i else 0.0
    return max(min(prev, lines[i]["start"]), lines[i]["start"] - KTV_LEAD)


def to_srt(lines) -> str:
    return "\n".join(f"{i}\n{format_srt_timestamp(l['start'])} --> {format_srt_timestamp(l['end'])}\n{l['text']}\n"
                     for i, l in enumerate(lines, 1))


def to_lrc(lines, title="") -> str:
    def st(t):
        c = max(0, round(t * 100))
        return f"[{c // 6000:02d}:{c // 100 % 60:02d}.{c % 100:02d}]"
    # 不要把含反斜線的運算式寫進 f-string：Python 3.12 以前是語法錯誤
    clean = re.sub(r"[\[\]]", " ", title or "").strip()
    out = [f"[ti:{clean}]"] if clean else []
    for i, l in enumerate(lines):
        out.append(st(l["start"]) + l["text"])
        if i + 1 == len(lines) or lines[i + 1]["start"] - l["end"] > 0.5:
            out.append(st(l["end"]))
    return "\n".join(out) + "\n"


def to_ass(lines, title="", color="teal") -> str:
    def st(t):
        c = max(0, round(t * 100))
        return f"{c // 360000}:{c // 6000 % 60:02d}:{c // 100 % 60:02d}.{c % 100:02d}"
    h = COLORS.get(color, COLORS["teal"])
    bgr = h[5:7] + h[3:5] + h[1:3]
    head = ["[Script Info]", f"Title: {re.sub(chr(10), ' ', title) or 'KTV'}", "ScriptType: v4.00+", "PlayResX: 1920", "PlayResY: 1080",
            "WrapStyle: 0", "ScaledBorderAndShadow: yes", "", "[V4+ Styles]",
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, "
            "ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
            f"Style: KTV,Noto Sans TC,84,&H00{bgr},&H00FFFFFF,&H00101010,&H80000000,-1,0,0,0,100,100,2,0,1,6,2,2,80,80,80,1", "",
            "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"]
    ev = []
    for i, l in enumerate(lines):
        ds = display_start(lines, i)
        used, body = round(ds * 100), ""
        for tok, (a, b) in zip(tokens(l["text"]), char_times(l)):
            wait = max(0, round(a * 100) - used)     # 還沒唱到（前奏、換氣）：空白的 \k 只等待
            if wait:
                body += f"{{\\k{wait}}}"
                used += wait
            k = max(0, round(b * 100) - used)
            used += k
            body += f"{{\\kf{k}}}" + tok.replace("\\", "＼").replace("{", "｛").replace("}", "｝")
        ev.append(f"Dialogue: 0,{st(ds)},{st(l['end'])},KTV,,0,0,0,,{body}")
    return "\n".join(head + ev) + "\n"


# ─────────────────────────────────────────────────────────────
# 把字幕畫到畫面上
# ─────────────────────────────────────────────────────────────

class Overlay:
    """把某個時間點的字幕畫成一條透明橫幅（寬＝影片寬）；同樣的畫面會重複使用。"""

    def __init__(self, width, height, lines, style):
        self.w, self.h, self.lines = width, height, lines
        self.style = {**STYLE_DEFAULT, **(style or {})}
        self.ktv = self.style["mode"] == "ktv"
        base = min(height, width * 0.9)           # 直式影片以寬度為準，字才不會過大
        self.size = max(14, round(base * SIZES.get(self.style["size"], SIZES["m"])))
        self.stroke = max(2, round(self.size * 7 / 84))
        self.choice = portable.choose_cjk_font("".join(l["text"] for l in lines))
        if self.choice is None:
            raise ValueError("找不到中文字型，字幕會變成方框。請先執行 mvctl fonts 下載字型。")
        if self.choice.missing:
            raise ValueError(f"字型缺少這些字：{''.join(self.choice.missing)}。請先執行 mvctl fonts 下載字型。")
        self.color = COLORS.get(self.style["color"], COLORS["teal"])
        self.max_w = int(width * 0.92) - 2 * self.stroke
        self.fonts, self._cache = {}, {}
        self.row_h = round(self.size * 1.32)
        self.strip_h = (self.row_h * 2 + 2 * self.stroke + 3) // 2 * 2
        margin = round(height * (0.14 if height > width else 0.075))
        y = margin if self.style["position"] == "top" else height - margin - self.strip_h
        self.y = max(0, min(height - self.strip_h, y)) // 2 * 2
        self.blank = bytes(width * self.strip_h * 4)
        self._last = (None, self.blank)
        self.windows = [(display_start(lines, i) if self.ktv else l["start"], l["end"]) for i, l in enumerate(lines)]
        self._i = 0

    def _font(self, size):
        if size not in self.fonts:
            self.fonts[size] = self.choice.load(size)
        return self.fonts[size]

    def _wrap(self, tk, font):
        """太長就分兩行，盡量等長、優先在空白或標點後面斷。回傳 [[起, 迄)…]"""
        if font.getlength("".join(tk).rstrip()) <= self.max_w or len(tk) < 2:
            return [(0, len(tk))]
        total, best = font.getlength("".join(tk)), None
        for k in range(1, len(tk)):
            a, b = font.getlength("".join(tk[:k]).rstrip()), font.getlength("".join(tk[k:]).rstrip())
            nice = not (tk[k - 1][-1].isalnum() or _is_cjk(tk[k - 1][-1]))
            cost = max(a, b) - (0.18 * total if nice else 0) + (1e6 if max(a, b) > self.max_w else 0)
            if best is None or cost < best[0]:
                best = (cost, k)
        return [(0, best[1]), (best[1], len(tk))]

    def _layout(self, i):
        if i in self._cache:
            return self._cache[i]
        tk = tokens(self.lines[i]["text"])
        size = self.size
        while True:
            font = self._font(size)
            rows = self._wrap(tk, font)
            widest = max(font.getlength("".join(tk[a:b]).rstrip()) for a, b in rows)
            if widest <= self.max_w or size <= 14:
                break
            size = max(14, min(size - 1, int(size * self.max_w / widest)))
        asc, desc = font.getmetrics()
        img = Image.new("RGBA", (self.w, self.strip_h), (0, 0, 0, 0))
        sung = Image.new("RGBA", img.size, (0, 0, 0, 0)) if self.ktv else None
        edges = []      # 每個字單位：(行, 左, 右)
        used = self.row_h * len(rows)
        top = self.stroke if self.style["position"] == "top" else self.strip_h - self.stroke - used
        for r, (a, b) in enumerate(rows):
            text = "".join(tk[a:b]).rstrip()
            x = (self.w - font.getlength(text)) / 2
            y = top + r * self.row_h + (self.row_h - (asc + desc)) / 2
            for im, fill in ((img, "white"), (sung, self.color)):
                if im is not None:
                    ImageDraw.Draw(im).text((x, y), text, font=font, fill=fill, stroke_width=self.stroke, stroke_fill="#101010")
            pre = ""
            for k in range(a, b):
                x0 = x + font.getlength(pre)
                pre += tk[k]
                edges.append((r, x0, x + font.getlength(pre.rstrip() if k == b - 1 else pre)))
        boxes = [(0, max(0, top + r * self.row_h - (self.stroke if r == 0 else 0)), self.w,
                  min(self.strip_h, top + (r + 1) * self.row_h + (self.stroke if r == len(rows) - 1 else 0))) for r in range(len(rows))]
        self._cache = {i: (img, sung, edges, boxes)}   # 只留目前這句，長片也不會吃光記憶體
        return self._cache[i]

    def index_at(self, t):
        if self._i >= len(self.windows) or (self.windows and t < self.windows[self._i][0]):
            self._i = 0
        while self._i < len(self.windows) and t >= self.windows[self._i][1]:
            self._i += 1
        return self._i if self._i < len(self.windows) and t >= self.windows[self._i][0] else -1

    def image(self, t):
        i = self.index_at(t)
        if i < 0:
            return None, None
        img, sung, edges, boxes = self._layout(i)
        if not self.ktv:
            return img, (i, 0, 0)
        row, x = 0, 0
        ct = char_times(self.lines[i])
        for (r, x0, x1), (a, b) in zip(edges, ct):
            if t < a:
                break
            row, x = r, round(x0 + (x1 - x0) * min(1, (t - a) / (b - a) if b > a else 1))
        if t >= ct[-1][1]:
            row, x = len(boxes) - 1, self.w      # 整句唱完：連描邊一起變色
        key = (i, row, x)
        if key == self._last[0]:
            return None, key
        if not x:
            return img, key
        out = img.copy()
        for r in range(row + 1):
            bx = boxes[r] if r < row else (0, boxes[r][1], min(self.w, x), boxes[r][3])
            if bx[2] > 0:
                out.paste(sung.crop(bx), bx[:2])
        return out, key

    def frame(self, t) -> bytes:
        img, key = self.image(t)
        if key is None:
            self._last = (None, self.blank)
            return self.blank
        if key != self._last[0]:
            self._last = (key, img.tobytes())
        return self._last[1]


# ─────────────────────────────────────────────────────────────
# FFmpeg
# ─────────────────────────────────────────────────────────────

def _run(cmd, **kw):
    return subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, **kw)


def probe(path) -> dict:
    """影音資訊；寬高是轉正後（手機直拍的旋轉標記已套用）的尺寸。"""
    if not shutil.which("ffprobe"):
        raise ValueError("這台電腦還沒有 FFmpeg。請先安裝，再執行 mvctl doctor 檢查。")
    r = _run(["ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)])
    try:
        d = json.loads(r.stdout.decode("utf-8", "replace"))
    except ValueError:
        d = {}
    streams = d.get("streams") or []
    fmt = d.get("format") or {}
    v = next((s for s in streams if s.get("codec_type") == "video" and not (s.get("disposition") or {}).get("attached_pic")), None)
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not v and not a:
        raise ValueError("讀不到這個檔案的影音內容，檔案可能損壞或格式不支援")
    info = {"duration": float(fmt.get("duration") or (v or a).get("duration") or 0), "has_audio": bool(a), "has_video": bool(v),
            "audio_codec": (a or {}).get("codec_name", ""), "bit_rate": int(fmt.get("bit_rate") or 0)}
    if v:
        w, h, rot = int(v["width"]), int(v["height"]), 0
        for sd in v.get("side_data_list") or []:
            rot = rot or int(float(sd.get("rotation") or 0))
        rot = rot or int(float((v.get("tags") or {}).get("rotate") or 0))
        if abs(rot) % 180 == 90:
            w, h = h, w
        info.update(width=w, height=h, hdr=v.get("color_transfer") in ("smpte2084", "arib-std-b67"))
    return info


_filters_cache = None


def _has_filter(name) -> bool:
    global _filters_cache
    if _filters_cache is None:
        _filters_cache = _run(["ffmpeg", "-hide_banner", "-filters"]).stdout.decode("utf-8", "replace")
    return f" {name} " in _filters_cache


def _pre_filter(info, log=lambda s: None) -> str:
    """HDR（iPhone 預設）轉成一般色彩，否則輸出會灰濛濛；同時確保寬高是偶數。"""
    fs = []
    if info.get("hdr"):
        if _has_filter("zscale") and _has_filter("tonemap"):
            fs += ["zscale=t=linear:npl=203", "format=gbrpf32le", "zscale=p=bt709", "tonemap=hable:desat=0", "zscale=t=bt709:m=bt709:r=tv", "format=yuv420p"]
            log("這支影片是 HDR，會轉成一般色彩，在各種裝置上看起來才一致。")
        else:
            log("⚠️ 這支影片是 HDR，但這台電腦的 FFmpeg 不能轉換色彩，輸出後顏色可能偏淡。")
    if info["width"] % 2 or info["height"] % 2:
        fs.append("crop=trunc(iw/2)*2:trunc(ih/2)*2")
    return ",".join(fs) or "null"


def still(path, lines, style, t) -> bytes:
    """某個時間點加上字幕的畫面（JPEG），給挑樣式用。"""
    info = probe(path)
    w, h = info["width"] // 2 * 2, info["height"] // 2 * 2
    t = max(0.0, min(t, max(0.0, info["duration"] - 0.1)))
    r = _run(["ffmpeg", "-v", "error", "-ss", f"{t:.3f}", "-i", str(path), "-frames:v", "1", "-vf", _pre_filter(info) + ",format=rgb24",
              "-f", "rawvideo", "-"])
    if len(r.stdout) < w * h * 3:
        raise ValueError("讀不到這個時間點的畫面")
    img = Image.frombytes("RGB", (w, h), r.stdout[:w * h * 3]).convert("RGBA")
    ov = Overlay(w, h, lines, style)
    band, _ = ov.image(t)
    if band is not None:
        img.alpha_composite(band, (0, ov.y))
    img = img.convert("RGB")
    img.thumbnail((1280, 1280))
    import io
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=86)
    return buf.getvalue()


class Cancelled(Exception):
    pass


def burn(video, lines, style, output, ctx, start=0.0, seconds=None) -> dict:
    """把字幕疊到影片上並輸出 MP4；聲音原封不動（格式不相容時才轉 AAC）。"""
    if not shutil.which("ffmpeg"):
        raise ValueError("這台電腦還沒有 FFmpeg。請先安裝，再執行 mvctl doctor 檢查。")
    info = probe(video)
    if not info["has_video"]:
        raise ValueError("這是聲音檔，沒有畫面可以加字幕。請選影片檔，或只輸出字幕檔。")
    if not lines:
        raise ValueError("還沒有字幕")
    w, h = info["width"] // 2 * 2, info["height"] // 2 * 2
    dur = max(0.0, info["duration"] - start)
    if seconds:
        dur = min(dur, seconds)
    ov = Overlay(w, h, lines, style)
    ctx.log(f"字型：{ov.choice}")
    pre = _pre_filter(info, ctx.log)
    kbps = min(45000, max(6000, round(info["bit_rate"] / 1000 * 1.15)))
    if h * w <= 1280 * 720:
        kbps = min(kbps, 12000)
    enc = portable.final_encoder_args(f"{kbps}k")
    cpu = ["-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p"]
    if "libx264" in enc:
        enc = cpu
    copy_ok = info["audio_codec"] in ("aac", "mp3", "alac", "ac3", "eac3")
    aac = ["-c:a", "aac", "-b:a", "256k"]
    tries = [(enc, ["-c:a", "copy"] if copy_ok else aac)]
    if enc != cpu:
        tries.append((cpu, tries[0][1]))
    if copy_ok:
        tries.append((cpu, aac))
    output = Path(output)
    part = output.with_name(output.stem + ".part" + output.suffix)
    err = ""
    try:
        for n, (venc, aenc) in enumerate(tries):
            if n:
                ctx.log("換一種編碼方式重試…")
            err = _burn_once(video, ov, pre, venc, aenc, part, ctx, start, dur, seconds)
            if not err:
                break
        else:
            raise RuntimeError("輸出影片失敗：" + err[-400:])
        os.replace(part, output)
    finally:
        if part.exists():
            part.unlink()
    return {"output": str(output), "width": w, "height": h, "seconds": round(dur, 2)}


def _burn_once(video, ov, pre, venc, aenc, part, ctx, start, dur, seconds) -> str:
    cmd = ["ffmpeg", "-y", "-v", "error", "-nostats"]
    if start > 0:
        cmd += ["-ss", f"{start:.3f}"]
    if seconds:
        cmd += ["-t", f"{dur:.3f}"]
    cmd += ["-i", str(video), "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{ov.w}x{ov.strip_h}", "-r", str(OVERLAY_FPS), "-i", "pipe:0",
            "-filter_complex", f"[0:v:0]{pre}[b];[b][1:v]overlay=0:{ov.y}:eof_action=pass,format=yuv420p[v]",
            "-map", "[v]", "-map", "0:a:0?", *venc, *aenc, "-movflags", "+faststart", str(part)]
    total = max(1, int(dur * OVERLAY_FPS) + 1)
    with tempfile.TemporaryFile() as elog:
        p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=elog)
        try:
            for f in range(total):
                try:
                    p.stdin.write(ov.frame(start + (f + 0.5) / OVERLAY_FPS))
                except (BrokenPipeError, OSError):
                    break
                if f % 45 == 0:
                    if ctx.is_cancelled():
                        raise Cancelled("已取消")
                    ctx.progress(f, total, "輸出影片")
            try:
                p.stdin.close()
            except (BrokenPipeError, OSError):
                pass
            while p.poll() is None:
                if ctx.is_cancelled():
                    raise Cancelled("已取消")
                time.sleep(0.2)
        finally:
            if p.poll() is None:
                p.kill()
                p.wait()
        elog.seek(0)
        msg = elog.read().decode("utf-8", "replace").strip()
    if p.returncode == 0:
        ctx.progress(total, total, "完成")
        return ""
    ctx.log(msg[-600:])
    return msg or f"FFmpeg 結束碼 {p.returncode}"


def transcribe(media, lyrics_file, model, out_json, ctx, python=sys.executable):
    """在獨立行程執行 Whisper：結束後記憶體會全部釋放，也能隨時取消。"""
    if importlib.util.find_spec("whisper") is None:
        raise ValueError("這台電腦還沒安裝語音辨識（openai-whisper）。請重新執行安裝程式，或請 AI 助理用安裝提示詞更新。")
    cmd = [python, str(ROOT / "align_lyrics_dp.py"), str(media), str(lyrics_file), "--model", model, "--transcribe-only", str(out_json)]
    env = {**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"}
    p = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace", env=env)
    tail, state = [], {"pct": 0, "phase": "準備語音辨識"}

    def reader():
        for ln in p.stdout:     # tqdm 用 \r 更新，文字模式會自動切成一行一行
            ln = ln.strip()
            m = re.search(r"(\d+)%\|", ln)
            if m:
                state.update(pct=int(m[1]), phase="下載語音模型（只有第一次）" if re.search(r"[MG]i?B?/s|iB/", ln) else "聽歌曲、找歌詞")
            elif ln:
                tail.append(ln)
                del tail[:-40]
    th = threading.Thread(target=reader, daemon=True)
    th.start()
    try:
        while p.poll() is None:
            if ctx.is_cancelled():
                raise Cancelled("已取消")
            ctx.progress(state["pct"], 100, state["phase"])
            time.sleep(1)
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
    th.join(timeout=5)
    if p.returncode != 0 or not Path(out_json).exists():
        ctx.log("\n".join(tail[-15:]))
        last = next((x for x in reversed(tail) if x), "")
        hint = "下載語音模型失敗，請確認網路後再試一次。" if re.search(r"urlopen|URLError|HTTPError|ssl|SHA256", " ".join(tail), re.I) else \
               "記憶體不足，請改用「快速」再試一次。" if re.search(r"MemoryError|out of memory|Killed", " ".join(tail), re.I) or p.returncode in (-9, 137) else last
        raise RuntimeError(f"語音辨識失敗：{hint}")


# ─────────────────────────────────────────────────────────────
# 存取
# ─────────────────────────────────────────────────────────────

_lock = threading.RLock()


def folder(sid) -> Path:
    if not ID_RE.match(str(sid)):
        raise FileNotFoundError("找不到這份字幕")
    return store.PROJECTS_DIR / sid


def load(sid) -> dict:
    f = folder(sid) / "subtitle.json"
    if not f.exists():
        raise FileNotFoundError("找不到這份字幕")
    return json.loads(f.read_text(encoding="utf-8"))


def _write(d):
    f = folder(d["id"]) / "subtitle.json"
    tmp = f.with_suffix(".part")
    tmp.write_text(json.dumps(d, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, f)
    return d


def update(sid, **patch) -> dict:
    with _lock:
        d = load(sid)
        d.update(patch)
        d["updated_at"] = store._now_tw()
        return _write(d)


def list_all() -> list[dict]:
    out = []
    if store.PROJECTS_DIR.exists():
        for f in store.PROJECTS_DIR.glob("sub_*/subtitle.json"):
            try:
                d = json.loads(f.read_text(encoding="utf-8"))
                if d.get("internal"):        # MV 專案內部使用，首頁只列 MV 本身
                    continue
            except (OSError, ValueError):
                continue
            if not d.get("archived"):
                st = jobs_lib.read_status(f.parent / "jobs" / "align.json") if (f.parent / "jobs" / "align.json").exists() else {}
                running = st.get("status") == "running" and jobs_lib.is_running(f.parent / "jobs" / "align.json")
                pr = st.get("progress") or {}
                out.append({k: d.get(k) for k in ("id", "name", "updated_at", "has_video", "duration")} | {
                    "count": len(d.get("lines") or []), "low": sum(1 for l in d.get("lines") or [] if l.get("low")),
                    "outputs": len(d.get("outputs") or []), "burned": any(o["kind"] == "video" for o in d.get("outputs") or []),
                    "aligning": running, "pct": round(100 * (pr.get("done") or 0) / (pr.get("total") or 100)) if running else None})
    return sorted(out, key=lambda x: x["updated_at"] or "", reverse=True)


def clean_order(text, order):
    """唱的順序：None＝讓電腦判斷；否則是段落編號的清單。"""
    if order is None:
        return None
    n = len(song_order.split_parts(text)[0])
    if not isinstance(order, list) or not order or len(order) > 200 or not all(isinstance(x, int) and 0 <= x < n for x in order):
        raise ValueError("唱的順序和歌詞對不上，請重新排一次")
    return order


def create(media, lyrics_text="", sub_file="", order=None) -> dict:
    p = Path(str(media or "").strip()).expanduser()
    if not str(media or "").strip() or not p.is_file():
        raise ValueError("找不到影片或歌曲檔，請重新選擇")
    if p.suffix.lower() not in MEDIA_EXTS:
        raise ValueError("請選影片（mp4、mov…）或歌曲（mp3、m4a、wav…）")
    info = probe(p)
    lines, lyrics = [], parse_lyrics(lyrics_text)
    if sub_file:
        sf = Path(str(sub_file)).expanduser()
        if not sf.is_file():
            raise ValueError("找不到字幕檔，請重新選擇")
        lines = parse_subtitle_file(sf)
        lyrics = [l["text"] for l in lines]
    elif not lyrics:
        raise ValueError("請貼上歌詞，一行一句")
    elif not info["has_audio"]:
        raise ValueError("這支影片沒有聲音，無法自動對時。請改用已經有時間的字幕檔。")
    order = None if sub_file else clean_order(lyrics_text, order)
    sid = f"sub_{uuid.uuid4().hex[:10]}"
    folder(sid).mkdir(parents=True)
    now = store._now_tw()
    return _write({"id": sid, "name": p.stem, "media": str(p.resolve()), "lyrics": lyrics, "lyrics_text": "" if sub_file else _clean(lyrics_text), "order": order, "lines": lines, "style": dict(STYLE_DEFAULT),
                   "source": "file" if sub_file else "lyrics", "outputs": [], "created_at": now, "updated_at": now,
                   **{k: info.get(k) for k in ("duration", "has_audio", "has_video", "width", "height", "hdr")}})


def job_path(sid, kind) -> Path:
    d = folder(sid) / "jobs"
    d.mkdir(exist_ok=True)
    return d / f"{kind}.json"


def request_cancel(sid, kind):
    jobs_lib.cancel_job(job_path(sid, kind))


def job_view(sid) -> dict:
    out = {}
    for kind in ("align", "burn"):
        jp = job_path(sid, kind)
        st = jobs_lib.read_status(jp)
        if st["status"] == "running" and not jobs_lib.is_running(jp):
            st = {**st, "status": "error", "error": "上次還沒做完就關閉了 MV Studio，請再按一次。"}
        out[kind] = {k: st.get(k) for k in ("status", "progress", "error", "result")} | {"log": (st.get("log") or [])[-30:]}
    return out


def do_align(sid, model, ctx, python=sys.executable) -> dict:
    """辨識（同一個模型只做一次）→ 對齊 → 寫回字幕。"""
    if model not in MODELS:
        raise ValueError("沒有這個辨識品質")
    d = load(sid)
    media = Path(d["media"])
    if not media.is_file():
        raise ValueError("找不到原本的影片或歌曲，可能被移動或改名了")
    raw = folder(sid) / f"raw_{model}.json"
    if not raw.exists():
        lf = folder(sid) / "lyrics.txt"
        lf.write_text("\n".join(d["lyrics"]), encoding="utf-8")
        transcribe(media, lf, model, raw, ctx, python)
    ctx.progress(100, 100, "對上每一句歌詞")
    raw = json.loads(raw.read_text(encoding="utf-8"))
    seq = sung_lines(d, raw)
    lines = align([x["text"] for x in seq], raw, d.get("duration") or 0)
    for l, x in zip(lines, seq):
        l.update(sec=x["sec"], grp=x["grp"], auto=x["auto"])
    update(sid, lines=lines, model=model)
    res = {"count": len(lines), "low": sum(1 for l in lines if l["low"]), "added": len({l["grp"] for l in lines if l["auto"]})}
    ctx.set_result(res)
    return res


def sung_lines(d, raw) -> list[dict]:
    """照「實際唱的順序」攤開歌詞：使用者排過就照他的；已經把重複的段落都貼出來就照貼的；否則由電腦判斷。"""
    text = d.get("lyrics_text") or "\n".join(d["lyrics"])
    parts, pasted = song_order.split_parts(text)
    if d.get("order"):
        return song_order.expand(parts, d["order"])
    if len(pasted) > len(parts):
        return song_order.expand(parts, pasted)
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))
    import align_lyrics_dp as dp
    T = dp.build_chars_from_words(raw.get("segments") or [])
    return song_order.guess(parts, [x["char"] for x in T], dp.score_match, [(x["start"], x["end"]) for x in T])


def _digest(path) -> str:
    return hashlib.sha1(Path(path).read_bytes()).hexdigest()


def for_project(pid, order=None) -> str:
    """MV 的「對時與檢查」共用同一套畫面：開（或沿用）這個專案的字幕。"""
    proj = store.get_project(pid)
    lt = proj.get("lyrics_text_file")
    text = Path(lt).read_text(encoding="utf-8", errors="replace") if lt and Path(lt).is_file() else ""
    srt = store.resolved_srt_file(proj)
    music = proj.get("music_file") or ""
    if not music or not Path(music).is_file():
        raise ValueError("請先在「收集素材」選好歌曲")
    sid = proj.get("from_subtitle")
    if sid:
        try:
            d = load(sid)
            same_song = Path(d["media"]).is_file() and (Path(d["media"]) == Path(music).resolve() or d["has_video"])
            touched = srt.is_file() and d.get("synced") != _digest(srt)      # 字幕在別的地方改過：以專案裡的為準
            new_text = not srt.is_file() and text.strip() and _clean(text) != (d.get("lyrics_text") or "")
            if same_song and not touched and not new_text:
                update(sid, project_id=pid)
                return sid
        except (FileNotFoundError, ValueError):
            pass
    if srt.is_file() and parse_srt(read_text(srt)):
        d = create(music, sub_file=str(srt))
    elif text.strip():
        d = create(music, text, order=order)
    else:
        raise ValueError("請先貼上歌詞")
    update(d["id"], project_id=pid, internal=True, name=proj.get("song_title") or proj["name"],
           synced=_digest(srt) if srt.is_file() else None)
    store.update_project(pid, {"from_subtitle": d["id"]})
    return d["id"]


def import_to_project(pid, path) -> int:
    """把使用者的字幕檔帶進 MV 專案（複製一份，不動原檔）。"""
    p = Path(str(path or "").strip()).expanduser()
    if not str(path or "").strip() or not p.is_file():
        raise ValueError("找不到字幕檔，請重新選擇")
    lines = parse_subtitle_file(p)
    if not lines:
        raise ValueError("這個檔案裡沒有字幕")
    proj, pdir = store.get_project(pid), store.project_dir(pid)
    (pdir / "generated.srt").write_text(to_srt(lines), encoding="utf-8")
    (pdir / "lyrics.txt").write_text("\n".join(l["text"] for l in lines) + "\n", encoding="utf-8")
    store.update_project(pid, {"srt_file": str(pdir / "generated.srt"), "lyrics_text_file": str(pdir / "lyrics.txt"), "from_subtitle": "",
                               "status": {**proj.get("status", {}), "lyrics_aligned": True}})
    return len(lines)


def to_project(sid) -> str:
    """把檢查好的字幕放回它的 MV 專案。原本的字幕檔若是使用者自己的檔案，不覆蓋。"""
    d = load(sid)
    if not d["lines"]:
        raise ValueError("還沒有字幕，請先完成對時")
    try:
        proj = store.get_project(d.get("project_id") or "")
    except FileNotFoundError:
        raise ValueError("找不到這份字幕所屬的 MV 專案")
    pdir = store.project_dir(proj["id"])
    (pdir / "generated.srt").write_text(to_srt(d["lines"]), encoding="utf-8")
    update(sid, synced=_digest(pdir / "generated.srt"))
    store.update_project(proj["id"], {"srt_file": str(pdir / "generated.srt"), "status": {**proj.get("status", {}), "lyrics_aligned": True}})
    return proj["id"]


def to_mv(sid) -> str:
    """用這份字幕開一個 MV 專案：歌曲、字幕、歌詞直接帶過去。"""
    d = load(sid)
    if not d["lines"]:
        raise ValueError("還沒有字幕，請先完成對時")
    media = Path(d["media"])
    if not media.is_file():
        raise ValueError("找不到原本的影片或歌曲，可能被移動或改名了")
    music = media
    if media.suffix.lower() not in AUDIO_EXTS:
        music = audio_proxy(sid)
    proj = store.create_project(d["name"], d["name"])
    pdir = store.project_dir(proj["id"])
    if music != media:                       # 影片：抽出聲音放進專案，不依賴原影片
        shutil.copyfile(music, pdir / f"{media.stem}.m4a")
        music = pdir / f"{media.stem}.m4a"
    (pdir / "lyrics.txt").write_text("\n".join(l["text"] for l in d["lines"]) + "\n", encoding="utf-8")
    srt = pdir / "generated.srt"
    srt.write_text(to_srt(d["lines"]), encoding="utf-8")
    store.update_project(proj["id"], {"music_file": str(music), "srt_file": str(srt), "lyrics_text_file": str(pdir / "lyrics.txt"), "from_subtitle": sid,
                                      "status": {**proj.get("status", {}), "lyrics_aligned": True}})
    update(sid, project_id=proj["id"], synced=_digest(srt))
    return proj["id"]


def unique_path(p: Path) -> Path:
    """不覆蓋既有檔案：已存在就加 (2)、(3)…"""
    if not p.exists():
        return p
    for n in range(2, 1000):
        q = p.with_name(f"{p.stem} ({n}){p.suffix}")
        if not q.exists():
            return q
    raise ValueError("同名檔案太多，請先整理資料夾")


def _add_output(sid, kind, path):
    with _lock:
        d = load(sid)
        outs = [o for o in d.get("outputs") or [] if o["path"] != str(path)]
        return update(sid, outputs=[{"kind": kind, "path": str(path), "at": store._now_tw()}] + outs[:19])


def export_files(sid, formats) -> list[str]:
    d = load(sid)
    if not d["lines"]:
        raise ValueError("還沒有字幕可以輸出")
    media, out = Path(d["media"]), []
    if not media.parent.is_dir():
        raise ValueError("原本的資料夾不見了，無法把字幕存在旁邊")
    make = {"srt": lambda: to_srt(d["lines"]), "lrc": lambda: to_lrc(d["lines"], d["name"]), "ass": lambda: to_ass(d["lines"], d["name"], d["style"].get("color"))}
    for f in formats:
        if f not in make:
            raise ValueError("沒有這種字幕格式")
        p = unique_path(media.with_name(f"{media.stem}{'_KTV' if f == 'ass' else ''}.{f}"))
        p.write_text(make[f](), encoding="utf-8")
        _add_output(sid, f, p)
        out.append(str(p))
    return out


def do_burn(sid, preview, ctx) -> dict:
    d = load(sid)
    media = Path(d["media"])
    if not media.is_file():
        raise ValueError("找不到原本的影片，可能被移動或改名了")
    if preview:
        first = d["lines"][0]["start"] if d["lines"] else 0
        start = max(0.0, first - 2) if preview is True else max(0.0, float(preview))
        res = burn(media, d["lines"], d["style"], folder(sid) / "preview.mp4", ctx, start=start, seconds=PREVIEW_SECONDS)
        res["preview"] = True
    else:
        out = unique_path(media.with_name(f"{media.stem}_{'KTV' if d['style']['mode'] == 'ktv' else '字幕'}.mp4"))
        res = burn(media, d["lines"], d["style"], out, ctx)
        _add_output(sid, "video", out)
    ctx.set_result(res)
    return res


def clean_style(s) -> dict:
    s = {**STYLE_DEFAULT, **(s if isinstance(s, dict) else {})}
    ok = {"mode": ("plain", "ktv"), "size": SIZES, "position": ("bottom", "top"), "color": COLORS}
    return {k: s[k] if s[k] in v else STYLE_DEFAULT[k] for k, v in ok.items()}


def audio_proxy(sid) -> Path:
    """瀏覽器播不了的影片（例如 HEVC）：抽出聲音給校對用。"""
    out = folder(sid) / "audio.m4a"
    if not out.exists():
        tmp = folder(sid) / "audio.part.m4a"
        r = _run(["ffmpeg", "-y", "-v", "error", "-i", load(sid)["media"], "-vn", "-map", "0:a:0", "-c:a", "aac", "-b:a", "160k", str(tmp)])
        if r.returncode != 0:
            raise ValueError("無法讀取這個檔案的聲音")
        os.replace(tmp, out)
    return out


def reveal(sid, path):
    """在檔案管理員顯示輸出檔；只接受這份字幕輸出過的檔案。"""
    if str(path) not in {o["path"] for o in load(sid).get("outputs") or []} or not Path(path).exists():
        raise ValueError("找不到這個檔案，可能已被移動")
    if portable.IS_MAC:
        subprocess.Popen(["open", "-R", str(path)])
    elif portable.IS_WIN:
        subprocess.Popen(f'explorer /select,"{Path(path)}"')
    else:
        subprocess.Popen(["xdg-open", str(Path(path).parent)])
