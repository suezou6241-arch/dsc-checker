// 1ファイル完結版 dist/dsc.html を生成する（外部ファイル不要・サーバー不要）。
// 使い方: node tools/build-single.mjs   （または npm run build）
//
// ES Modules はファイル直開き(file://)では動かないため、モジュールを連結して通常の
// <script> に埋め込む。各モジュールの top-level 名が衝突しないことが前提。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

// 依存順（先に使われるものから）
const MODULES = ['js/config.js', 'js/logic.js', 'js/store.js', 'js/drive.js', 'js/app.js'];

function flatten(src, file) {
  let out = src
    .replace(/^import[\s\S]*?from\s+'[^']+';\s*$/gm, '') // import 文（複数行対応）
    .replace(/^export\s+(?=(?:async\s+)?(?:const|let|function)\b)/gm, ''); // export 修飾子
  if (/^\s*(import|export)\b/m.test(out)) throw new Error(`${file}: import/export が残っています`);
  if (file.endsWith('app.js')) out = out.replace(/\bstore\.(load|save)\(/g, '$1(');
  return `// ---- ${file} ----\n${out}`;
}

const script = MODULES.map((f) => flatten(read(f), f)).join('\n');
if (script.includes('</script')) throw new Error('"</script" がスクリプト内に含まれています');

// 重複した top-level 宣言を検出（連結で壊れるのを防ぐ）
const seen = new Map();
for (const m of script.matchAll(/^(?:async\s+)?(?:const|let|function)\s+([A-Za-z_$][\w$]*)/gm)) {
  if (seen.has(m[1])) throw new Error(`top-level 名が重複しています: ${m[1]}`);
  seen.set(m[1], true);
}

let html = read('index.html');
const css = read('style.css');
html = html
  .replace(/\s*<link rel="manifest"[^>]*>/, '')
  .replace(/\s*<link rel="icon"[^>]*>/, '')
  .replace(/\s*<link rel="apple-touch-icon"[^>]*>/, '')
  .replace(/<link rel="stylesheet" href="style.css">/, () => `<style>\n${css}\n</style>`)
  .replace(/<script type="module" src="js\/app.js"><\/script>/, () => `<script>\n(() => {\n${script}\n})();\n</script>`);

if (html.includes('src="js/') || html.includes('href="style.css"')) throw new Error('外部参照が残っています');

mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist', 'dsc.html'), html, 'utf8');
console.log(`dist/dsc.html を生成しました (${(html.length / 1024).toFixed(1)} KB)`);
