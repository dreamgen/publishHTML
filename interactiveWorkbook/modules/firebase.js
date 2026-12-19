import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
import {
  getDatabase, ref, get, set, update, remove, onValue, onChildAdded, onDisconnect, runTransaction,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-database.js';
import {
  initializeAuth, getAuth, browserLocalPersistence, browserSessionPersistence, inMemoryPersistence, signInAnonymously, signOut,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';

// 其他模組共用的 RTDB 函式，統一從這裡取得，不要各自 import firebase-database.js。
export {
  ref, get, set, update, remove, onValue, onChildAdded, onDisconnect, runTransaction,
};

// ──────────────────────────────────────────────────────────────────────────────
// 1. Firebase 初始化（沿用 liveInteraction 的 pwa-boardgame 專案設定）
// ──────────────────────────────────────────────────────────────────────────────
const firebaseConfig = {
  apiKey: 'AIzaSyAi2QYt_Cnl7X9wC3h-IUfOkUli7qMLrIM',
  authDomain: 'pwa-boardgame.firebaseapp.com',
  databaseURL: 'https://pwa-boardgame-default-rtdb.asia-southeast1.firebasedatabase.app/',
  projectId: 'pwa-boardgame',
  storageBucket: 'pwa-boardgame.firebasestorage.app',
  messagingSenderId: '1079279430768',
  appId: '1:1079279430768:web:644823331e777e10b018b5',
};

export const DB_ROOT = 'artifacts/interactiveWorkbook/public/data';
export const COURSES = `${DB_ROOT}/courses`;

const app = initializeApp(firebaseConfig);
const db = getDatabase(app);
// Safari 私密瀏覽／阻擋 Cookie／WebView 下，預設的 IndexedDB 容易異常導致 RTDB 收到 auth == null。
// 資料庫規則只驗 auth != null，略過 IndexedDB 改用 localStorage → sessionStorage → 記憶體。
let auth;
try {
  auth = initializeAuth(app, {
    persistence: [browserLocalPersistence, browserSessionPersistence, inMemoryPersistence],
  });
} catch {
  auth = getAuth(app);
}

/**
 * 匿名登入。務必先等 auth.authStateReady() 再決定是否呼叫 signInAnonymously，
 * 避免 Safari 重複建立匿名帳號撞到同 IP 頻率限制；同時呼叫 getIdToken() 確認 token 有效。
 */
async function ensureSignedIn(forceRefresh = false) {
  await auth.authStateReady();
  let user = auth.currentUser;
  if (user) {
    try {
      await user.getIdToken(forceRefresh);
      return user;
    } catch {
      try { await signOut(auth); } catch { /* ignore */ }
      user = null;
    }
  }
  const cred = await signInAnonymously(auth);
  if (cred && cred.user) await cred.user.getIdToken();
  return cred.user;
}

export const AUTH_SLOW_MS = 12000;
export const authReady = ensureSignedIn(false).catch((e) => {
  throw Error('無法登入資料庫：' + (e && e.message ? e.message : e));
});

export const isPermissionDenied = (err) => /permission[_ ]denied/i.test(String((err && (err.code || err.message)) || err || ''));

let refreshing = null;
export function refreshAuth() {
  if (!refreshing) {
    refreshing = ensureSignedIn(true).finally(() => { refreshing = null; });
  }
  return refreshing;
}

export async function withAuthRetry(fn) {
  await authReady;
  try {
    return await fn();
  } catch (err) {
    if (!isPermissionDenied(err)) throw err;
    await refreshAuth();
    return fn();
  }
}

export const courseRef = (code, sub = '') => ref(db, `${COURSES}/${code}${sub ? '/' + sub : ''}`);
export const liveRef = (code, sub = '') => ref(db, `${DB_ROOT}/live/${code}${sub ? '/' + sub : ''}`);
/**
 * 圖片欄位的獨立子樹 images/<CODE>/<gid>/<qid>/<imgId>（見 images.js）。
 * 不可以放在 courses/<CODE> 底下：主監聽訂閱整個課程節點，圖片放進去的話，
 * 每台裝置在任何人存檔時都會把所有圖片重新下載一次。這裡只在要顯示時用 get() 單張讀取。
 */
export const imageRef = (code, sub = '') => ref(db, `${DB_ROOT}/images/${code}${sub ? '/' + sub : ''}`);

export const notebookRef = (code, sub = '') => ref(db, `${DB_ROOT}/notebooks/${code}${sub ? '/' + sub : ''}`);
export const presenceRef = (code, sub = '') => ref(db, `${DB_ROOT}/notebookPresence/${code}${sub ? '/' + sub : ''}`);
/** 共享檔案區 files/<CODE>/{config, items/<scope>/<id>}（見 files.js）。不放在 courses 底下，理由同圖片。 */
export const filesRef = (code, sub = '') => ref(db, `${DB_ROOT}/files/${code}${sub ? '/' + sub : ''}`);
export const connectedRef = () => ref(db, '.info/connected');
