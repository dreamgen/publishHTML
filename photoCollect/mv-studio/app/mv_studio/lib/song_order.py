# -*- coding: utf-8 -*-
"""
歌詞段落與唱的順序。

歌詞只貼一次；歌曲會重複唱副歌。這裡把歌詞切成段落，再依語音辨識結果推出「實際唱的順序」。
做法：歌詞字元與辨識字元的動態規劃比對，但允許在一句唱完時跳到別段的開頭（要扣分），
因此只有真的聽到重複的內容時，跳回去才划算。
"""
import re

SKIP_HEARD = 0.6         # 聽到歌詞裡沒有的字（和聲、口白）
SKIP_LYRIC = 0.8         # 歌詞有、但沒聽到的字
JUMP = {(True, True): 4.0, (False, True): 7.0, (True, False): 8.0, (False, False): 10.0}   # (從段尾, 到段首) → 扣分
MIN_CHARS = 6            # 判定為重複至少要對上幾個字
MIN_RATIO = 0.6          # 判定為重複至少要對上幾成
MIN_PACE = 0.09          # 每個字至少幾秒；比這還快是語音辨識在尾奏「幻聽」，不是真的有唱


def split_parts(text):
    """回傳 (parts, order)。空行或 [副歌] 標記分段；內容相同的段落合併成一段，order 記錄貼上的順序。"""
    parts, order, name, buf = [], [], "", []

    def flush():
        nonlocal buf
        if not buf:
            return
        k = next((i for i, p in enumerate(parts) if p["lines"] == buf), -1)
        if k < 0:
            parts.append({"name": name, "lines": buf})
            k = len(parts) - 1
        order.append(k)
        buf = []

    fresh = False            # 標記後的第一段才用那個名稱；同一標記下再空行，接續成同名的下一段
    for s in str(text or "").replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        s = re.sub("[\u200b\u2060\ufeff]", "", s).strip()
        m = re.fullmatch(r"\[([^\]]*)\]", s)
        if m:
            flush()
            name, fresh = m[1].strip()[:20], True
        elif not s:
            if buf:
                flush()
                if fresh:
                    name, fresh = "", False
        elif not re.fullmatch(r"[（(][^）)]*[）)]", s):
            buf.append(re.sub(r"\s+", " ", s)[:200])
    flush()
    used = {}
    for i, p in enumerate(parts):
        base = p["name"] or f"第 {i + 1} 段"
        used[base] = used.get(base, 0) + 1
        p["name"] = base if used[base] == 1 else f"{base} {used[base]}"
    return parts, order


def expand(parts, order, auto=()):
    """依順序攤開成一句一句：[{text, sec, grp, auto}]"""
    out = []
    for g, k in enumerate(order):
        for t in parts[k]["lines"]:
            out.append({"text": t, "sec": parts[k]["name"], "grp": g, "auto": g in auto})
    return out


def guess(parts, heard, score, times=None):
    """
    依聽到的字推出唱的順序。heard：[字, …]；times：每個字的 (開始, 結束)；score(歌詞字, 聽到的字) → 分數（>0 表示對上）。
    回傳 expand() 同格式的清單；沒聽到的段落留在原本的位置，不會漏掉。
    """
    lines = [(pi, li, t) for pi, p in enumerate(parts) for li, t in enumerate(p["lines"])]
    chars, start, end = [], [], []
    for n, (_, _, t) in enumerate(lines):
        start.append(len(chars))
        chars += [(c, n) for c in t if c.isalnum()]
        end.append(len(chars))
    n, m = len(chars), len(heard)
    base = [{"text": t, "sec": parts[pi]["name"], "part": pi, "idx": k} for k, (pi, _, t) in enumerate(lines)]
    if not n or not m or n * m > 12_000_000:
        return _tag(base, parts)
    first = [li == 0 for _, li, _ in lines]
    last = [li == len(parts[pi]["lines"]) - 1 for pi, li, _ in lines]
    exits = [(end[k], last[k]) for k in range(len(lines)) if end[k] > start[k]]
    entries = [(start[k], first[k]) for k in range(len(lines)) if end[k] > start[k]]
    NEG = float("-inf")

    prev = [NEG] * (n + 1)
    back = [[None] * (n + 1)]             # 每格記錄來源：1 對上、2 跳過聽到的字、3 跳過歌詞字、(j) 從 j 跳過來
    prev[0] = 0.0
    for s, f in entries:
        if s:
            prev[s] = -JUMP[(True, f)]
    cache = {}
    for i in range(1, m + 1):
        h, cur, bk = heard[i - 1], [NEG] * (n + 1), [0] * (n + 1)
        for j in range(n + 1):
            v, b = prev[j] - SKIP_HEARD, 2
            if j:
                key = (chars[j - 1][0], h)
                sc = cache.get(key)
                if sc is None:
                    sc = cache[key] = score(*key)
                if prev[j - 1] + sc > v:
                    v, b = prev[j - 1] + sc, 1
                if cur[j - 1] - SKIP_LYRIC > v:
                    v, b = cur[j - 1] - SKIP_LYRIC, 3
            cur[j], bk[j] = v, b
        for tail in (True, False):
            best = max(((cur[e], e) for e, l in exits if l == tail), default=None)
            if best is None:
                continue
            for s, f in entries:
                v = best[0] - JUMP[(tail, f)]
                if s != best[1] and v > cur[s]:
                    cur[s], bk[s] = v, -1 - best[1]
        back.append(bk)
        prev = cur
    j = max(range(n + 1), key=lambda x: prev[x])

    # 回溯：每一趟（兩次跳躍之間）對上了哪些句子
    i, runs, hit = m, [], {}
    while i > 0:
        b = back[i][j]
        if b == 1:
            if score(chars[j - 1][0], heard[i - 1]) > 0:
                hit.setdefault(chars[j - 1][1], []).append(i - 1)
            i, j = i - 1, j - 1
        elif b == 2:
            i -= 1
        elif b == 3:
            j -= 1
        else:
            runs.append(hit)
            hit, j = {}, -1 - b
    runs.append(hit)
    runs.reverse()

    size = [max(1, end[k] - start[k]) for k in range(len(lines))]
    out, seen = [], set()
    for hit in runs:
        ks = [k for k, c in hit.items() if len(c) / size[k] >= 0.4]
        if not ks:
            continue
        ks = list(range(min(ks), max(ks) + 1))
        new = [k for k in ks if k not in seen]
        if not new:
            at = [x for k in ks for x in hit.get(k, ())]
            got = len(at)
            if times and times[max(at)][1] - times[min(at)][0] < MIN_PACE * got:
                continue
            if got < MIN_CHARS or got / sum(size[k] for k in ks) < MIN_RATIO:
                continue
        for k in ks:
            out.append(dict(base[k]))
            seen.add(k)
    # 沒聽到的句子：放回原本的前一句後面
    for k in range(len(lines)):
        if k not in seen:
            at = next((x + 1 for x, o in enumerate(out) if o["idx"] == k - 1), 0)
            out.insert(at, dict(base[k]))
            seen.add(k)
    return _tag(out, parts)


def _tag(seq, parts):
    """標出每一趟段落（grp）與哪些是電腦加上的（第二次以後出現）。"""
    out, seen, g, prev = [], set(), -1, None
    for x in seq:
        if prev is None or x["part"] != prev["part"] or x["idx"] <= prev["idx"]:
            g += 1
        out.append({"text": x["text"], "sec": x["sec"], "grp": g, "auto": x["idx"] in seen})
        seen.add(x["idx"])
        prev = x
    # 一趟裡只要有一句是第一次出現，整趟就不算電腦加上的
    fresh = {o["grp"] for o in out if not o["auto"]}
    for o in out:
        o["auto"] = o["grp"] not in fresh
    return out
