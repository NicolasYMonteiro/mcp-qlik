import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const docs = join(root, 'docs', '_live');

function load(name) {
  return JSON.parse(
    readFileSync(join(docs, `_alerta_b64_${name}.json`), 'utf8'),
  );
}

const html = load('html');
const css = load('css');
const js = load('js');

const expr =
  '(function(){\n' +
  '  function decUtf8(chunks){\n' +
  '    var bin = atob(chunks.join(""));\n' +
  '    var bytes = new Uint8Array(bin.length);\n' +
  '    for (var i=0;i<bin.length;i++) bytes[i]=bin.charCodeAt(i);\n' +
  '    return new TextDecoder("utf-8").decode(bytes);\n' +
  '  }\n' +
  '  window.__ALERTA_PAYLOAD = window.__ALERTA_PAYLOAD || {};\n' +
  '  window.__ALERTA_PAYLOAD.html = decUtf8(' +
  JSON.stringify(html.chunks) +
  ');\n' +
  '  window.__ALERTA_PAYLOAD.css = decUtf8(' +
  JSON.stringify(css.chunks) +
  ');\n' +
  '  window.__ALERTA_PAYLOAD.js = decUtf8(' +
  JSON.stringify(js.chunks) +
  ');\n' +
  '  return {\n' +
  '    keys: Object.keys(window.__ALERTA_PAYLOAD),\n' +
  '    htmlLen: window.__ALERTA_PAYLOAD.html.length,\n' +
  '    cssLen: window.__ALERTA_PAYLOAD.css.length,\n' +
  '    jsLen: window.__ALERTA_PAYLOAD.js.length,\n' +
  '    hasApp: window.__ALERTA_PAYLOAD.js.indexOf("e5d3f7aa")>=0\n' +
  '  };\n' +
  '})()';

const out = join(docs, '_alerta_inject_expr.js');
writeFileSync(out, expr);
console.log('wrote', out, 'bytes', Buffer.byteLength(expr));
