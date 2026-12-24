// 交給 MV 製作者的三份提示詞（A 安裝／更新、B 製作、C 接續）
// 三份皆內含版本檢查與安全更新（保留專案資料與 venv）流程。

// 活動名稱等欄位壓成單行，避免換行文字混入提示詞結構
const oneLine = (v) => String(v ?? '').replace(/[\r\n\u2028\u2029\t]+/g, ' ').trim();

function normalizeDownloadUrl(downloadUrl, syncUrl = '') {
  const raw = oneLine(downloadUrl);
  if (raw) return raw.replace(/\/+$/, '') + '/';
  const s = oneLine(syncUrl);
  if (s) {
    try { return new URL('/download/', s).href; } catch { /* 略過無效網址 */ }
  }
  return '';
}

// 共用：檢查遠端 latest.json 與本機 .mv_version.json 並安全覆蓋更新的指引
function updateBlock(dlUrl, { optionalOffline = true } = {}) {
  const latestUrl = dlUrl ? `${dlUrl}latest.json` : '下載頁的 latest.json';
  const zipUrl = dlUrl ? `${dlUrl}memory-mv-studio.zip` : '下載頁的 memory-mv-studio.zip';
  const offlineNote = optionalOffline ? '；若離線或無法連線，略過檢查直接沿用本機版本' : '';
  return `判斷是否需要更新：
  - 讀取 ${latestUrl} 取得最新 version 與 sha256${offlineNote}。
  - 檢查 MV_HOME（Mac：~/MVStudio；Windows：C:\\MVStudio）內的 .mv_version.json：若 version 與 sha256 都與遠端相同，代表已是最新版，無需更新；若檔案不存在或任一欄位不同，請先完成以下安全更新（保留既有專案）：
    1. 下載 ${zipUrl} 並核對 SHA-256（須與 latest.json 一致；對不上就停止並告訴我）。
    2. 先停止正在執行中的 MV Studio 網頁伺服器（避免 Windows 鎖檔），將安裝包解壓到暫存資料夾。
    3. 只覆蓋程式檔，**嚴禁刪除或覆蓋 venv 與 mv_studio/projects**（既有專案不可遺失）：
       - Mac／Linux：rsync -a --exclude venv --exclude mv_studio/projects "<解壓目錄>/app/" "$MV_HOME/"
       - Windows（PowerShell）：robocopy "<解壓目錄>\\app" "$MV_HOME" /E /XD venv projects
    4. 更新虛擬環境套件：進 MV_HOME 執行 pip install -r requirements.txt（Mac：./venv/bin/pip；Windows：.\\venv\\Scripts\\python.exe -m pip）。
    5. 若你（這個 AI 工具）有安裝 memory-mv-studio Skill，請一併覆蓋更新 Skill 資料夾為新版。
    6. 將 latest.json 的 version 與 sha256 寫入 MV_HOME/.mv_version.json，再執行 mvctl.py doctor 確認健檢通過，並簡短回報已更新至哪一版。`;
}

/** A：安裝／更新提示詞。downloadUrl 例如 https://example.com/download/ */
export function installPrompt({ downloadUrl }) {
  const dlUrl = normalizeDownloadUrl(downloadUrl);
  const latestUrl = dlUrl ? `${dlUrl}latest.json` : '下載頁的 latest.json';
  const zipUrl = dlUrl ? `${dlUrl}memory-mv-studio.zip` : '下載頁的 memory-mv-studio.zip';
  return `請幫我在這台電腦安裝或更新「照片回憶 MV 工具（MV Studio）」，並確認可以使用。
安裝包下載頁：${dlUrl}（含 latest.json 與 SHA-256 檢查碼）
請依序進行：
1. 先告訴我你能不能直接在我的電腦執行指令，以及我的作業系統。可以執行就由你完成以下步驟；不能執行就一次只給我一個指令，告訴我貼在哪裡（Mac：終端機；Windows：PowerShell），等我貼回結果再繼續。
2. 先檢查這台電腦是否已安裝 MV Studio（預設位置：Mac 為 ~/MVStudio，Windows 為 C:\\MVStudio，不要裝在 OneDrive 同步的資料夾）：
   - 讀取 ${latestUrl} 取得最新 version 與 sha256。
   - **情況一（尚未安裝）**：下載 ${zipUrl} 並核對 SHA-256（對不上就停止並告訴我），解壓後依 SKILL.md 裝進 MV_HOME，建立環境後將 version 與 sha256 寫入 MV_HOME/.mv_version.json。
   - **情況二（已安裝）**：比對 MV_HOME/.mv_version.json 的 version 與 sha256；若兩者都相同則已是最新版（免重裝）。若缺少該檔或版本不同，依以下步驟安全更新，**嚴禁刪除或覆蓋 venv 與 mv_studio/projects**：
     a. 下載 ${zipUrl} 並核對 SHA-256（對不上就停止並告訴我）。
     b. 先停止執行中的 MV Studio 網頁伺服器，將安裝包解壓到暫存資料夾。
     c. 覆蓋程式檔（Mac／Linux：rsync -a --exclude venv --exclude mv_studio/projects "<解壓目錄>/app/" "$MV_HOME/"；Windows PowerShell：robocopy "<解壓目錄>\\app" "$MV_HOME" /E /XD venv projects）。
     d. 在 venv 執行 pip install -r requirements.txt 補齊相依套件，並將 latest.json 的 version 與 sha256 寫入 MV_HOME/.mv_version.json。
3. 完整閱讀最新的 SKILL.md 與 README.md，之後的設定與操作都照 SKILL.md 進行。
4. 需要安裝 Python、FFmpeg、Homebrew，或需要系統管理員權限時，先用一句話說明要裝什麼、為什麼，等我同意再裝。
5. 執行環境健檢（mvctl.py doctor），有 ❌ 的項目幫我解決，直到全部通過。
6. 如果你支援 Skill，請把安裝包中的 memory-mv-studio Skill 安裝或覆蓋更新為最新版；不支援就告訴我，以後我會用製作提示詞開始。
7. 最後用三行以內告訴我：安裝位置與目前版本、怎麼打開網頁介面、下次怎麼開始做 MV。
過程中請用繁體中文、白話說明，我不熟指令。`;
}

/** 連結碼：同步網址＋金鑰合成一段。金鑰放在 # 後面，就算被當成網址打開也不會送到伺服器 */
export const linkCode = (syncUrl, key) => `${syncUrl}#k=${key}`;

/** B：製作提示詞。含同步金鑰，請勿公開貼上 */
export function makePrompt({ name: rawName, syncUrl, key, downloadUrl = '' }) {
  const name = oneLine(rawName);
  const dlUrl = normalizeDownloadUrl(downloadUrl, syncUrl);
  return `請用我電腦上的 MV Studio（Mac：~/MVStudio；Windows：C:\\MVStudio）幫我製作一支活動回顧 MV。
開始前請先確認 MV Studio 是否已安裝且為最新版本：
- 若尚未安裝，請先停止並告訴我要改用「安裝提示詞（A）」安裝。
- ${updateBlock(dlUrl)}
確認版本就緒後，請先完整閱讀該資料夾內最新的 SKILL.md，全程依照它的六個階段進行。
活動名稱：${name}
照片同步網址：${syncUrl}
同步金鑰：${key}（請只存在專案設定裡，不要貼到其他地方）
我會另外提供：配樂檔（mp3）與正確的歌詞文字。如果我還沒給，請先問我。
請依序：
1. 建立專案，用 mvctl link 連上雲端活動，再用 mvctl sync 下載照片，告訴我各環節、各小隊各有幾張。
2. 照 SKILL.md 繼續完成對齊、規劃、照片分析、排程、渲染；規劃完成後用 mvctl push-requirements 把每個環節需要的張數回傳到雲端。
3. 兩個人工把關點（看校對影片、檢查照片分配）一定要停下來，告訴我開哪個檔案或網頁、看什麼。
4. 某個主題照片不夠時告訴我缺哪些畫面，我可以請大家補傳後再 sync。
5. 每個階段結束用一兩句話回報。照片不要上傳到任何其他服務。`;
}

/** C：接續提示詞 */
export function resumePrompt({ name: rawName, downloadUrl = '' }) {
  const name = oneLine(rawName);
  const dlUrl = normalizeDownloadUrl(downloadUrl);
  return `請打開我電腦上的 MV Studio，先確認版本是否需要更新，再接續製作「${name}」：
1. ${updateBlock(dlUrl)}
2. 確認版本就緒後，完整閱讀最新的 SKILL.md，再執行 mvctl projects 與 mvctl status，告訴我「${name}」做到哪一步，然後從下一步繼續。若雲端有新照片，先 sync 再接續。`;
}
