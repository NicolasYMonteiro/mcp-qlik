import https from 'node:https';
import { logErr } from '../config.js';

function parseSetCookie(header: string): { name: string; value: string } | null {
  const first = header.split(';')[0] || '';
  const eq = first.indexOf('=');
  if (eq <= 0) return null;
  return {
    name: first.slice(0, eq).trim(),
    value: first.slice(eq + 1).trim(),
  };
}

function mergeCookieHeader(base: string, extra: Array<{ name: string; value: string }>): string {
  const map = new Map<string, string>();
  for (const part of base.split(';')) {
    const p = part.trim();
    if (!p) continue;
    const eq = p.indexOf('=');
    if (eq <= 0) continue;
    map.set(p.slice(0, eq).trim(), p.slice(eq + 1).trim());
  }
  for (const e of extra) {
    if (e.name && e.value) map.set(e.name, e.value);
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function httpsGet(
  host: string,
  path: string,
  cookie: string,
): Promise<{ status: number; setCookies: string[] }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host,
        path,
        method: 'GET',
        headers: {
          Cookie: cookie,
          Accept: 'text/html,application/json',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
      },
      (res) => {
        const setCookies = res.headers['set-cookie'] || [];
        res.resume();
        res.on('end', () => {
          resolve({ status: res.statusCode || 0, setCookies });
        });
      },
    );
    req.on('error', reject);
    req.setTimeout(15000, () => {
      req.destroy(new Error('warm-up timeout'));
    });
    req.end();
  });
}

/**
 * Faz um GET autenticado no hub/sense e incorpora Set-Cookie (ex.: cookiesession1
 * do balanceador) ao header Cookie usado no WebSocket.
 */
export async function warmCookieJar(
  host: string,
  prefix: string,
  sessionCookie: string,
): Promise<string> {
  const p = prefix ? `/${prefix}` : '';
  const paths = [`${p}/hub/`, `${p}/sense/`, `${p}/qps/user`];
  let jar = sessionCookie;
  const receivedNames: string[] = [];

  for (const path of paths) {
    try {
      const res = await httpsGet(host, path || '/', jar);
      const extras: Array<{ name: string; value: string }> = [];
      for (const sc of res.setCookies) {
        const parsed = parseSetCookie(sc);
        if (parsed) {
          extras.push(parsed);
          receivedNames.push(parsed.name);
        }
      }
      if (extras.length) {
        jar = mergeCookieHeader(jar, extras);
      }
    } catch (err) {
      logErr(
        'cookie warm-up path fail',
        path,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  logErr('cookie warm-up done', {
    paths: paths.length,
    extraCookieNames: receivedNames,
    jarCookieNames: jar.split(';').map((c) => c.trim().split('=')[0]),
  });
  return jar;
}
