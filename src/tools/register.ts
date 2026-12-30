import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { runLoginCapture } from '../auth/loginCapture.js';
import { loadCatalog } from '../catalog.js';
import { createMashupExtension } from '../mashup/createExtension.js';
import {
  fetchExtensionFile,
  listExtensionFiles,
} from '../mashup/fetchFiles.js';
import { saveMashupFiles } from '../mashup/saveFiles.js';
import { smokeMashupExtension } from '../mashup/smokeExtension.js';
import { getQixClient } from '../qix/session.js';

/** Perfil de tools: mitiga truncagem do Cursor (~24 tools/server). */
export type McpToolProfile = 'read' | 'write' | 'all';

/** Leitura + estado (baseline + P0 sem mashup_save). */
export const READ_TOOLS = [
  'qlik_status',
  'qlik_catalog',
  'qlik_open_app',
  'qlik_list_sheets',
  'qlik_list_objects',
  'qlik_get_object',
  'qlik_read_measure',
  'qlik_measure_aggr_stats',
  'qlik_current_selections',
  'qlik_list_fields',
  'qlik_field_values',
  'qlik_list_measures',
  'qlik_get_measure',
  'qlik_list_dimensions',
  'qlik_select',
  'qlik_clear_field',
  'qlik_clear_all',
  'qlik_get_variable',
  'qlik_set_variable',
  'qlik_hypercube',
  'qlik_get_script',
  'qlik_app_info',
  'qlik_close_app',
] as const;

/** Escrita tipada + mashup + script/reload (+ helpers de sessão).
 * Inclui qlik_evaluate / qlik_session_user (fora do read p/ teto ~24 tools). */
export const WRITE_TOOLS = [
  'qlik_status',
  'qlik_open_app',
  'qlik_close_app',
  'qlik_app_info',
  'qlik_evaluate',
  'qlik_session_user',
  'qlik_mashup_save',
  'qlik_mashup_create',
  'qlik_mashup_smoke',
  'qlik_login_capture',
  'qlik_do_save',
  'qlik_create_measure',
  'qlik_update_measure',
  'qlik_create_object',
  'qlik_create_sheet',
  'qlik_update_sheet_cells',
  'qlik_set_properties',
  'qlik_destroy_object',
  'qlik_mashup_fetch',
  'qlik_mashup_list_files',
  'qlik_set_script',
  'qlik_do_reload',
] as const;

export function parseMcpProfile(raw?: string | null): McpToolProfile {
  const v = String(raw || 'all')
    .trim()
    .toLowerCase();
  if (v === 'read' || v === 'write' || v === 'all') return v;
  throw new Error(
    `QLIK_MCP_PROFILE inválido: ${raw} (use read | write | all)`,
  );
}

function ok(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function fail(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }],
  };
}

export function registerTools(
  server: McpServer,
  profile: McpToolProfile = 'all',
): void {
  const qix = getQixClient();
  const readSet = new Set<string>(READ_TOOLS);
  const writeSet = new Set<string>(WRITE_TOOLS);
  const allow = (name: string): boolean => {
    if (profile === 'all') return true;
    if (profile === 'read') return readSet.has(name);
    return writeSet.has(name);
  };

  const _registerTool = server.registerTool.bind(server);
  (server as unknown as { registerTool: (...args: unknown[]) => unknown }).registerTool = (
    name: unknown,
    ...rest: unknown[]
  ) => {
    if (typeof name !== 'string' || !allow(name)) return undefined;
    return (_registerTool as (...a: unknown[]) => unknown)(name, ...rest);
  };

  server.registerTool(
    'qlik_status',
    {
      title: 'Status da conexão Qlik',
      description:
        'Mostra host, cookie/CSRF, testAppId (sandbox closed-loop) e apps em cache. Não abre app.',
      inputSchema: {},
    },
    async () => {
      try {
        return ok(qix.status());
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_catalog',
    {
      title: 'Catálogo do painel',
      description:
        'Lista indicadores, appIds e objectOrMeasure do Painel Geral do Secretário (docs/qlik-e-mashup.md).',
      inputSchema: {
        keyContains: z
          .string()
          .optional()
          .describe('Filtro opcional por substring da chave (ex.: vacinal, regulação)'),
      },
    },
    async ({ keyContains }) => {
      try {
        const catalog = loadCatalog();
        const needle = (keyContains || '').toLowerCase();
        const indicators = needle
          ? catalog.indicators.filter((i) => i.key.toLowerCase().includes(needle))
          : catalog.indicators;
        return ok({
          generatedAt: catalog.generatedAt,
          source: catalog.source,
          host: catalog.host,
          count: indicators.length,
          indicators,
          referenceSheets: (catalog as { referenceSheets?: unknown }).referenceSheets,
        });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_open_app',
    {
      title: 'Abrir app Qlik',
      description:
        'Abre (ou reusa) um app via engine QIX. Usa fila serial. Requer QLIK_SESSION_COOKIE.',
      inputSchema: {
        appId: z.string().describe('GUID do app Qlik'),
      },
    },
    async ({ appId }) => {
      try {
        await qix.openApp(appId);
        return ok({ opened: true, appId, cachedApps: qix.status().cachedApps });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_list_sheets',
    {
      title: 'Listar folhas',
      description: 'Lista folhas do app (qId e título).',
      inputSchema: {
        appId: z.string(),
      },
    },
    async ({ appId }) => {
      try {
        const sheets = await qix.listSheets(appId);
        return ok({ appId, count: sheets.length, sheets });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_list_objects',
    {
      title: 'Listar objetos da folha',
      description: 'Lista células (qId, tipo, título) de uma folha.',
      inputSchema: {
        appId: z.string(),
        sheetId: z.string(),
      },
    },
    async ({ appId, sheetId }) => {
      try {
        const objects = await qix.listObjects(appId, sheetId);
        return ok({ appId, sheetId, count: objects.length, objects });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_get_object',
    {
      title: 'Ler objeto',
      description:
        'getLayout + primeira página do hipercubo (compacto) + seleções atuais. Não inventa número.',
      inputSchema: {
        appId: z.string(),
        objectId: z.string(),
        topRows: z.number().int().min(1).max(50).optional(),
      },
    },
    async ({ appId, objectId, topRows }) => {
      try {
        const result = await qix.getObject(appId, objectId, { topRows });
        return ok(result);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_read_measure',
    {
      title: 'Ler medida mestra',
      description:
        'Cria hipercubo de sessão com qLibraryId e qDef vazio (padrão lib: do mashup). Devolve qText/qNum + seleções.',
      inputSchema: {
        appId: z.string(),
        measureId: z
          .string()
          .describe('Id da medida mestra, com ou sem prefixo lib: (ex.: RAsCqu ou lib:RAsCqu)'),
      },
    },
    async ({ appId, measureId }) => {
      try {
        const result = await qix.readMeasure(appId, measureId);
        return ok(result);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_measure_aggr_stats',
    {
      title: 'Média e máxima por dimensão',
      description:
        'Lê a qDef da medida mestra e calcula no engine Avg(Aggr(def, dim)) e Max(Aggr(def, dim)). Padrão dim=Ano.',
      inputSchema: {
        appId: z.string(),
        measureId: z
          .string()
          .describe('Id da medida mestra, com ou sem prefixo lib:'),
        dimension: z
          .string()
          .optional()
          .describe('Campo de dimensão para Aggr (padrão Ano)'),
      },
    },
    async ({ appId, measureId, dimension }) => {
      try {
        const result = await qix.readMeasureAggrStats(
          appId,
          measureId,
          dimension || 'Ano',
        );
        return ok(result);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_current_selections',
    {
      title: 'Seleções atuais',
      description: 'Lista campos e valores selecionados no app.',
      inputSchema: {
        appId: z.string(),
      },
    },
    async ({ appId }) => {
      try {
        const selections = await qix.getCurrentSelections(appId);
        return ok({ appId, selections });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_mashup_save',
    {
      title: 'Publicar arquivos do mashup',
      description:
        'Upload Dev Hub (POST /qrs/extension/.../uploadfile). transport auto: Node https, com fallback Playwright/Chrome; .js ou arquivos >=50KB preferem browser fetch octet-stream (não CodeMirror). Aceita files[] e/ou localDir (lote). externalpath pode ser aninhado (assets/x.js). Log por arquivo com channel node|browser. Não imprime cookie.',
      inputSchema: {
        extensionName: z
          .string()
          .optional()
          .describe('Nome da extensão (padrão Painel_Geral_do_Secretario)'),
        files: z
          .array(
            z.object({
              fileName: z
                .string()
                .describe(
                  'Nome remoto (flat ou aninhado), ex.: Ext.js ou assets/chunk.js',
                ),
              localPath: z
                .string()
                .describe('Caminho local do arquivo (relativo ao repo ou absoluto)'),
            }),
          )
          .optional()
          .describe('Arquivos a publicar'),
        localDir: z
          .string()
          .optional()
          .describe(
            'Pasta local: publica todos os arquivos (relative path = externalpath). Preferir build flat.',
          ),
        transport: z
          .enum(['auto', 'node', 'browser'])
          .optional()
          .describe('Canal de upload (padrão auto)'),
      },
    },
    async ({ extensionName, files, localDir, transport }) => {
      try {
        const result = await saveMashupFiles({
          extensionName,
          files,
          localDir,
          transport,
        });
        return ok(result);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_mashup_create',
    {
      title: 'Criar mashup no Dev Hub',
      description:
        'Cria extensão mashup via UI Dev Hub (Create new mashup + template basic). Se já existir (GET html 200), devolve alreadyExists. Requer Chrome (PW_CHANNEL) e sessão válida. dryRun só sonda existência.',
      inputSchema: {
        extensionName: z.string().describe('Nome da nova extensão (sem espaços)'),
        dryRun: z
          .boolean()
          .optional()
          .describe('Se true, não cria — só reporta se existe'),
      },
    },
    async ({ extensionName, dryRun }) => {
      try {
        return ok(await createMashupExtension({ extensionName, dryRun }));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_mashup_smoke',
    {
      title: 'Smoke E2E da extensão mashup',
      description:
        'Valida .qext com type mashup, HTML/JS (e CSS se listado) via GET /extensions, e opcionalmente GET /qps/user. Use após publish.',
      inputSchema: {
        extensionName: z.string().optional(),
        files: z
          .array(z.string())
          .optional()
          .describe('Lista opcional de fileNames a probe'),
        checkSession: z
          .boolean()
          .optional()
          .describe('Checar /qps/user (padrão true)'),
      },
    },
    async ({ extensionName, files, checkSession }) => {
      try {
        return ok(
          await smokeMashupExtension({ extensionName, files, checkSession }),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_login_capture',
    {
      title: 'Login assistido (captura cookie/CSRF)',
      description:
        'Abre Chrome headed (PW_CHANNEL=chrome), aguarda login humano, grava QLIK_SESSION_COOKIE + QLIK_CSRF_TOKEN no .env e confirma /qps/user. Bloqueante até login ou timeout. No Docker, o navegador abre via noVNC. Não devolve cookie em claro. Este processo passa a usar a nova sessão.',
      inputSchema: {
        timeoutMs: z
          .number()
          .int()
          .min(30_000)
          .max(1_800_000)
          .optional()
          .describe('Timeout aguardando login (padrão 10 min)'),
      },
    },
    async ({ timeoutMs }) => {
      try {
        const result = await runLoginCapture({ timeoutMs });
        if (result.ok) await qix.reloadConfig();
        return ok(result);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_list_fields',
    {
      title: 'Listar campos do modelo',
      description:
        'FieldList compacto (nome, cardinalidade, tags). Evita inventar nome de campo.',
      inputSchema: {
        appId: z.string(),
      },
    },
    async ({ appId }) => {
      try {
        const fields = await qix.listFields(appId);
        return ok({ appId, count: fields.length, fields });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_field_values',
    {
      title: 'Valores de um campo',
      description:
        'Domínio do campo via listbox de sessão (value + qState). top máx. 100.',
      inputSchema: {
        appId: z.string(),
        field: z.string().describe('Nome do campo no modelo'),
        top: z.number().int().min(1).max(100).optional(),
      },
    },
    async ({ appId, field, top }) => {
      try {
        const values = await qix.fieldValues(appId, field, top ?? 50);
        return ok({ appId, field, count: values.length, values });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_list_measures',
    {
      title: 'Listar medidas mestras',
      description: 'MeasureList (qId, título, descrição, tags).',
      inputSchema: {
        appId: z.string(),
        titleContains: z
          .string()
          .optional()
          .describe('Filtro opcional por título/id/descrição'),
      },
    },
    async ({ appId, titleContains }) => {
      try {
        const measures = await qix.listMeasures(appId, titleContains);
        return ok({ appId, count: measures.length, measures });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_get_measure',
    {
      title: 'Definição da medida mestra',
      description:
        'getMeasure: qDef, label, formato numérico (não calcula o valor — use qlik_read_measure).',
      inputSchema: {
        appId: z.string(),
        measureId: z
          .string()
          .describe('Id da medida mestra, com ou sem prefixo lib:'),
      },
    },
    async ({ appId, measureId }) => {
      try {
        const result = await qix.getMeasureDef(appId, measureId);
        return ok(result);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_list_dimensions',
    {
      title: 'Listar dimensões mestras',
      description: 'DimensionList compacta.',
      inputSchema: {
        appId: z.string(),
        titleContains: z.string().optional(),
      },
    },
    async ({ appId, titleContains }) => {
      try {
        const dimensions = await qix.listDimensions(appId, titleContains);
        return ok({ appId, count: dimensions.length, dimensions });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_select',
    {
      title: 'Selecionar valores em campo',
      description:
        'selectValues no engine. Altera o estado da sessão do app em cache; use qlik_clear_field / qlik_clear_all para reverter.',
      inputSchema: {
        appId: z.string(),
        field: z.string(),
        values: z.array(z.string()).min(1),
        toggle: z.boolean().optional().describe('Modo toggle (padrão false)'),
      },
    },
    async ({ appId, field, values, toggle }) => {
      try {
        const result = await qix.selectFieldValues(
          appId,
          field,
          values,
          toggle ?? false,
        );
        return ok(result);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_clear_field',
    {
      title: 'Limpar seleção de um campo',
      description:
        'Limpa um campo (útil para limparCampos do mashup). Altera estado da sessão.',
      inputSchema: {
        appId: z.string(),
        field: z.string(),
      },
    },
    async ({ appId, field }) => {
      try {
        const result = await qix.clearField(appId, field);
        return ok(result);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_clear_all',
    {
      title: 'Limpar todas as seleções',
      description: 'doc.clearAll(). Altera estado da sessão do app em cache.',
      inputSchema: {
        appId: z.string(),
      },
    },
    async ({ appId }) => {
      try {
        const result = await qix.clearAll(appId);
        return ok(result);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_get_variable',
    {
      title: 'Ler variável do app',
      description: 'getVariableByName → qText/qNum (ex.: vAnoBase).',
      inputSchema: {
        appId: z.string(),
        name: z.string().describe('Nome da variável'),
      },
    },
    async ({ appId, name }) => {
      try {
        const result = await qix.getVariable(appId, name);
        return ok(result);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_set_variable',
    {
      title: 'Gravar variável do app',
      description:
        'setStringValue na variável. Altera estado da sessão (não chama doSave).',
      inputSchema: {
        appId: z.string(),
        name: z.string(),
        value: z.string(),
      },
    },
    async ({ appId, name, value }) => {
      try {
        const result = await qix.setVariable(appId, name, value);
        return ok(result);
      } catch (err) {
        return fail(err);
      }
    },
  );

  const measureInput = z.union([
    z.object({
      libraryId: z.string().describe('Id da medida mestra (com ou sem lib:)'),
    }),
    z.object({
      expr: z.string().describe('Expressão Qlik'),
      label: z.string().optional(),
    }),
  ]);

  server.registerTool(
    'qlik_hypercube',
    {
      title: 'Hipercubo ad-hoc',
      description:
        'Session hypercube com dimensões (campos) e medidas (libraryId ou expr). Resposta compacta; não inventa número.',
      inputSchema: {
        appId: z.string(),
        dimensions: z
          .array(z.string())
          .optional()
          .describe('Nomes de campo'),
        measures: z.array(measureInput).min(1),
        topRows: z.number().int().min(1).max(50).optional(),
      },
    },
    async ({ appId, dimensions, measures, topRows }) => {
      try {
        const result = await qix.hypercube(appId, {
          dimensions,
          measures,
          topRows,
        });
        return ok(result);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_evaluate',
    {
      title: 'Avaliar expressão no app',
      description:
        'Doc.EvaluateEx (ex.: OSUser(), Count(1)). Máx. 4000 chars. Para identidade use qlik_session_user. Não inventa número.',
      inputSchema: {
        appId: z.string(),
        expression: z.string().describe('Expressão Qlik, ex.: OSUser()'),
      },
    },
    async ({ appId, expression }) => {
      try {
        return ok(await qix.evaluate(appId, expression));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_session_user',
    {
      title: 'Identidade OSUser da sessão',
      description:
        'Evaluate OSUser() no app (closed-loop: quem está autenticado no engine).',
      inputSchema: {
        appId: z
          .string()
          .optional()
          .describe('GUID do app; padrão = testAppId do status'),
      },
    },
    async ({ appId }) => {
      try {
        const id = (appId || qix.status().testAppId || '').trim();
        if (!id) throw new Error('appId ausente e testAppId não configurado');
        return ok(await qix.sessionUser(id));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_get_script',
    {
      title: 'Ler script de carga',
      description:
        'getScript com truncagem (maxChars padrão 8000). Não imprime cookie.',
      inputSchema: {
        appId: z.string(),
        maxChars: z.number().int().min(100).max(200000).optional(),
      },
    },
    async ({ appId, maxChars }) => {
      try {
        const result = await qix.getScript(appId, maxChars ?? 8000);
        return ok(result);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_app_info',
    {
      title: 'Metadados do app',
      description: 'Título, qLastReloadTime e flags mínimas via getAppLayout.',
      inputSchema: {
        appId: z.string(),
      },
    },
    async ({ appId }) => {
      try {
        const result = await qix.appInfo(appId);
        return ok(result);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_close_app',
    {
      title: 'Fechar app em cache',
      description:
        'Fecha a sessão de um appId ou todos se omitido. Libera cachedApps.',
      inputSchema: {
        appId: z
          .string()
          .optional()
          .describe('GUID do app; omitir fecha todos'),
      },
    },
    async ({ appId }) => {
      try {
        const result = await qix.closeApp(appId);
        return ok(result);
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_do_save',
    {
      title: 'Salvar app',
      description:
        'Persiste o app no servidor (doc.doSave). Use após create/update de medidas, objetos ou folhas.',
      inputSchema: {
        appId: z.string(),
      },
    },
    async ({ appId }) => {
      try {
        return ok(await qix.doSave(appId));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_create_measure',
    {
      title: 'Criar medida mestra',
      description:
        'Cria medida mestra. Formato padrão Número F, 2 decimais, milhar ., decimal ,. Não chama doSave.',
      inputSchema: {
        appId: z.string(),
        title: z.string(),
        expression: z.string(),
        label: z.string().optional(),
      },
    },
    async ({ appId, title, expression, label }) => {
      try {
        return ok(
          await qix.createMeasure(appId, { title, expression, label }),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_update_measure',
    {
      title: 'Atualizar medida mestra',
      description:
        'Altera título/expressão/label/formato via setProperties. Não chama doSave.',
      inputSchema: {
        appId: z.string(),
        measureId: z.string(),
        title: z.string().optional(),
        expression: z.string().optional(),
        label: z.string().optional(),
      },
    },
    async ({ appId, measureId, title, expression, label }) => {
      try {
        return ok(
          await qix.updateMeasure(appId, measureId, {
            title,
            expression,
            label,
          }),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  const objectKind = z.enum([
    'kpi',
    'linechart',
    'sn-table',
    'filterpane',
    'sn-text-note',
  ]);

  server.registerTool(
    'qlik_create_object',
    {
      title: 'Criar objeto tipado',
      description:
        'Templates Nebula: kpi, linechart@2.2.0, sn-table, filterpane(+listbox), sn-text-note. Medida só via measureLibraryId. Não chama doSave.',
      inputSchema: {
        appId: z.string(),
        kind: objectKind,
        title: z.string().optional(),
        subtitle: z.string().optional(),
        measureLibraryId: z
          .string()
          .optional()
          .describe('Id da medida mestra (kpi/linha/tabela)'),
        dimensionField: z
          .string()
          .optional()
          .describe('Campo de dimensão (linha/tabela/filtro)'),
        noteText: z
          .string()
          .optional()
          .describe('Texto da nota (sn-text-note)'),
      },
    },
    async ({
      appId,
      kind,
      title,
      subtitle,
      measureLibraryId,
      dimensionField,
      noteText,
    }) => {
      try {
        return ok(
          await qix.createTypedObject(appId, {
            kind,
            title,
            subtitle,
            measureLibraryId,
            dimensionField,
            noteText,
          }),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_create_sheet',
    {
      title: 'Criar folha',
      description:
        'Cria folha (grade 24 colunas). rank padrão 0; rows padrão 16. Não chama doSave.',
      inputSchema: {
        appId: z.string(),
        title: z.string(),
        rank: z.number().int().optional(),
        rows: z.number().int().min(8).max(48).optional(),
        description: z.string().optional(),
      },
    },
    async ({ appId, title, rank, rows, description }) => {
      try {
        return ok(
          await qix.createSheet(appId, { title, rank, rows, description }),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_update_sheet_cells',
    {
      title: 'Atualizar células da folha',
      description:
        'Define cells[] da folha. Grade 24: col+colspan ≤ 24. Filtro: preferir colspan≥6 e rowspan≥5.',
      inputSchema: {
        appId: z.string(),
        sheetId: z.string(),
        cells: z
          .array(
            z.object({
              name: z.string(),
              type: z.string(),
              col: z.number().int().min(0).max(23),
              row: z.number().int().min(0),
              colspan: z.number().int().min(1).max(24),
              rowspan: z.number().int().min(1),
            }),
          )
          .min(0),
      },
    },
    async ({ appId, sheetId, cells }) => {
      try {
        return ok(await qix.updateSheetCells(appId, sheetId, cells));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_set_properties',
    {
      title: 'Patch restrito de objeto',
      description:
        'Altera só title/subtitle/showTitles e opcionalmente measureLibraryId/dimensionField. Sem JSON livre. Não chama doSave.',
      inputSchema: {
        appId: z.string(),
        objectId: z.string(),
        title: z.string().optional(),
        subtitle: z.string().optional(),
        showTitles: z.boolean().optional(),
        measureLibraryId: z.string().optional(),
        dimensionField: z.string().optional(),
      },
    },
    async ({
      appId,
      objectId,
      title,
      subtitle,
      showTitles,
      measureLibraryId,
      dimensionField,
    }) => {
      try {
        return ok(
          await qix.setObjectPropertiesRestricted(appId, objectId, {
            title,
            subtitle,
            showTitles,
            measureLibraryId,
            dimensionField,
          }),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_destroy_object',
    {
      title: 'Destruir objeto',
      description:
        'doc.destroyObject. Exige confirm:true. Use só para órfãos/teste que você criou. Não chama doSave.',
      inputSchema: {
        appId: z.string(),
        objectId: z.string(),
        confirm: z
          .literal(true)
          .describe('Deve ser true para confirmar destruição'),
      },
    },
    async ({ appId, objectId, confirm }) => {
      try {
        return ok(await qix.destroyObject(appId, objectId, confirm));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_mashup_fetch',
    {
      title: 'Baixar arquivo do mashup publicado',
      description:
        'GET /extensions/{extension}/{file}. Por padrão devolve metadados (bytes, sha256). Grave com localPath; corpo no JSON só com includeContent:true (máx. 100KB).',
      inputSchema: {
        extensionName: z
          .string()
          .optional()
          .describe('Padrão Painel_Geral_do_Secretario'),
        fileName: z
          .string()
          .describe('Ex.: Painel_Geral_do_Secretario.js'),
        localPath: z
          .string()
          .optional()
          .describe('Caminho local para gravar (ex. docs/_live/…)'),
        includeContent: z
          .boolean()
          .optional()
          .describe('Incluir content truncado no JSON'),
      },
    },
    async ({ extensionName, fileName, localPath, includeContent }) => {
      try {
        return ok(
          await fetchExtensionFile({
            extensionName,
            fileName,
            localPath,
            includeContent,
          }),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_mashup_list_files',
    {
      title: 'Listar arquivos da extensão mashup',
      description:
        'Probe HTTP dos arquivos canônicos (.qext/.html/.js/.css) ou lista custom. O .qext exige JSON com type=mashup (rejeita HTML de login). Devolve mashupOk. Sem inventário QRS genérico.',
      inputSchema: {
        extensionName: z.string().optional(),
        files: z
          .array(z.string())
          .optional()
          .describe('Lista opcional de fileNames (aceita paths aninhados)'),
      },
    },
    async ({ extensionName, files }) => {
      try {
        return ok(await listExtensionFiles({ extensionName, files }));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_set_script',
    {
      title: 'Gravar script de carga',
      description:
        'doc.setScript. Exige confirm:true. NÃO chama doReload/doSave. Risco alto — use só em app de teste/homologa.',
      inputSchema: {
        appId: z.string(),
        script: z.string(),
        confirm: z.literal(true),
      },
    },
    async ({ appId, script, confirm }) => {
      try {
        return ok(await qix.setScript(appId, script, confirm));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'qlik_do_reload',
    {
      title: 'Recarregar app',
      description:
        'doc.doReload. Exige confirm:true. Devolve ok, lastReloadTime e progresso/erro se houver. Risco alto — muta o modelo de dados.',
      inputSchema: {
        appId: z.string(),
        confirm: z.literal(true),
        partial: z.boolean().optional(),
      },
    },
    async ({ appId, confirm, partial }) => {
      try {
        return ok(await qix.doReload(appId, { confirm, partial }));
      } catch (err) {
        return fail(err);
      }
    },
  );
}
