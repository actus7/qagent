# AQgent

Assistente de navegador com conversa, planejamento e execução de tarefas, com suporte a múltiplos provedores de LLM.

## Visão geral

O AQgent executa tarefas de automação e validação diretamente no navegador, combinando navegação, planejamento e validação em um fluxo local.

## Assistente lateral

O painel oferece três modos:

- **Conversar**: responde sobre as páginas selecionadas, com streaming e Markdown, sem ferramentas de interação.
- **Planejar**: lê o contexto e propõe um plano. O botão de execução transfere esse plano para o compositor no modo Executar.
- **Executar**: interage com as abas do próprio navegador usando `chrome.debugger`. O acesso fica limitado às abas selecionadas e às abas criadas pela tarefa.

Escolha as páginas no seletor de abas, configure um provedor em Configurações e selecione um dos modelos configurados no compositor. O agente executa as ações sem pedir confirmação, inclusive compras e ações sensíveis. Interromper a tarefa cancela a execução.

O histórico permanece local e permite continuar conversas anteriores. Anexos de texto, ditado, prompts salvos, firewall e replay continuam disponíveis. O atalho `Ctrl+Shift+.` abre o painel, caso não esteja atribuído a outra extensão; ele pode ser alterado em `chrome://extensions/shortcuts`.

A implementação e as diferenças em relação às extensões usadas como referência estão documentadas em [docs/browser-assistant.md](docs/browser-assistant.md).

Principais áreas do projeto:

- `chrome-extension/` para o service worker e a lógica central da extensão
- `pages/side-panel/` para a interface principal
- `packages/` para utilitários compartilhados, storage, UI e i18n

## Requisitos

- [Node.js](https://nodejs.org/) v22.19.0+
- [pnpm](https://pnpm.io/installation) v9.15.1+

## Instalação

```bash
pnpm install
```

## Desenvolvimento

```bash
pnpm dev
```

Esse comando inicia o modo watch da extensão e sobe automaticamente o companion do `BrowserManager`.
Para manter o TUI limpo, os logs do companion ficam em `.logs/companion.log`.

## Companion local

O runtime usa as abas nativas por padrão e não precisa do companion. Para optar pelo navegador isolado `BrowserManager` (`agent-browser`), configure `VITE_BROWSER_ENGINE=agent-browser` e inicie o companion local:

```bash
pnpm companion:agent-browser
```

No ambiente local, mantenha algo como:

```bash
VITE_BROWSER_ENGINE=chrome-debugger
VITE_AGENT_BROWSER_WS_URL=ws://127.0.0.1:9223
```

Segurança do companion: ele só aceita conexões da extensão (`Origin: chrome-extension://…`) ou de clientes locais sem `Origin`; páginas web são recusadas. Variáveis opcionais do processo do companion:

- `AGENT_BROWSER_EXTENSION_ID` — aceita apenas o ID exato da sua extensão (recomendado).
- `AGENT_BROWSER_WS_TOKEN` — exige um token no handshake (configure o mesmo valor em `VITE_AGENT_BROWSER_WS_TOKEN`).
- `AGENT_BROWSER_ALLOW_FILE_ACCESS=true` — libera `upload` por caminho local e `screenshotPath` (desligado por padrão).

## Política gerenciada (organizações)

Administradores podem limitar quais provedores de LLM o AQgent usa pela política gerenciada do Chrome (`chrome.storage.managed`, esquema em `chrome-extension/public/managed-schema.json`). A política não restringe as ações do agente.

| Chave | Tipo | Efeito |
|---|---|---|
| `allowedProviders` | `string[]` | Provedores permitidos (id ou tipo, ex.: `openai`, `anthropic`, `ollama`). Outros são recusados. |

Quando alguma restrição está ativa, o painel lateral mostra "Gerenciado pela sua organização".

## Ponte local (`qagent`): clientes MCP, agentes CLI e ferramentas do host

A ponte é o pacote `@qagent/bridge` (`packages/bridge`), com o comando `qagent`. Ela roda como um daemon local que a extensão acessa por WebSocket e que os clientes acessam por um canal de controle. Tudo escuta só em `127.0.0.1`, e cada lado prova o token antes de trocar mensagens (HMAC-SHA256 mútuo; o token bruto não trafega).

**Instalação**

```bash
pnpm -F @qagent/bridge build                 # no repositório
npm install -g ./packages/bridge             # instala o comando `qagent` (ou: npx -p ./packages/bridge qagent)
```

**Pareamento e início**

O caminho mais curto: em **Configurações > Integrações > Controle por clientes MCP**, clique em **Copiar instruções** e cole o texto no chat do Claude Code ou do Codex. O botão ativa a ponte e cria um token se não houver; o agente instala o comando, salva o token e registra o servidor MCP.

À mão:

1. `qagent pair` cria (ou mostra) o token compartilhado e imprime os passos.
2. Na mesma tela da extensão, cole o token e ative a ponte.
3. Registre o servidor MCP (abaixo) e reinicie a sessão do cliente. O primeiro `qagent mcp` inicia o daemon em segundo plano, e todas as sessões passam a usar esse mesmo daemon. Ele continua no ar quando as sessões fecham e com o painel da extensão fechado; se cair, volta na próxima chamada. O log fica em `~/.qagent/daemon.log`.

Para trocar o token, rode `qagent stop` **antes** de `qagent pair --rotate`: um daemon em execução mantém o token antigo e recusa o novo. Depois cole o token novo na extensão e reinicie os clientes MCP abertos.

A tela mostra o status da ponte e o que fazer: desligada, nenhum daemon na porta, token diferente ou conectada. No terminal, `qagent status` mostra o estado do daemon e `qagent stop` o encerra. Quando não conseguem, os dois dizem o motivo:

| Mensagem | O que fazer |
|---|---|
| `not running` | Abra um cliente MCP com o `qagent` registrado, ou rode `qagent start` (primeiro plano, útil para depuração). |
| `running but did not answer in time` | O computador pode estar sobrecarregado. Tente de novo em um minuto; se continuar, encerre o processo que escuta na porta indicada. |
| `running with another token` | O token mudou depois que o daemon iniciou. Encerre o processo que escuta na porta indicada, rode `qagent start` e reinicie os clientes MCP. |

**Registro nos clientes MCP**

```bash
claude mcp add qagent -- qagent mcp
claude mcp add qagent -- cmd /c qagent mcp   # Claude Code no Windows, pelo PowerShell ou cmd
codex mcp add qagent -- qagent mcp
```

O daemon lê a porta da extensão só do ambiente de quem o inicia. Se ela não for a `9224`, inclua-a no registro: `claude mcp add qagent -e QAGENT_MCP_PORT=9333 -- qagent mcp` ou `codex mcp add qagent --env QAGENT_MCP_PORT=9333 -- qagent mcp`.

**Ferramentas para o cliente MCP**

- `page_*`: uma ação do navegador por ferramenta (`page_open`, `page_snapshot`, `page_click`, `page_fill` etc.). Sinônimos e ações sem uso fora do agente interno não entram na lista. A primeira linha da resposta diz `OK` ou `FAILED` e em qual aba a ação ocorreu. Sem `tabId`, a chamada vai para a aba da última chamada da sessão; na primeira, para a aba ativa. Uma ação que troca de página já devolve um resumo da página nova. Os índices `@e12` valem para o último `page_snapshot` da aba. Senhas digitadas e formatos conhecidos de tokens e chaves voltam mascarados; um valor solto, lido por script, pode não ser reconhecido.
- `qagent_run_task`: executa uma tarefa inteira com o agente da extensão. Se ela passar de cerca de 50 segundos, a resposta é `status: "running"` e a tarefa continua: não a inicie de novo.
- `qagent_get_status`: diz se a extensão está conectada e ocupada, a tarefa atual (`currentTask`) e a última com a resposta (`lastTask`). Com `wait: true`, espera até cerca de 50 segundos pelo fim da tarefa; repita enquanto ela estiver em andamento. Quando falta algo, `next` diz o que fazer.
- `qagent_list_tabs` e `qagent_cancel_task`: listam as abas e cancelam a tarefa em andamento.

Se a conexão cair no meio de uma ação, a ponte não a repete: a resposta avisa que ela pode ter sido executada, para o cliente conferir com `page_snapshot` antes de tentar de novo.

**Agente CLI como provedor**

Em **Configurações > Integrações > Agente CLI**, escolha Claude Code ou Codex. A partir daí as tarefas do modo *act* do painel são executadas pela CLI no daemon, e os passos aparecem no painel como passos normais do agente. A CLI dirige o navegador pelo servidor MCP `qagent`. Ela roda sem pedidos de aprovação, porque o produto não tem essas travas. O executável é encontrado no PATH; `QAGENT_CLAUDE_BIN` e `QAGENT_CODEX_BIN` apontam para outro caminho. Os modos *chat* e *plan* continuam com o agente interno.

**Ferramentas de host para o agente interno**

`shell_exec`, `fs_read`, `fs_write`, `fs_list` e `fs_search` rodam na máquina do daemon, pela ponte. Sem ponte conectada, a ação falha com uma mensagem clara e nada roda localmente. A saída é limitada em tamanho e entra no contexto do modelo como conteúdo não confiável.

**Variáveis de ambiente**

`QAGENT_HOME` (diretório de estado, padrão `~/.qagent`, onde fica `config.json` com o token), `QAGENT_MCP_TOKEN` (substitui o token salvo), `QAGENT_MCP_PORT` (padrão `9224`, para a extensão), `QAGENT_CONTROL_PORT` (padrão `9225`, para clientes locais), `QAGENT_CLAUDE_BIN`, `QAGENT_CODEX_BIN`.

**Segurança**

Os dois canais escutam só em loopback. O canal de controle exige o token em `Authorization: Bearer` e recusa requisições com `Origin`, então uma página web não o alcança. O socket da extensão exige o handshake mútuo e aceita só `chrome-extension://`. Sem token de 32 caracteres ou mais, nada inicia.

**Modo de desenvolvimento**

`pnpm mcp:qagent` roda o servidor MCP a partir do código do repositório (compila o pacote antes). Para o Codex, prefira `codex mcp add qagent -- qagent mcp` depois de instalar o comando.

## Build

```bash
pnpm build
```

A extensão é gerada em `dist/`. O build não apaga `dist/` antes de compilar: se ele falhar no meio, a versão anterior continua lá e o Chrome não remove a extensão (nem suas configurações). `pnpm zip` limpa antes, para gerar um pacote de publicação limpo.

## Lançar uma versão

```bash
pnpm update-version 0.3.7
git commit -am "chore: bump version to 0.3.7" && git tag v0.3.7
git push origin main v0.3.7
```

A tag dispara `.github/workflows/release-gate.yml`: roda todas as verificações, publica a versão no GitHub e envia o pacote para revisão na Chrome Web Store. Depois de aprovada, os navegadores atualizam sozinhos.

O envio à loja usa uma conta de serviço do Google Cloud, sem permissão nenhuma no projeto, cadastrada no painel da loja (seção **Account**). Os segredos do repositório são `CWS_PUBLISHER_ID`, `CWS_EXTENSION_ID` e `CWS_SERVICE_ACCOUNT` (a chave JSON). Sem eles, esse passo é pulado com um aviso. Para enviar um pacote à mão, com os mesmos dados em `~/.qagent/cws.json`: `node scripts/publish-cws.mjs pacote.zip`.

## Atualizar sem a loja

```bash
qagent update
```

O comando baixa a última versão do GitHub para `~/.qagent/extension` e mostra como carregá-la, uma única vez, em `chrome://extensions` (**Carregar sem compactação**). Daí em diante o daemon procura versões novas a cada 30 minutos, troca os arquivos e recarrega a extensão. Ele espera enquanto o painel ou as configurações estiverem abertos, houver tarefa, monitor ou gravação em andamento, ou um cliente MCP tiver agido nos últimos 5 minutos.

- O **Modo do desenvolvedor** precisa continuar ligado: sem ele o Chrome não relê a pasta.
- Deixe só uma cópia do QAgent ligada em cada navegador. A cópia da loja tem outro ID, e as configurações não passam de uma para a outra.
- Só entram pacotes assinados pela chave de lançamento (Ed25519). A chave privada fica no segredo `RELEASE_SIGNING_KEY` e em `~/.qagent/release-signing-key.pem`; a pública, em `packages/bridge/lib/update.ts`.
- O daemon não atualiza a si mesmo. Para desligar as atualizações, apague a pasta.

## Verificações

```bash
pnpm smoke
```

Esse comando executa:

- `pnpm type-check`
- `pnpm -r --if-present lint`
- `pnpm -r --if-present test`
- `pnpm build`

Variações úteis:

- `pnpm smoke:quick` para validar sem build final
- `pnpm smoke:zip` para incluir o pacote de distribuição

## Instalar no Chrome e no Edge (Windows)

Baixe e execute o [QAgent-Setup.exe](https://github.com/actus7/qagent/releases/download/edge-installer/QAgent-Setup.exe) e marque os navegadores que quiser. Não pede senha de administrador. Depois, em cada navegador escolhido:

1. Abra `chrome://extensions` (no Edge, `edge://extensions`)
2. Ligue a chave ao lado de "QAgent"
3. Confirme o aviso do navegador

O instalador não é assinado: se o Windows SmartScreen avisar, clique em "Mais informações" e "Executar assim mesmo". Ele só registra a extensão; o próprio navegador baixa da Chrome Web Store e mantém atualizada (precisa de internet). Para remover, use "Aplicativos instalados" do Windows.

Para gerar o instalador, compile `installer/qagent.iss` com o [Inno Setup](https://jrsoftware.org/isinfo.php) (`ISCC.exe installer\qagent.iss`); o resultado sai em `dist-installer/`. Só é preciso gerar de novo se o próprio instalador mudar, não a cada versão da extensão.

## Carregar no Chrome

1. Abra `chrome://extensions/`
2. Ative o modo do desenvolvedor
3. Clique em "Carregar sem compactação"
4. Selecione o diretório `dist/`

## Debug, logs e privacidade

O modo `chatDebugMode` é uma configuração explícita de diagnóstico. Quando ele está ativado, a interface passa a exibir eventos e payloads da execução para facilitar troubleshooting.

Esse modo também habilita logs verbosos no background, e o projeto pode registrar informações de execução da página ativa, incluindo console logs e network logs, quando isso for necessário para diagnóstico.

Esses dados ficam apenas no ambiente local do usuário, armazenados no storage local do Chrome e nos artefatos de log da extensão. Eles não devem ser tratados como telemetria remota.

## Publicação como código aberto

Antes de publicar este repositório, revise o histórico local para garantir que nenhum commit antigo contenha segredos, tokens ou chaves privadas.

Também verifique se os workflows e secrets do GitHub estão configurados corretamente no repositório antes de habilitar qualquer etapa de release automatizada.

## Licença

Este projeto está licenciado sob os termos da [Apache License 2.0](LICENSE).
