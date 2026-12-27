#!/usr/bin/env bash
# 建立並套用講師愿力表 v2 圖文選單（LINE Messaging API）
# 用法：LINE_MESSAGING_TOKEN=xxxx ./setup-richmenu.sh
# 按鈕網址為 LIFF（https://liff.line.me/<LIFF ID>?tab=…）；LIFF ID 不同時請先修改 richmenu.json 內的 uri。
set -euo pipefail
cd "$(dirname "$0")"
: "${LINE_MESSAGING_TOKEN:?請先設定 LINE_MESSAGING_TOKEN}"
AUTH="Authorization: Bearer ${LINE_MESSAGING_TOKEN}"

ID=$(curl -fsS -X POST https://api.line.me/v2/bot/richmenu -H "$AUTH" -H 'Content-Type: application/json' --data-binary @richmenu.json | sed -E 's/.*"richMenuId":"([^"]+)".*/\1/')
echo "richMenuId: $ID"
curl -fsS -X POST "https://api-data.line.me/v2/bot/richmenu/${ID}/content" -H "$AUTH" -H 'Content-Type: image/png' --data-binary @../assets/rich-menu.png
curl -fsS -X POST "https://api.line.me/v2/bot/user/all/richmenu/${ID}" -H "$AUTH" -H 'Content-Length: 0'
echo
echo "完成：已設為所有使用者的預設圖文選單。舊選單可在 LINE Official Account Manager 刪除。"
