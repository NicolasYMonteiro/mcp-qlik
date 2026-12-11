import { config as loadEnv } from 'dotenv';
import { chromium } from 'playwright';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
loadEnv({ path: join(root, '.env') });

const host = process.env.QLIK_HOST || 'bihomologa.salvador.ba.gov.br';
const raw = process.env.QLIK_SESSION_COOKIE || '';
const eq = raw.indexOf('=');
const name = eq > 0 ? raw.slice(0, eq) : 'X-Qlik-Session';
const value = eq > 0 ? raw.slice(eq + 1) : raw;
const appId = '35708003-9693-40aa-95f3-e2c1051005de';

if (!value) {
	console.error('missing cookie');
	process.exit(1);
}

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ ignoreHTTPSErrors: true });
await context.addCookies([{ name, value, domain: host, path: '/' }]);
const page = await context.newPage();
page.setDefaultTimeout(90000);

await page.goto(`https://${host}/sense/app/${appId}/overview`, {
	waitUntil: 'domcontentloaded',
	timeout: 90000
});
await page.waitForTimeout(10000);

const out = await page.evaluate(async () => {
	const em = (window as any).engineModuleGlobal;
	if (!em || !em.getCurrentApp) {
		return {
			err: 'no engine',
			title: document.title,
			url: location.href,
			body: (document.body.innerText || '').slice(0, 400)
		};
	}
	const app = em.getCurrentApp();
	if (!app) return { err: 'no app' };

	const layout = await app.getAppLayout();
	const sheetList = await app.createSessionObject({
		qInfo: { qType: 'SheetList' },
		qAppObjectListDef: {
			qType: 'sheet',
			qData: { title: '/qMetaDef/title', description: '/qMetaDef/description', cells: '/cells' }
		}
	});
	const sl = await sheetList.getLayout();
	const sheets = (sl.qAppObjectList?.qItems || []).map((it: any) => ({
		id: it.qInfo.qId,
		title: it.qData?.title,
		types: (it.qData?.cells || []).map((c: any) => c.type),
		nCells: (it.qData?.cells || []).length
	}));

	const measureList = await app.createSessionObject({
		qInfo: { qType: 'MeasureList' },
		qMeasureListDef: { qType: 'measure', qData: { title: '/qMetaDef/title', def: '/qMeasure/qDef' } }
	});
	const ml = await measureList.getLayout();
	const measures = (ml.qMeasureList?.qItems || [])
		.map((m: any) => ({
			id: m.qInfo.qId,
			title: m.qMeta?.title,
			def: String(m.qData?.def || '').slice(0, 280)
		}))
		.filter((m: any) => /alerta|busca|cor|dose|reinic|tratad|dispensa/i.test((m.title || '') + m.def));

	return {
		title: layout.qTitle,
		reload: layout.qLastReloadTime,
		sheets,
		measures
	};
});

const outPath = join(root, '..', 'docs', '_live', '_tb_inventory.json');
writeFileSync(outPath, JSON.stringify({ pageUrl: page.url(), pageTitle: await page.title(), out }, null, 2), 'utf8');
console.log('wrote', outPath);
console.log(JSON.stringify({ pageUrl: page.url(), pageTitle: await page.title(), err: (out as any).err, nSheets: (out as any).sheets?.length, nMeas: (out as any).measures?.length }, null, 2));
await browser.close();
