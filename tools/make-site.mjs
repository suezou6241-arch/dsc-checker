// 公開用フォルダ site/ を生成する（アプリに必要なファイルのみをコピー）。
// 仕様書・テスト・ビルド用スクリプト・node_modules は含めない。
// 使い方: node tools/make-site.mjs   （または npm run site）
import { cpSync, rmSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'site');

const FILES = [
  'index.html', 'style.css', 'sw.js', 'manifest.webmanifest',
  'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png',
];

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'js'), { recursive: true });
for (const f of FILES) cpSync(join(root, f), join(out, f));
for (const f of readdirSync(join(root, 'js'))) cpSync(join(root, 'js', f), join(out, 'js', f));

const count = (d) => readdirSync(d).reduce((n, f) => n + (statSync(join(d, f)).isDirectory() ? count(join(d, f)) : 1), 0);
console.log(`site/ を生成しました (${count(out)} ファイル)`);
