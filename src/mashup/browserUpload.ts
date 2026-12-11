/**
 * Upload mashup via fetch no browser autenticado (octet-stream).
 * Não usa CodeMirror — adequado para JS grande / chunks Vite.
 */
import {
  closeQlikBrowserSession,
  openQlikBrowserSession,
} from './browserSession.js';
import {
  parseUploadBody,
  sanitizeExtensionName,
  sanitizeExternalPath,
  type UploadResult,
} from './upload.js';

export async function uploadFilesViaBrowser(opts: {
  extensionName: string;
  files: Array<{ fileName: string; content: Buffer }>;
}): Promise<UploadResult[]> {
  const extensionName = sanitizeExtensionName(opts.extensionName);
  const files = opts.files.map((f) => ({
    fileName: sanitizeExternalPath(f.fileName),
    contentBase64: f.content.toString('base64'),
    bytes: f.content.length,
  }));

  if (files.length === 0) return [];

  const session = await openQlikBrowserSession({
    headless: true,
    startPath: `/dev-hub/mashup-editor/#qext{${extensionName}}`,
  });

  try {
    // Garante origem Dev Hub (cookies + CSRF de página)
    await session.page.waitForTimeout(1500);

    const raw = await session.page.evaluate(
      new Function(
        'payload',
        `return (async () => {
          const ext = payload.ext;
          const files = payload.files;
          function xrf() {
            const a = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
            let s = '';
            for (let i = 0; i < 16; i++) s += a[Math.floor(Math.random() * a.length)];
            return s;
          }
          const out = [];
          for (const f of files) {
            const key = xrf();
            const bin = Uint8Array.from(atob(f.contentBase64), function (c) {
              return c.charCodeAt(0);
            });
            const url =
              '/qrs/extension/' +
              encodeURIComponent(ext) +
              '/uploadfile?externalpath=' +
              encodeURIComponent(f.fileName) +
              '&overwrite=true&xrfkey=' +
              key;
            try {
              const res = await fetch(url, {
                method: 'POST',
                credentials: 'include',
                headers: {
                  'Content-Type': 'application/octet-stream',
                  'X-Qlik-Xrfkey': key,
                  Accept: '*/*',
                },
                body: bin,
              });
              let text = '';
              try {
                text = await res.text();
              } catch (e) {
                text = '';
              }
              out.push({
                fileName: f.fileName,
                status: res.status,
                ok: res.ok,
                body: String(text || '').slice(0, 800),
                bytes: f.bytes,
              });
            } catch (e) {
              out.push({
                fileName: f.fileName,
                status: 0,
                ok: false,
                body: String(e && e.message ? e.message : e),
                bytes: f.bytes,
                err: true,
              });
            }
          }
          return out;
        })()`,
      ) as (payload: {
        ext: string;
        files: typeof files;
      }) => Promise<
        Array<{
          fileName: string;
          status: number;
          ok: boolean;
          body: string;
          bytes: number;
          err?: boolean;
        }>
      >,
      { ext: extensionName, files },
    );

    return raw.map((item) => {
      const urlPath = `/qrs/extension/${extensionName}/uploadfile`;
      if (item.err || item.status === 0) {
        return {
          ok: false,
          fileName: item.fileName,
          extensionName,
          httpStatus: 0,
          urlPath,
          reason: `falha de rede no upload browser (${item.body})`,
          waf: null,
          responseSnippet: (item.body || '').slice(0, 500),
          bytesSent: item.bytes,
          channel: 'browser' as const,
        };
      }
      const parsed = parseUploadBody(item.status, item.body || '');
      return {
        ok: parsed.ok,
        fileName: item.fileName,
        extensionName,
        httpStatus: item.status,
        urlPath,
        reason: parsed.reason,
        waf: parsed.waf,
        responseSnippet: parsed.responseSnippet,
        bytesSent: item.bytes,
        channel: 'browser' as const,
      };
    });
  } finally {
    await closeQlikBrowserSession(session);
  }
}
