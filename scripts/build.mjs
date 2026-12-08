import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { Script, runInNewContext } from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv.includes('--cloud') ? 'cloud' : 'local';
const read = path => readFileSync(resolve(root, path), 'utf8').replace(/^\uFEFF/, '');
let ids = null;
if (mode === 'cloud') {
  let config;
  try { config = JSON.parse(read('workbuddy.local.json')); }
  catch { throw new Error('Cloud build requires a private workbuddy.local.json; see the example file.'); }
  ids = config.databaseIds;
  const sandbox = { window: { CadenceStore: {}, CadenceAttachments: {} } };
  runInNewContext(read('assets/sync.js'), sandbox);
  const fields = sandbox.window.CadenceSync.FIELDS;
  const missing = Object.keys(fields).filter(table => typeof ids?.[table] !== 'string' || !ids[table].trim() || ids[table].startsWith('REPLACE_'));
  if (missing.length) throw new Error('Cloud build needs database IDs for: ' + missing.join(', '));
  ids = Object.fromEntries(Object.keys(fields).map(table => [table, ids[table].trim()]));
}

let html = read('index.html');
const css = read('assets/theme.css') + '\n' + read('assets/stagnation.css');
let stylesInlined = false;
html = html.replace(/<link rel="stylesheet"[^>]*>/g, () => {
  if (stylesInlined) return '';
  stylesInlined = true;
  return '<style>' + css + '</style>';
}).replace(/<link rel="manifest"[^>]*>/, '').replace(/<script src="assets\/pwa\.js"><\/script>/, '');

const scripts = [...html.matchAll(/<script src="(assets\/[^"]+)"><\/script>/g)];
for (const [, path] of scripts) {
  let code = read(path);
  new Script(code, { filename: path });
  if (mode === 'cloud' && path === 'assets/sync.js') {
    code = code.replace(/const TABLE_DBID = \{[\s\S]*?\};/, 'const TABLE_DBID = ' + JSON.stringify(ids) + ';');
    const apis = Object.entries(ids).map(([table, id]) => JSON.stringify(table) + ':{' +
      ['getSchema', 'query', 'addRecord', 'updateRecord', 'deleteRecord'].map(method => method + ':params=>db.' + method + '({ ...params, databaseId:' + JSON.stringify(id) + ' })').join(',') + '}').join(',');
    code = code.replace(/\/\* @table-api:start \*\/[\s\S]*?\/\* @table-api:end \*\//,
      'function tableAPI(db,table){const apis={' + apis + '};if(!apis[table])throw new Error("Unknown database");return apis[table];}');
  }
  html = html.replace('<script src="' + path + '"></script>', '<script>' + code.replace(/<\/script/gi, '<\\/script') + '</script>');
}
if (/data-sp-database-id="@db:[a-z_]+"/.test(html)) {
  if (!ids) html = html.replace(/data-sp-database-id="@db:[a-z_]+"/g, '');
  else html = html.replace(/data-sp-database-id="@db:([a-z_]+)"/g, (_, table) => {
    if (!ids[table]) throw new Error('Unbound render marker: ' + table);
    return 'data-sp-database-id="' + ids[table] + '"';
  });
}
html = html.replace('<head>', '<head>\n<script>window.' + (mode === 'local' ? 'CADENCE_LOCAL_ONLY' : 'CADENCE_CLOUD_MODE') + '=true;</script>');
if (/\<script src=|<link rel="stylesheet"/.test(html)) throw new Error('Build left an external application asset.');
mkdirSync(resolve(root, 'dist'), { recursive: true });
const out = mode === 'local' ? 'dist/local.html' : 'dist/cloud-candidate.html';
writeFileSync(resolve(root, out), html);
console.log('Built ' + out + ' (' + Buffer.byteLength(html) + ' bytes; ' + scripts.length + ' scripts).');

