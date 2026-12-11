/**
 * Cria mashup no Dev Hub (Create new mashup) via Playwright.
 * Se a extensão já existir, devolve alreadyExists sem recriar.
 */
import {
  closeQlikBrowserSession,
  openQlikBrowserSession,
} from './browserSession.js';
import { sanitizeExtensionName } from './upload.js';

export type CreateExtensionResult = {
  ok: boolean;
  extensionName: string;
  alreadyExists: boolean;
  created: boolean;
  editorUrl: string | null;
  probeHtmlStatus: number | null;
  reason: string;
  uploads: Array<{ url: string; status: number; ok: boolean }>;
};

async function probeHtmlStatus(
  page: import('playwright').Page,
  extensionName: string,
): Promise<number> {
  return page.evaluate(
    new Function(
      'extName',
      `return (async () => {
        try {
          const r = await fetch(
            '/extensions/' + extName + '/' + extName + '.html?_=' + Date.now(),
            { credentials: 'include', cache: 'no-store' }
          );
          return r.status;
        } catch (e) {
          return 0;
        }
      })()`,
    ) as (extName: string) => Promise<number>,
    extensionName,
  );
}

export async function createMashupExtension(opts: {
  extensionName: string;
  /** Se true, não cria — só reporta existência. */
  dryRun?: boolean;
}): Promise<CreateExtensionResult> {
  const extensionName = sanitizeExtensionName(opts.extensionName);
  const uploads: Array<{ url: string; status: number; ok: boolean }> = [];

  const session = await openQlikBrowserSession({
    headless: true,
    startPath: '/dev-hub/mashup-editor/',
  });

  try {
    const { page, host } = session;
    page.on('response', (resp) => {
      const u = resp.url();
      if (!/\/uploadfile|\/qrs\/extension\/upload/i.test(u)) return;
      uploads.push({
        url: u.replace(/^https?:\/\/[^/]+/, ''),
        status: resp.status(),
        ok: resp.ok(),
      });
    });

    await page.waitForTimeout(3000);
    let status = await probeHtmlStatus(page, extensionName);

    if (status === 200) {
      return {
        ok: true,
        extensionName,
        alreadyExists: true,
        created: false,
        editorUrl: `https://${host}/dev-hub/mashup-editor/#qext{${extensionName}}`,
        probeHtmlStatus: status,
        reason: 'extensão já existe',
        uploads,
      };
    }

    if (opts.dryRun) {
      return {
        ok: true,
        extensionName,
        alreadyExists: false,
        created: false,
        editorUrl: null,
        probeHtmlStatus: status,
        reason: 'dryRun: extensão não existe; create não executado',
        uploads,
      };
    }

    // Create new mashup
    const createBtn = page.getByText('Create new mashup', { exact: true });
    if ((await createBtn.count()) > 0) {
      await createBtn.first().click();
    } else {
      const top = page.getByText(/Create new project/i);
      if ((await top.count()) > 0) await top.first().click();
      await page.waitForTimeout(800);
      const item = page.getByText('Create new mashup', { exact: true });
      await item.first().click();
    }
    await page.waitForTimeout(1500);

    const nameInput = page
      .locator(
        'input[ng-model*="name"], input[placeholder*="Name" i], .lui-dialog input[type="text"], dialog input[type="text"]',
      )
      .first();
    await nameInput.waitFor({ state: 'visible', timeout: 15000 });
    await nameInput.fill('');
    await nameInput.fill(extensionName);

    const templateSelect = page
      .locator(
        'select[ng-model*="template"], select:has(option[value="basic-mashup-template"])',
      )
      .first();
    if ((await templateSelect.count()) > 0) {
      await templateSelect.selectOption({ value: 'basic-mashup-template' });
    }

    await page.waitForTimeout(500);
    const createEdit = page.locator(
      'button:has-text("Create & edit"), button:has-text("Create & Edit"), .lui-button:has-text("Create")',
    );
    await createEdit.last().click();
    await page.waitForTimeout(12000);

    if (!page.url().includes(extensionName)) {
      await page.goto(
        `https://${host}/dev-hub/mashup-editor/#qext{${extensionName}}`,
        { waitUntil: 'domcontentloaded', timeout: 120000 },
      );
      await page.waitForTimeout(5000);
    }

    status = await probeHtmlStatus(page, extensionName);
    const created = status === 200;
    return {
      ok: created,
      extensionName,
      alreadyExists: false,
      created,
      editorUrl: page.url(),
      probeHtmlStatus: status,
      reason: created
        ? 'mashup criado no Dev Hub'
        : `create concluído mas probe HTML=${status}`,
      uploads,
    };
  } finally {
    await closeQlikBrowserSession(session);
  }
}
