import { config as loadEnv } from 'dotenv';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
loadEnv({ path: join(root, '.env') });

const host = process.env.QLIK_HOST || 'bihomologa.salvador.ba.gov.br';
const cookie = process.env.QLIK_SESSION_COOKIE || '';
const csrf = process.env.QLIK_CSRF_TOKEN || '';
const live = join(root, '..', 'docs', '_live');

const urls = [
	`https://${host}/extensions/Tuberculose_Pulmonar_Acompanhamento/Tuberculose_Pulmonar_Acompanhamento.js`,
	`https://${host}/extensions/Tuberculose_Pulmonar_Acompanhamento/Tuberculose_Pulmonar_Acompanhamento_v2.js`,
	`https://${host}/extensions/Tuberculose_Pulmonar_Acompanhamento/Tuberculose_Pulmonar_Acompanhamento.html`
];

const headers: Record<string, string> = {
	Cookie: cookie,
	'X-Qlik-Xrfkey': '0123456789abcdef'
};
if (csrf) headers['qlik-csrf-token'] = csrf;

const summary: unknown[] = [];
for (const url of urls) {
	const res = await fetch(url, { headers });
	const text = await res.text();
	const base = url.split('/').pop() || 'file';
	writeFileSync(join(live, `_fetched_${base}`), text, 'utf8');
	summary.push({
		base,
		status: res.status,
		len: text.length,
		snip: text.slice(0, 120).replace(/\s+/g, ' ')
	});
}
writeFileSync(join(live, '_fetched_tb_summary.json'), JSON.stringify(summary, null, 2), 'utf8');
console.log(JSON.stringify(summary, null, 2));
