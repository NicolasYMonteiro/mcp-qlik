# mcp-qlik

MCP de leitura Qlik Sense (engine QIX) + publish/create mashup para o Painel Geral do Secretário.

Documentação: [docs/mcp-qlik.md](../docs/mcp-qlik.md) · Relatório Fase 1: [docs/mcp-qlik-fase1-publish.md](../docs/mcp-qlik-fase1-publish.md).

```bash
npm install
cp .env.example .env
npm run login:capture   # Chrome headed; grava cookie+CSRF
npm run smoke:stdio     # protocolo MCP
npm run smoke           # engine (precisa cookie)
npm run smoke:mashup    # probe type mashup + smoke E2E
npm run smoke:closed-loop  # Fase 2A: OSUser + do_save no app de teste
npm run mashup:upload -- --ext NOME --dir ./dist-mashup --transport auto
npm run dev             # sobe o servidor stdio
```

Requisitos: Node ≥ 20, Chrome (publish browser / login). Outros repos: bridge em `.cursor/mcp.json` apontando para este `src/index.ts` (ver docs).

## Docker

```bash
npm run docker:build
npm run docker:smoke
```

O cliente MCP chama `bin/run-mcp-docker.mjs` com Node. O login usa noVNC e as ferramentas de mashup acessam as pastas listadas em `QLIK_DOCKER_MOUNTS`. Detalhes em [docs/docker.md](docs/docker.md).
