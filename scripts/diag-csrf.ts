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

function get(path: string): Promise<{
  status?: number;
  headers: Record<string, string | string[] | undefined>;
  bodyHead: string;
}> {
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
            Accept: "*/*",
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (d) => chunks.push(d));
          res.on("end", () => {
            const body = Buffer.concat(chunks).toString("utf8");
            resolve({
              status: res.statusCode,
              headers: res.headers as Record<string, string | string[] | undefined>,
              bodyHead: body.slice(0, 300).replace(/\s+/g, " "),
            });
          });
        },
      )
      .on("error", reject);
  });
}

const paths = [
  "/qps/csrf",
  "/api/v1/csrf-token",
  "/sense/",
  "/resources/qmc/fonts/",
];

for (const p of paths) {
  try {
    const r = await get(p);
    const interesting = Object.fromEntries(
      Object.entries(r.headers).filter(([k]) =>
        /csrf|token|set-cookie|qlik/i.test(k),
      ),
    );
    console.log(
      JSON.stringify({
        path: p,
        status: r.status,
        interesting,
        bodyHasToken: /csrf|qlik-csrf/i.test(r.bodyHead),
      }),
    );
  } catch (e) {
    console.log(JSON.stringify({ path: p, err: String(e) }));
  }
}
