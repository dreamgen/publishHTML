# memory-mv-studio — 照片回憶 MV 製作 Skill（可攜版）

一首歌 + 一批活動照片 → 有歌詞字幕、照片依歌詞情境與拍攝時間排列、鏡頭朝人臉推進的回憶 MV。
包含活動前籌備（流程表 → 主題、拍攝清單、片頭片尾、手機上傳 QR）與網頁介面 MV Studio。

## 給使用者：安裝 Skill

| 使用環境 | 安裝方式 |
|---|---|
| Claude（桌面版／網頁版／Cowork） | 設定 → Capabilities → Skills → 上傳 `memory-mv-studio.zip` |
| Claude Code | 解壓到 `~/.claude/skills/memory-mv-studio/`（個人）或專案的 `.claude/skills/` |
| Gemini CLI／Antigravity 等支援 SKILL.md 的 Agent | 解壓到該工具的 skills 資料夾 |

安裝後直接跟 AI 說「幫我用這首歌和這些照片做回憶 MV」即可，第一次會自動把程式安裝到 `~/MVStudio`（Windows：`C:\MVStudio`）。`app/prompts/` 內有三段可直接複製貼上的提示詞（A 安裝／更新、B 製作、C 接續）。

### 電腦需求
- Python 3.10 以上、FFmpeg
- 約 3 GB 磁碟空間（Whisper 語音模型與 PyTorch）、建議 8 GB 以上記憶體
- 中文字型：安裝時會自動下載 Noto Sans TC（繁體中文，開源授權）；下載失敗時改用 macOS 蘋方／Windows 微軟正黑體。**不要**把字幕字型設成日文字型（如「ヒラギノ丸ゴ」），它沒有「啟」等繁體字

## 不透過 AI，自己操作

**直接從資料夾雙擊啟動**（首次執行會自動建立虛擬環境並安裝套件，完成後自動開啟瀏覽器）：
- **macOS**：在 `MVStudio` 資料夾內雙擊 `start.command`（若出現「無法驗證開發者」提示，對檔案按右鍵 →「打開」即可；或於終端機執行 `./start.command`）。
- **Windows**：在 `MVStudio` 資料夾內雙擊 `start.bat`。

終端機手動操作：
```bash
cp -R app ~/MVStudio && cd ~/MVStudio
./setup.sh               # Windows：powershell -ExecutionPolicy Bypass -File setup.ps1
./setup.sh serve         # 開啟網頁介面 http://localhost:8787（或執行 ./start.command / start.bat）
./setup.sh serve --lan   # 活動現場：讓同 Wi-Fi 的手機上傳照片（或 ./start.command --lan / start.bat --lan）
```

指令列用法：`./venv/bin/python mvctl.py --help`（Windows：`venv\Scripts\python.exe mvctl.py --help`）。

### 雲端收照片（選用）

若活動使用雲端收照片服務，主辦者會給你「同步網址」與「同步金鑰」：

```bash
mvctl new --name "家庭日"                                    # 照片資料夾用預設即可
mvctl link <ID> --event "https://<主機>/api/sync/ev_xxxxxxxxxxxx" --key "<同步金鑰>"
mvctl sync <ID>                  # 下載新照片；活動中可加 --watch（每 300 秒，--interval 調整）
mvctl push-requirements <ID>     # plan 之後把各主題需要張數回寫雲端（有連結時 plan 會自動做）
```

照片會下載到專案照片資料夾，已下載的自動略過；主辦者在雲端排除的照片會移到照片資料夾的 `_excluded/`。同步金鑰存在專案的 `project.json`，請勿分享該檔案。

## Windows 注意事項

- 安裝：雙擊 `app\setup.bat`（或 PowerShell 執行 `powershell -NoProfile -ExecutionPolicy Bypass -File setup.ps1`），啟動網頁介面：`setup.bat serve`。
- **執行原則**：直接執行 `.\setup.ps1` 若出現「因為這個系統上已停用指令碼執行」，改用 `setup.bat`，或 `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`。
- **防火牆**：第一次 `serve --lan` 時 Windows 會跳出視窗詢問是否允許 Python 連線，請按「允許存取」（勾選私人網路），手機才連得上上傳頁。
- **OneDrive**：不要把 MV Studio 裝在 OneDrive（含「桌面」「文件」被 OneDrive 接管時）；照片與 venv 會被持續同步，速度慢且可能鎖檔。建議 `C:\MVStudio`，`mvctl doctor` 會偵測並警告。
- **Big5 終端機**：舊版 cmd／PowerShell 預設 cp950，中文可能亂碼。用 `setup.bat`／`setup.ps1` 啟動會自動設定 UTF-8；手動執行可先 `chcp 65001`，PowerShell 再加 `$env:PYTHONUTF8=1`。
- 網頁「選擇資料夾」會開啟 Windows 檔案總管選取視窗（需要 Python 內建的 tkinter；沒有時自動改用網頁內建的檔案瀏覽器）。
- 活動手冊：`.docx` 與 `.txt` 直接讀取；`.pdf` 需 `pypdf`（已列在 requirements.txt）；`.doc`／`.rtf`／`.odt` 請先另存成 `.docx`。

## 環境變數（皆為選用）

| 變數 | 用途 |
|---|---|
| `MV_HOME` | 安裝與專案資料位置（預設 `~/MVStudio`；Windows `C:\MVStudio`） |
| `MV_FONT` | 指定字幕字型檔 |
| `MV_FINAL_ENCODER` | `cpu`／`videotoolbox`／`nvenc` |
| `MV_RENDER_WORKERS` | 平行渲染數 |
| `MV_MAX_UPLOAD_MB` | 手機上傳單張上限（預設 60） |
| `GEMINI_API_KEY`、`MV_GEMINI_MODEL` | 網頁版 Gemini 自動分析 |

## 檔案結構

```
memory-mv-studio/
├── SKILL.md                     # AI 執行流程
├── README.md                    # 本文件
├── references/
│   ├── workflow.md              # 六階段完整規格
│   ├── photo_analysis_protocol.md
│   ├── troubleshooting.md
│   └── review-2026-10.md        # 流程 Review 與優化建議
└── app/                         # MV Studio 程式（安裝時複製到 MV_HOME）
    ├── mvctl.py                 # 單一指令入口
    ├── setup.sh / setup.ps1 / setup.bat   # setup.bat 供 Windows 雙擊
    ├── prompts/                 # A-安裝（含更新）／B-製作／C-接續 提示詞範本
    ├── align_lyrics_dp.py       # 歌詞強制對齊
    ├── analyze_batch_photos.py  # 照片掃描與分析結果匯入
    ├── fix_srt_with_dict.py
    └── mv_studio/               # 網頁伺服器與核心函式庫
```

## 隱私

照片、歌詞與專案資料都只存在本機 `MV_HOME`（使用雲端收照片時，照片會先暫存在主辦者的雲端空間，下載後以活動設定的保存天數自動刪除）。只有在網頁介面主動使用「Gemini 自動分析」時，縮圖才會送到 Google API。分享專案資料夾前請確認 `project.json` 內沒有 API Key。


## 1.5.0 更新

- 雲端同步帶回集合式標籤（`cloud_tags`）、一般標籤（`cloud_free_tags`）與平衡規則（`cloud_tags_schema`）。
- 照片分配依雲端拍攝平衡規則加權選片（專案設定「雲端拍攝平衡加權」），並新增「雲端拍攝平衡」儀表板。
- 照片分析卡片顯示雲端標籤。
- 影片片段（從開發版合併）：「整理素材」可切換到影片，掃描影片、標記片段（入點／出點、主題、人物），時間軸 slot 可放影片片段（速度、取景偏移、原音音量、壓低音樂），每段可設進場轉場（自動／淡入淡出／硬切）與專案預設轉場；渲染支援影片畫格、直式影片模糊補滿 16:9、原音混音，並沿用平行渲染與跨平台編碼。
- 修正：同步時沒有帶入輪站課程，輪站照片的環節提示改依輪站表判斷（與雲端一致）。

## 1.6.0 更新

- 照片可人工標註集合式標籤與一般標籤：「整理素材 → 照片」每張卡片按「✎ 標籤」編輯；人工值優先於雲端同步帶回的值（卡片上以 ✋ 標示），可單一集合「還原雲端」。
- 影片片段也能標：影片挑選器的片段清單每段都有「✎ 標籤」，選片視窗的片段卡片會顯示標籤；已放進時間軸的片段會計入比例，自動選照片時補足其餘比例，「雲端拍攝平衡」儀表板也會一起計算。
- 「批次標記」：點縮圖選取多張，一次套用某個集合的值、人工清除、還原雲端或加上一般標籤；可依標籤篩選（含「未標記」）。
- 「⚙️ 集合設定」：沒有連結雲端或想多記錄的維度，可建立本機集合（單選／複選、不計比例／均衡／保底／指定比例）與一般標籤建議；雲端集合唯讀、隨同步更新。照片分配的比例選片同時採用雲端與本機集合。

## 1.7.0 更新

- 新增「只做字幕」：首頁進入，不需要建立專案或準備照片。選一首歌或一支影片，貼上歌詞自動對時（或帶入現有的 SRT／LRC／ASS），校對後輸出字幕檔，或把字幕燒進影片。
- 兩種樣式：一般字幕、KTV 逐字變色；可選大小、位置、顏色，輸出前能看樣式預覽與 15 秒試看。
- 電腦沒把握的句子會標出來，優先檢查即可。改歌詞重新對時不必重跑語音辨識。
- 直式影片、iPhone HDR 影片可用；輸出一律另存新檔，聲音盡量維持原樣。
- 指令列：`mvctl subtitle`（見 SKILL.md）。
- 修正：取消背景工作時，偶爾會被進度更新蓋掉而沒有停下來。

## 1.8.0 更新

- 新首頁：「只做字幕」與「做活動回顧 MV」並列，做到一半的字幕和 MV 都列在同一份「繼續做」清單，並寫明下一步。
- 「只做字幕」分成 4 步：放入檔案與歌詞、自動對時、檢查、輸出。
- 重複的段落貼一次就好：電腦會依聽到的內容判斷每段唱了幾次，檢查時標出「電腦加上的」，可以移除；也可以自己排唱的順序。
- 檢查時先帶到電腦沒把握的句子，確認一句就跳到下一句；改了重複的歌詞會一起改，也能只改這一句；可以設定「這句後要留空」。
- 對時結果不滿意時，可以改用「仔細」再聽一次，或到網頁字幕工具自己按時間，再把字幕檔帶回來。
- 輸出後按「接著做 MV」，歌曲、歌詞和字幕會帶進新的 MV 專案。

## 1.9.0 更新

- 「收集素材」只看三樣：歌曲、歌詞、照片，備齊會打勾；其他設定移到左邊的「專案設定」。
- 四種照片來源可以同時使用：活動照片募集、電腦裡的資料夾（可加很多個）、Google 相簿、現場同一個 Wi-Fi。
- 活動照片募集：在網站的活動管理頁按「複製連結碼」，貼上就會自動下載，並顯示每個環節收了幾張、還缺幾張，可以一鍵複製提醒大家補照片的文字。MV Studio 開著時每 5 分鐘自動檢查新照片。
- 現場同一個 Wi-Fi：按「開放手機連線」手機就能上傳，不用改啟動方式；手機只能打開上傳頁。
- MV 的歌詞對時與檢查，改用和「只做字幕」一樣的畫面。
- 修正：活動裡的影片以前會被當成照片登記，現在會進到「整理素材 → 影片」。
- 修正：多支手機同時上傳，或下載照片時同時編輯，可能漏掉其中幾筆紀錄。
- 指令：`mvctl link <ID> --event "<連結碼>"`，不用再另外給 `--key`（舊寫法仍可用）。
