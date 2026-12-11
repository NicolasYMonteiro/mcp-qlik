import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { config as loadEnv } from "dotenv";
import { normalizeSessionCookie } from "../src/config.ts";
import { warmCookieJar } from "../src/qix/cookieJar.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
loadEnv({ path: join(root, "mcp-qlik", ".env") });
const live = join(root, "docs", "_live");
const base = join(root, "painéis", "hanseníase", "mashup-alerta");

function load(name) {
  return readFileSync(join(base, name));
}

const files = [
  { fileName: "MashUp_Alerta_Hanseniase.qext", body: load("MashUp_Alerta_Hanseniase.qext") },
  { fileName: "MashUp_Alerta_Hanseniase.html", body: load("MashUp_Alerta_Hanseniase.html") },
  { fileName: "MashUp_Alerta_Hanseniase.css", body: load("MashUp_Alerta_Hanseniase.css") },
  { fileName: "MashUp_Alerta_Hanseniase.js", body: load("MashUp_Alerta_Hanseniase.js") },
  { fileName: "MashUp_Alerta_Hanseniase_v2.js", body: load("MashUp_Alerta_Hanseniase_v2.js") },
];

const host = process.env.QLIK_HOST || "bihomologa.salvador.ba.gov.br";
const cookie = normalizeSessionCookie(process.env.QLIK_SESSION_COOKIE || "");
if (!cookie) {
  console.error("missing QLIK_SESSION_COOKIE");
  process.exit(1);
}
await warmCookieJar({ host, cookie });

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ ignoreHTTPSErrors: true });
await context.addCookies([{
  name: cookie.split("=")[0],
  value: cookie.substring(cookie.indexOf("=") + 1),
  domain: host,
  path: "/",
}]);
const page = await context.newPage();
await page.goto(`https://${host}/dev-hub/mashup-editor/#qext{MashUp_Alerta_Hanseniase}`, { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForTimeout(2000);

const results = [];
for (const f of files) {
  const b64 = f.body.toString("base64");
  const result = await page.evaluate(async ({ fileName, b64 }) => {
    function xrf() {
      let s = "", hex = "0123456789abcdef";
      for (let i = 0; i < 16; i++) s += hex[Math.floor(Math.random() * 16)];
      return s;
    }
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const xrfkey = xrf();
    const url = `/qrs/extension/MashUp_Alerta_Hanseniase/uploadfile?externalpath=${encodeURIComponent(fileName)}&overwrite=true&xrfkey=${xrfkey}`;
    const res = await fetch(url, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Qlik-Xrfkey": xrfkey,
      },
      body: bytes,
    });
    const text = await res.text();
    return { fileName, status: res.status, ok: res.ok, snippet: text.slice(0, 200) };
  }, { fileName: f.fileName, b64 });
  results.push(result);
  console.log(JSON.stringify(result));
}
await browser.close();
const failed = results.filter((r) => !r.ok);
process.exit(failed.length ? 1 : 0);