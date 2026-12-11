import { config } from "dotenv";
import https from "https";
import { normalizeSessionCookie } from "../src/config.ts";
import { warmCookieJar } from "../src/qix/cookieJar.ts";

config({ path: ".env" });

const host = process.env.QLIK_HOST || "bihomologa.salvador.ba.gov.br";
const jar = await warmCookieJar(
  host,
  "",
  normalizeSessionCookie(process.env.QLIK_SESSION_COOKIE || ""),
);

const body = await new Promise<string>((resolve, reject) => {
  https
    .get(
      {
        host,
        path: "/sense/app/2a77545d-4013-4be8-a89e-5c22bb94392b",
        headers: { Cookie: jar, "User-Agent": "Mozilla/5.0" },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (d) => chunks.push(d));
        res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      },
    )
    .on("error", reject);
});

const s = body;
const title = (s.match(/<title>([^<]*)<\/title>/i) || [])[1];
const requireCfg = (s.match(/require\.config\((\{[\s\S]*?\})\);/) || [])[1];
const configKeys = requireCfg
  ? [...requireCfg.matchAll(/"([a-zA-Z0-9_]+)"\s*:/g)].map((m) => m[1]).slice(0, 40)
  : [];

console.log(
  JSON.stringify(
    {
      len: s.length,
      title,
      hasRequire: /require\.config/i.test(s),
      hasQlik: /qlik/i.test(s),
      hasTicket: /ticket|qlikTicket/i.test(s),
      hasWss: /wss:\/\//i.test(s),
      hasEngineData: /engineData/i.test(s),
      hasWebsocket: /websocket/i.test(s),
      hasLogin: /login|autentic/i.test(s),
      configKeys,
      headSnippet: s.slice(0, 500).replace(/\s+/g, " "),
    },
    null,
    2,
  ),
);
