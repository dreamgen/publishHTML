#!/usr/bin/env bash
# 由 mv-studio/ 原始碼打包 MV Studio 可攜版安裝包，並放進下載頁
# 用法：bash scripts/build-mv-studio.sh            （版本號讀 mv-studio/VERSION）
#       bash scripts/build-mv-studio.sh 1.5.1      （指定版本號，同時寫回 VERSION）
# 產出：dist/memory-mv-studio-<版本>.zip（dist/ 不進 Git）→ public/download/（進 Git，部署用）
set -euo pipefail
cd "$(dirname "$0")/.."

SRC="mv-studio"
[ -d "$SRC/app/mv_studio" ] || { echo "找不到 $SRC/app/mv_studio" >&2; exit 1; }
if [ $# -ge 1 ]; then echo "$1" > "$SRC/VERSION"; fi
VER="$(tr -d ' \n\r' < "$SRC/VERSION")"
[ -n "$VER" ] || { echo "$SRC/VERSION 是空的" >&2; exit 1; }

mkdir -p dist
OUT="dist/memory-mv-studio-${VER}.zip"
# 用 Python 打包：Mac／Linux／Windows（Git Bash）都一樣；排除執行時產生的檔案；壓縮檔內最上層資料夾固定為 memory-mv-studio/
python3 - "$SRC" "$OUT" <<'PY'
import os, sys, zipfile
src, out = sys.argv[1], sys.argv[2]
SKIP_DIRS = {"__pycache__", "venv", ".venv", "projects", ".git"}
SKIP_FILES = {".DS_Store", ".gitignore", ".mv_version.json"}
n = 0
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for root, dirs, files in os.walk(src):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not d.startswith("_backup"))
        for f in sorted(files):
            if f in SKIP_FILES or f.endswith(".pyc"):
                continue
            p = os.path.join(root, f)
            arc = os.path.join("memory-mv-studio", os.path.relpath(p, src)).replace(os.sep, "/")
            z.write(p, arc)
            n += 1
print(f"已打包 {n} 個檔案 → {out}")
PY

# 打包前先跑 MV Studio 的單元測試（缺 Pillow 等套件時只提示，不擋打包）
if python3 -c "import PIL" 2>/dev/null; then
  python3 "$SRC/app/tests/test_tagging.py" >/dev/null && echo "測試通過：test_tagging"
  python3 "$SRC/app/tests/test_tag_balance.py" >/dev/null && echo "測試通過：test_tag_balance"
  python3 "$SRC/app/tests/test_render_guards.py" >/dev/null && echo "測試通過：test_render_guards"
else
  echo "（略過 MV Studio 測試：這台電腦的 python3 沒有 Pillow）"
fi

bash scripts/build-download.sh "$OUT" "$VER"
