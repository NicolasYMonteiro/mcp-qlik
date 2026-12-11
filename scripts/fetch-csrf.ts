/**
 * Obtém qlik-csrf-token via GET /qps/csrftoken (header da resposta).
 * Não imprime cookie nem o token completo se --mask.
 */
import { config } from "dotenv";
import https from "https";
import { normalizeSessionCookie } from "../src/config.ts";
import { warmCookieJar } from "../src/qix/cookieJar.ts";

config({ path: ".env" });

const host = process.env.QLIK_HOST || "bihomologa.salvador.ba.gov.br";
const prefix = (process.env.QLIK_PREFIX || "").replace(/^\/+|\/+$/g, "");
const jar = await warmCookieJar(
  host,
  prefix,
  normalizeSessionCookie(process.env.QLIK_SESSION_COOKIE || ""),
);
const path = `${prefix ? `/${prefix}` : ""}/qps/csrftoken`;

const result = await new Promise<{
  status?: number;
  token: string | null;
  headerKeys: string[];
  setCookieNames: string[];
}>((resolve, reject) => {
  https
    .get(
      {
        host,
        path,
        headers: {
          Cookie: jar,
          Origin: `https://${host}`,
          Referer: `https://${host}/`,
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          Accept: "*/*",
        },
      },
      (res) => {
        const headers = res.headers;
        const tokenRaw =
          headers["qlik-csrf-token"] ||
          headers["Qlik-Csrf-Token"] ||
          headers["qlik-csrf-token".toLowerCase()];
        const token = Array.isArray(tokenRaw)
          ? tokenRaw[0]
          : typeof tokenRaw === "string"
            ? tokenRaw
            : null;
        const setCookie = headers["set-cookie"] || [];
        const setCookieNames = (Array.isArray(setCookie) ? setCookie : [setCookie])
          .map((c) => String(c).split("=")[0])
          .filter(Boolean);
        res.resume();
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            token,
            headerKeys: Object.keys(headers),
            setCookieNames,
          }),
        );
      },
    )
    .on("error", reject);
});

const mask = process.argv.includes("--mask");
console.log(
  JSON.stringify(
    {
      path,
      status: result.status,
      tokenPresent: Boolean(result.token),
      tokenLength: result.token?.length ?? 0,
      tokenPreview: result.token
        ? mask
          ? `${result.token.slice(0, 4)}…${result.token.slice(-4)}`
          : result.token
        : null,
      headerKeys: result.headerKeys,
      setCookieNames: result.setCookieNames,
      wsExample: result.token
        ? `wss://${host}${prefix ? `/${prefix}` : ""}/app/engineData?qlik-csrf-token=${mask ? "<token>" : result.token}`
        : null,
    },
    null,
    2,
  ),
);
