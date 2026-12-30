# mcp-qlik no Docker

O `mcp-qlik` pode rodar em um contêiner Docker com os perfis `read`, `write` e `all`, mantendo o transporte stdio. A execução nativa no Windows continua disponível, como descrito no [`README.md`](../README.md).

```mermaid
flowchart LR
  Client[Cliente MCP] -->|stdio| Launcher[Launcher no Windows]
  Launcher -->|stdio| Container[Contêiner mcp-qlik]
  Container --> Qlik[Qlik Sense]
  Container --> Projetos["/workspace = .env e pastas liberadas"]
  Container -->|login| NoVNC[noVNC em 127.0.0.1]
  Launcher -->|abre a página de login| NoVNC
```

## Uso

Requisitos: Docker Desktop em execução e Node ≥ 20 para o launcher.

```bash
npm run docker:build
npm run docker:smoke
```

Depois, aponte o cliente MCP para o launcher:

```json
{
  "mcpServers": {
    "mcp-qlik": {
      "command": "node",
      "args": ["C:\\Users\\nicol\\Projetos\\mcp-qlik\\bin\\run-mcp-docker.mjs"],
      "env": { "QLIK_MCP_PROFILE": "read" }
    }
  }
}
```

Também é possível chamar `bin/run-mcp-docker.cmd`. Cada entrada do cliente sobe o próprio contêiner. Rode `npm run docker:build` de novo sempre que o código ou o catálogo mudar.

## Perfis

| `QLIK_MCP_PROFILE` | Ferramentas | noVNC |
|---|---|---|
| `all` (padrão) | 41 | Sim |
| `read` | 23 | Não |
| `write` | 22 | Sim |

As listas de cada perfil ficam em [`src/tools/register.ts`](../src/tools/register.ts).

## Imagem

- O [`Dockerfile`](../Dockerfile) tem duas etapas. A primeira compila o TypeScript. A final parte de `mcr.microsoft.com/playwright:v1.64.1-noble` e acrescenta `xvfb`, `x11vnc`, `novnc`, `websockify` e `fluxbox`.
- Ao atualizar o `playwright`, ajuste `PLAYWRIGHT_VERSION` no `Dockerfile` para a mesma versão do `package-lock.json`.
- A imagem final contém `dist/`, `data/`, `.env.example`, `package.json` e as dependências de produção, e roda como o usuário `pwuser`.
- O [`.dockerignore`](../.dockerignore) só libera os arquivos usados no build. `.env`, `.git`, `node_modules`, `dist`, `scripts` e arquivos temporários ficam de fora.
- O contêiner usa `PW_CHANNEL=chromium`, para que as automações de mashup abram o Chromium da imagem.

## Launcher e encerramento

- [`bin/run-mcp-docker.mjs`](../bin/run-mcp-docker.mjs) inicia `docker run -i --rm --init --ipc=host` com a imagem `mcp-qlik:local`.
- `QLIK_HOST`, `QLIK_MCP_PROFILE` e `QLIK_MCP_BUILD` são repassados quando definidos. As demais variáveis vêm do `.env`.
- `QLIK_DOCKER_IMAGE` permite usar outra tag de imagem.
- Quando o cliente fecha o stdin, [`src/index.ts`](../src/index.ts) fecha as sessões QIX e encerra, e o contêiner é removido.

## Arquivos e credenciais

- O contêiner recebe apenas o `.env` deste repositório, somente leitura no perfil `read`.
- Nos perfis `write` e `all`, `QLIK_DOCKER_MOUNTS` lista as pastas vizinhas montadas em `/workspace` com leitura e escrita, separadas por vírgula. Exemplo: `"QLIK_DOCKER_MOUNTS": "app-cisd-mashup,vigilaaps"`. Sem essa variável, nenhum projeto é montado.
- As credenciais são lidas e gravadas em `/workspace/mcp-qlik/.env` por meio de `QLIK_ENV_PATH`, definido em [`src/config.ts`](../src/config.ts) e usado também por [`src/auth/loginCapture.ts`](../src/auth/loginCapture.ts).
- [`src/mashup/localPaths.ts`](../src/mashup/localPaths.ts) resolve os caminhos de `qlik_mashup_save` e `qlik_mashup_fetch`.

No contêiner, os caminhos de mashup seguem estas regras:

- Caminhos do Windows dentro de `Projetos` são convertidos para `/workspace`.
- Caminhos relativos partem de `Projetos`, por exemplo `app-cisd-mashup/dist`.
- Caminhos fora das pastas montadas, arquivos `.env*` e pastas `.git` são recusados.
- As respostas mostram o caminho no formato do Windows.

**Limite de segurança:** dentro de cada pasta montada, o bloqueio de `.env*` e `.git` vale só para as ferramentas de mashup. Liste em `QLIK_DOCKER_MOUNTS` apenas os projetos necessários.

## Login via noVNC

1. Nos perfis `write` e `all`, o launcher publica a porta do noVNC somente em `127.0.0.1`, em uma porta livre.
2. Ao chamar `qlik_login_capture`, [`src/auth/virtualDisplay.ts`](../src/auth/virtualDisplay.ts) sobe a tela virtual e o noVNC com uma senha aleatória gerada para aquele login e abre o Chromium nela.
3. Um arquivo de sinalização em uma pasta temporária avisa o launcher, que abre a página no navegador padrão. A URL também é escrita no stderr.
4. Ao terminar ou expirar, a tela virtual e o noVNC são desligados.
5. Depois de um login bem-sucedido, o `QixClient` em [`src/qix/session.ts`](../src/qix/session.ts) passa a usar a nova sessão no mesmo processo.

Se houver outro servidor `mcp-qlik` ativo, como uma entrada `read` separada, reinicie-o para que ele leia as novas credenciais.

O login espera 10 minutos por padrão (`QLIK_LOGIN_TIMEOUT_MS`, no `.env`). O timeout do cliente MCP que usa `write` ou `all` precisa ser maior que esse intervalo. Se `timeoutMs` for aumentado na chamada, aumente também o timeout do cliente.

## Verificação

[`scripts/mcp-docker-smoke.mjs`](../scripts/mcp-docker-smoke.mjs) valida a imagem, o mapeamento de caminhos, o Chromium headless, a contagem de ferramentas, o catálogo, o noVNC e o encerramento, sem imprimir credenciais.

Com uma sessão válida, `npm run docker:smoke -- --live` também faz uma leitura no app de teste, chama `qlik_mashup_smoke` e executa `qlik_mashup_create` com `dryRun`. Nenhuma escrita é feita no Qlik.

## Fora do escopo

Os scripts avulsos de `scripts/` continuam rodando no Windows.
