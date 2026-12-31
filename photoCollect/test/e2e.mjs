// 端對端與單元測試總指揮（Node 22、原生 fetch、無測試框架）
// 用法：
//   BASE_URL=http://localhost:8787 node test/e2e.mjs                  # 跑全部測試套件
//   BASE_URL=http://localhost:8787 node test/e2e.mjs static unit     # 只跑指定套件
import { getResult } from './helpers.mjs';
import { staticAssetsTests } from './static-assets.test.mjs';
import { coreTests } from './core.test.mjs';
import { unitTests } from './unit.test.mjs';
import { authTests } from './auth.test.mjs';
import { mineAlbumTests } from './mine-album.test.mjs';
import { multidayRotationTests } from './multiday-rotation.test.mjs';
import { importTests } from './import.test.mjs';
import { gphotosTests } from './gphotos.test.mjs';
import { gdriveVideoTests } from './gdrive.test.mjs';
import { tagsUnitTests, tagsTests } from './tags.test.mjs';
import { guestTests, guestUnitTests } from './guest.test.mjs';
import { subtitleTests } from './subtitle.test.mjs';
import { proofTests, proofUnitTests } from './proof.test.mjs';

const SUITES = {
  static: staticAssetsTests,
  subtitle: subtitleTests,
  core: coreTests,
  unit: unitTests,
  auth: authTests,
  'mine-album': mineAlbumTests,
  'multiday-rotation': multidayRotationTests,
  import: importTests,
  gphotos: gphotosTests,
  gdrive: gdriveVideoTests,
  'tags-unit': tagsUnitTests,
  tags: tagsTests,
  'guest-unit': guestUnitTests,
  guest: guestTests,
  'proof-unit': proofUnitTests,
  proof: proofTests,
};

async function main() {
  const args = process.argv.slice(2);
  const selected = args.length ? args : Object.keys(SUITES);
  for (const name of selected) {
    if (!SUITES[name]) {
      console.error(`未知測試套件：${name}（可用：${Object.keys(SUITES).join(', ')}）`);
      process.exit(1);
    }
  }
  for (const name of selected) {
    await SUITES[name]();
  }
  const { pass, fail } = getResult();
  console.log(`\n結果：通過 ${pass} 項，失敗 ${fail} 項`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error('測試異常', e);
  process.exit(1);
});
