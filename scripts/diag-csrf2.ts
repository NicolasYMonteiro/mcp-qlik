import { config } from "dotenv";
import https from "https";
import WebSocket from "ws";
import { normalizeSessionCookie } from "../src/config.ts";
import { warmCookieJar } from "../src/qix/cookieJar.ts";

config({ path: ".env" });

const host = process.env.QLIK_HOST || "bihomologa.salvador.ba.gov.br";
const jar = await warmCookieJar(
  host,
  "",
  normalizeSessionCookie(process.env.QLIK_SESSION_COOKIE || ""),
);

function req(
  path: string,
  extra: Record<string, string> = {},
): Promise<{ status?: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    https
      .get(
        {
          host,
          path,
          headers: {
            Cookie: jar,
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            Accept: "application/json",
            ...extra,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (d) => chunks.push(d));
          res.on("end", () =>
            resolve({
              status: res.statusCode,
              headers: res.headers as Record<string, unknown>,
              body: Buffer.concat(chunks).toString("utf8").slice(0, 400),
            }),
          );
        },
      )
      .on("error", reject);
  });
}

const probes = [
  ["/api/v1/csrf-token", {}],
  ["/api/v1/csrf-token", { "qlik-csrf-token": "1" }],
  ["/qps/user", { "qlik-csrf-token": "1" }],
  ["/sense/app/2a77545d-4013-4be8-a89e-5c22bb94392b", {}],
];

for (const [path, extra] of probes) {
  try {
    const r = await req(path, extra as Record<string, string>);
    const headerKeys = Object.keys(r.headers);
    const csrfHeaders = Object.fromEntries(
      Object.entries(r.headers).filter(([k]) => /csrf|token|xrf/i.test(k)),
    );
    console.log(
      JSON.stringify({
        path,
        extra,
        status: r.status,
        csrfHeaders,
        headerKeys,
        body: r.body.replace(/\s+/g, " ").slice(0, 200),
      }),
    );
  } catch (e) {
    console.log(JSON.stringify({ path, err: String(e) }));
  }
}

// Se achar token no HTML do app
try {
  const r = await req("/sense/app/2a77545d-4013-4be8-a89e-5c22bb94392b");
  const m = r.body.match(/qlik-csrf-token["'=\s:]+([A-Za-z0-9_-]+)/i);
  console.log(
    JSON.stringify({
      htmlTokenFound: Boolean(m),
      tokenLen: m ? m[1].length : 0,
      bodyLen: r.body.length,
      status: r.status,
    }),
  );
} catch (e) {
  console.log(JSON.stringify({ htmlErr: String(e) }));
}
