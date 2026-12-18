/**
 * 互動題本｜共享檔案區的雲端代收程式（Google Apps Script 網頁應用程式）
 *
 * 學員不登入 Google，所以上傳的檔案由部署這支程式的帳號代收：
 *   1. 題本呼叫 action=start，這裡用部署者的權杖向 Drive 開一個「續傳上傳」工作階段，
 *      把上傳網址交回給瀏覽器。
 *   2. 瀏覽器直接把檔案 PUT 到那個網址（檔案不經過 Apps Script，100 MB 也傳得動）。
 *   3. 題本呼叫 action=finish，這裡確認檔案真的在允許的資料夾底下，並開「知道連結的人可檢視」。
 *
 * 資料夾結構：根目錄／<題本資料夾>／00_講師公用＋各組資料夾。
 * 每天一次的 cleanup() 把過了保存期限的題本資料夾移到垃圾桶。
 *
 * 部署方式見同資料夾的 README.md。
 */

var VERSION = '1';
var MAX_BYTES = 100 * 1024 * 1024;        // 單檔上限 100 MB
var DEFAULT_KEEP_DAYS = 30;               // 課後 30 天移到垃圾桶
var DEFAULT_ORIGINS = 'https://dreamgen.github.io';
var PUBLIC_FOLDER_NAME = '00_講師公用';

function props_() { return PropertiesService.getScriptProperties(); }

/** 允許的根目錄（逗號分隔的資料夾 ID）。沒設定時，部署者能編輯的任何資料夾都可以當根目錄。 */
function allowedRoots_() {
  var raw = props_().getProperty('ALLOWED_ROOTS') || '';
  return raw.split(',').map(function (s) { return s.trim(); }).filter(String);
}
function allowedOrigins_() {
  var raw = props_().getProperty('ALLOWED_ORIGINS') || DEFAULT_ORIGINS;
  return raw.split(',').map(function (s) { return s.trim().replace(/\/+$/, ''); }).filter(String);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return json_({ ok: true, app: 'interactiveWorkbook-drive-proxy', version: VERSION });
}

function doPost(e) {
  var body;
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return json_({ ok: false, error: '請求格式不正確。' }); }
  try {
    var handler = ACTIONS[body.action];
    if (!handler) return json_({ ok: false, error: '不認得的動作：' + body.action });
    var result = handler(body) || {};
    result.ok = true;
    return json_(result);
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

var ACTIONS = {
  ping: actionPing_,
  setup: actionSetup_,
  start: actionStart_,
  finish: actionFinish_,
  trash: actionTrash_,
};

// ─── 動作 ───────────────────────────────────────────────────────────────────

/** 測試連線：回報代收帳號；有給 rootId 時順便確認能不能在那個資料夾建東西 */
function actionPing_(body) {
  var out = { account: Session.getEffectiveUser().getEmail(), version: VERSION, maxBytes: MAX_BYTES };
  if (body.rootId) {
    var root = rootFolder_(body.rootId);
    out.root = { id: root.getId(), name: root.getName(), url: root.getUrl() };
  }
  return out;
}

/**
 * 建立（或補建）題本資料夾：根目錄／<title>／00_講師公用＋各組。
 * 已經建過的（傳回 existing 的 ID 還在）就沿用，所以重按一次只會補上新小組。
 * body: { rootId, title, classDate:'YYYY-MM-DD', keepDays, existing:{courseId, publicId, groups:{gid:id}}, groups:[{gid,name}] }
 */
function actionSetup_(body) {
  var root = rootFolder_(body.rootId);
  var existing = body.existing || {};
  var course = reuse_(existing.courseId, root) || root.createFolder(cleanName_(body.title || '互動題本'));
  var pub = reuse_(existing.publicId, course) || course.createFolder(PUBLIC_FOLDER_NAME);
  var warnings = [];
  shareByLink_(pub, warnings);
  var groups = {};
  (body.groups || []).forEach(function (g, i) {
    var known = (existing.groups || {})[g.gid];
    var folder = reuse_(known, course) || course.createFolder(groupFolderName_(i + 1, g.name));
    shareByLink_(folder, warnings);
    groups[g.gid] = { id: folder.getId(), url: folder.getUrl(), name: folder.getName() };
  });
  var keepDays = Math.max(1, Math.min(365, Number(body.keepDays) || DEFAULT_KEEP_DAYS));
  var classDay = parseDay_(body.classDate) || new Date();
  var expires = classDay.getTime() + (keepDays + 1) * 24 * 3600 * 1000; // 課程當天結束後再算 keepDays 天
  props_().setProperty('exp_' + course.getId(), String(expires));
  return {
    account: Session.getEffectiveUser().getEmail(),
    course: { id: course.getId(), url: course.getUrl(), name: course.getName() },
    public: { id: pub.getId(), url: pub.getUrl(), name: pub.getName() },
    groups: groups,
    expires: expires,
    warnings: warnings,
  };
}

/** 開續傳上傳的工作階段。body: { folderId, name, mime, size, origin } */
function actionStart_(body) {
  var size = Number(body.size) || 0;
  if (size <= 0) throw Error('檔案是空的。');
  if (size > MAX_BYTES) throw Error('檔案超過 100 MB，請改貼雲端分享連結。');
  var folder = DriveApp.getFolderById(body.folderId);
  assertInsideRoot_(folder, 3);
  var origin = String(body.origin || '').replace(/\/+$/, '');
  if (allowedOrigins_().indexOf(origin) < 0) throw Error('這個網站不在代收程式允許的來源名單內：' + origin);
  var meta = { name: cleanName_(body.name || '未命名檔案'), parents: [folder.getId()] };
  var res = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,size,mimeType', {
    method: 'post',
    contentType: 'application/json; charset=UTF-8',
    payload: JSON.stringify(meta),
    headers: {
      Authorization: 'Bearer ' + ScriptApp.getOAuthToken(),
      'X-Upload-Content-Type': body.mime || 'application/octet-stream',
      'X-Upload-Content-Length': String(size),
      Origin: origin, // 讓瀏覽器可以跨來源直接 PUT 到上傳網址
    },
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw Error('雲端硬碟拒絕建立上傳：' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 200));
  var headers = res.getAllHeaders();
  var location = headers.Location || headers.location;
  if (!location) throw Error('雲端硬碟沒有回傳上傳網址。');
  return { uploadUrl: location };
}

/** 上傳完成後：確認位置、開連結分享、回傳檢視網址。body: { fileId, folderId } */
function actionFinish_(body) {
  var file = DriveApp.getFileById(body.fileId);
  assertInsideRoot_(file, 4);
  if (body.folderId && !hasParent_(file, body.folderId)) throw Error('檔案不在這一組的資料夾裡。');
  var warnings = [];
  shareByLink_(file, warnings);
  return {
    id: file.getId(),
    name: file.getName(),
    size: file.getSize(),
    mime: file.getMimeType(),
    url: file.getUrl(),
    warnings: warnings,
  };
}

/** 講師或上傳者刪除素材時，把雲端檔案移到垃圾桶。body: { fileId } */
function actionTrash_(body) {
  var file = DriveApp.getFileById(body.fileId);
  assertInsideRoot_(file, 4);
  file.setTrashed(true);
  return {};
}

// ─── 每日清理 ────────────────────────────────────────────────────────────────

/** 每天跑一次：過了保存期限的題本資料夾移到垃圾桶（垃圾桶的檔案再過 30 天由 Google 永久刪除）。 */
function cleanup() {
  var all = props_().getProperties();
  var now = Date.now();
  Object.keys(all).forEach(function (key) {
    if (key.indexOf('exp_') !== 0) return;
    if (Number(all[key]) > now) return;
    var id = key.slice(4);
    try { DriveApp.getFolderById(id).setTrashed(true); } catch (err) { /* 已被手動刪除就略過 */ }
    props_().deleteProperty(key);
  });
}

/** 部署後在編輯器手動執行一次：安裝每天凌晨的清理排程。重複執行不會裝出第二個。 */
function installCleanupTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'cleanup') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('cleanup').timeBased().everyDays(1).atHour(3).create();
}

// ─── 工具 ───────────────────────────────────────────────────────────────────

function rootFolder_(rootId) {
  if (!rootId) throw Error('還沒設定根目錄。');
  var allowed = allowedRoots_();
  if (allowed.length && allowed.indexOf(rootId) < 0) throw Error('這個資料夾不在代收程式允許的根目錄名單內。');
  var folder;
  try { folder = DriveApp.getFolderById(rootId); }
  catch (err) { throw Error('代收帳號打不開這個資料夾，請確認它有編輯權。'); }
  return folder;
}

function reuse_(id, parent) {
  if (!id) return null;
  try {
    var f = DriveApp.getFolderById(id);
    if (f.isTrashed() || !hasParent_(f, parent.getId())) return null;
    return f;
  } catch (err) { return null; }
}

function hasParent_(item, parentId) {
  var it = item.getParents();
  while (it.hasNext()) if (it.next().getId() === parentId) return true;
  return false;
}

/** 往上找最多 depth 層，要碰到允許的根目錄（沒設名單時，要碰到某個題本資料夾的上層，也就是登記過保存期限的資料夾的父層）。 */
function assertInsideRoot_(item, depth) {
  var allowed = allowedRoots_();
  var registered = props_().getProperties();
  var current = item;
  for (var i = 0; i < depth; i += 1) {
    var parents = current.getParents();
    if (!parents.hasNext()) break;
    current = parents.next();
    var id = current.getId();
    if (allowed.length ? allowed.indexOf(id) >= 0 : registered['exp_' + id] !== undefined) return;
  }
  throw Error('這個位置不在題本的共享檔案區裡。');
}

function shareByLink_(item, warnings) {
  try { item.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); }
  catch (err) { warnings.push('無法開啟「知道連結的人可檢視」：' + item.getName()); }
}

function cleanName_(name) {
  return String(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || '未命名';
}
function groupFolderName_(n, name) {
  return cleanName_((n < 10 ? '0' + n : String(n)) + '_' + (name || '小組'));
}
function parseDay_(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
