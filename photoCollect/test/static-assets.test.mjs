// 靜態資源、PWA sw.js SHELL 快取清單、JS 語法與單一來源一致性檢查（純 Node，免啟動 wrangler）
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ok, eq, runStandalone } from './helpers.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUB = resolve(ROOT, 'public');

function readText(rel) {
  return readFileSync(resolve(ROOT, rel), 'utf8');
}

function listFiles(dirRel, exts) {
  const out = [];
  const walk = (abs, relPrefix) => {
    for (const ent of readdirSync(abs, { withFileTypes: true })) {
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      const full = resolve(abs, ent.name);
      if (ent.isDirectory()) walk(full, rel);
      else if (exts.some((x) => ent.name.endsWith(x))) out.push(rel);
    }
  };
  walk(resolve(ROOT, dirRel), dirRel);
  return out.sort();
}

function parseTomlVars(tomlText, section) {
  const vars = {};
  let cur = '';
  for (const raw of tomlText.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const sm = /^\[+([^\]]+)\]+$/.exec(line);
    if (sm) { cur = sm[1].trim(); continue; }
    if (cur === section) {
      const kv = /^([A-Za-z0-9_]+)\s*=\s*"([^"]*)"/.exec(line);
      if (kv) vars[kv[1]] = kv[2];
    }
  }
  return vars;
}

function extractHtmlLocalRefs(html) {
  const refs = [];
  const attrRe = /<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*"([^"]+)"/gi;
  for (const m of html.matchAll(attrRe)) {
    const u = m[1];
    if (!u || /^https?:\/\//i.test(u) || u.startsWith('data:') || u.startsWith('#')) continue;
    refs.push(u.split('?')[0].split('#')[0]);
  }
  return refs;
}

function extractJsImports(jsCode, webPath) {
  const dir = posix.dirname(webPath);
  const out = [];
  const staticRe = /\b(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const dynRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const re of [staticRe, dynRe]) {
    for (const m of jsCode.matchAll(re)) {
      const spec = m[1];
      if (!spec.startsWith('.') && !spec.startsWith('/')) continue;
      const resolved = spec.startsWith('/') ? spec : posix.normalize(posix.join(dir, spec));
      out.push(resolved);
    }
  }
  return out;
}

function tracePageResources(htmlRel, baseWebDir = '/') {
  const html = readText(htmlRel);
  const initial = extractHtmlLocalRefs(html).map((u) => (u.startsWith('/') ? u : posix.normalize(posix.join(baseWebDir, u))));
  const all = new Set(initial);
  const queue = initial.filter((u) => u.endsWith('.js'));
  const seenJs = new Set();
  while (queue.length) {
    const webPath = queue.shift();
    if (seenJs.has(webPath)) continue;
    seenJs.add(webPath);
    const fsPath = resolve(PUB, '.' + webPath);
    if (!existsSync(fsPath)) continue;
    const code = readFileSync(fsPath, 'utf8');
    for (const dep of extractJsImports(code, webPath)) {
      all.add(dep);
      if (dep.endsWith('.js') && !seenJs.has(dep)) queue.push(dep);
    }
  }
  return [...all].sort();
}

export async function staticAssetsTests() {
  console.log('[靜態資源與 SW SHELL 一致性]');
  const swText = readText('public/sw.js');
  const shellUrlMatch = /const\s+SHELL_URL\s*=\s*['"]([^'"]+)['"]/.exec(swText);
  const shellArrMatch = /const\s+SHELL\s*=\s*\[([\s\S]*?)\];/.exec(swText);
  ok(!!shellUrlMatch && !!shellArrMatch, 'sw.js 定義 SHELL_URL 與 SHELL 陣列');
  const shellUrl = shellUrlMatch ? shellUrlMatch[1] : '';
  const shellItems = [];
  if (shellArrMatch) {
    for (const raw of shellArrMatch[1].split(',')) {
      const t = raw.trim();
      if (!t) continue;
      if (t === 'SHELL_URL') { shellItems.push(shellUrl); continue; }
      const q = /^['"]([^'"]+)['"]$/.exec(t);
      if (q) shellItems.push(q[1]);
    }
  }
  const shellSet = new Set(shellItems);
  eq(shellItems.length, shellSet.size, 'sw.js SHELL 清單無重複項目');
  for (const item of shellItems) {
    if (item === shellUrl) continue;
    ok(existsSync(resolve(PUB, '.' + item)), `sw.js SHELL 項目存在於 public/：${item}`);
  }

  const uploadDeps = tracePageResources('public/upload.html', '/');
  for (const dep of uploadDeps) {
    if (dep === '/assets/og-default.png') continue; // OG 圖不在瀏覽器載入，不需進 shell
    ok(shellSet.has(dep), `upload.html 直接/遞迴相依資源已列於 sw.js SHELL：${dep}`);
  }

  const htmlPages = [
    ['public/index.html', '/'],
    ['public/admin.html', '/'],
    ['public/album.html', '/'],
    ['public/mine.html', '/'],
    ['public/upload.html', '/'],
    ['public/download/index.html', '/download/'],
    ['public/tools/index.html', '/tools/'],
    ['public/subtitle/index.html', '/subtitle/'],
    ['public/proof/index.html', '/proof/'],
  ];
  for (const [page, base] of htmlPages) {
    const deps = tracePageResources(page, base);
    ok(deps.length > 0, `${page} 成功掃描靜態資源 (${deps.length} 項)`);
    for (const dep of deps) {
      ok(existsSync(resolve(PUB, '.' + dep)), `${page} 引用資源存在：${dep}`);
    }
  }

  console.log('[JS 語法與架構檢查]');
  const jsFiles = [
    ...listFiles('src', ['.js']),
    ...listFiles('public', ['.js']),
    ...listFiles('test', ['.mjs']),
  ];
  let syntaxOk = 0;
  for (const f of jsFiles) {
    execFileSync(process.execPath, ['--check', resolve(ROOT, f)]);
    syntaxOk++;
  }
  ok(syntaxOk === jsFiles.length && syntaxOk > 0, `全專案 ${syntaxOk} 支 JS/MJS 檔案語法檢查通過`);

  const gdriveSrc = readText('src/gdrive.js');
  ok(!/from\s+['"]\.\/gphotos\.js['"]/.test(gdriveSrc), 'src/gdrive.js 未反向引用 ./gphotos.js（無循環依賴）');

  console.log('[單一來源與環境設定檢查]');
  const pkg = JSON.parse(readText('package.json'));
  const wrangler = readText('wrangler.toml');
  const prodVars = parseTomlVars(wrangler, 'vars');
  const stagingVars = parseTomlVars(wrangler, 'env.staging.vars');
  eq(prodVars.APP_VERSION, pkg.version, 'wrangler.toml [vars].APP_VERSION === package.json version');
  eq(stagingVars.APP_VERSION, pkg.version, 'wrangler.toml [env.staging.vars].APP_VERSION === package.json version');
  ok(/\[observability\][\s\S]*?\benabled\s*=\s*true/.test(wrangler), 'wrangler.toml 已開啟 [observability] enabled = true');
  ok(/\[env\.staging\]/.test(wrangler) && /mv-photo-collect-staging/.test(wrangler), 'wrangler.toml 已設定 [env.staging] 與 staging R2 bucket');
  ok(!/\b(?:DEV_MODE|DEV_TEST_JWKS|IMPORT_TEST_ORIGIN)\b/.test(wrangler), 'wrangler.toml 不含本機測試專用變數');

  const rootIdx = readText('index.html');
  const rootManifest = JSON.parse(readText('manifest.webmanifest'));
  const prodOrigin = 'https://mv-photo-collect.ikt-checkin.workers.dev/';
  ok(rootIdx.includes(`"${prodOrigin}"`) && rootManifest.start_url === prodOrigin, '入口 index.html 與 manifest.webmanifest 指向一致正式網址');
}

runStandalone(import.meta.url, staticAssetsTests);
