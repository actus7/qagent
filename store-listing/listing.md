# QAgent: ficha da Chrome Web Store

Textos prontos para colar no Developer Dashboard (Item > Store listing).
A loja aceita só texto simples: os marcadores "•" e as quebras de linha são preservados, Markdown não.

Limites: nome até 75 caracteres e resumo até 132. O nome e o resumo vêm do manifest
(`app_metadata_name` / `app_metadata_description` em `packages/i18n/locales/*/messages.json`) e só
mudam na loja quando uma nova versão é enviada.

---

## Português (Brasil): idioma principal

### Nome (40)
QAgent: Agente de QA com IA no Navegador

### Resumo (129)
Descreva o teste em português e a IA executa no seu Chrome: navega, preenche, acha erros de console e rede e entrega o relatório.

### Categoria
Ferramentas para desenvolvedores

### Descrição

Teste seu site como um analista de QA, mas descrevendo o que quer em uma frase.

O QAgent é um agente de IA que trabalha dentro do seu próprio Chrome. Você escreve "teste o checkout com um CEP inválido" e ele abre as páginas, clica, preenche formulários, lê o console e as requisições de rede e, no fim, entrega um relatório com o que passou, o que falhou e como reproduzir.

Sem gravar scripts, sem configurar framework, sem sair do navegador em que você já está logado.

━━━━━━━━━━━━━━━━━━━━
O QUE ELE FAZ POR VOCÊ
━━━━━━━━━━━━━━━━━━━━

• Executa testes a partir de linguagem natural
Um planejador divide o pedido em etapas e um navegador executa cada uma: cliques, digitação, uploads, arrastar e soltar, menus, iframes, diálogos e várias abas.

• Encontra bugs que o usuário não vê
Lê erros do console com a pilha de chamadas, lista requisições que falharam e abre cabeçalhos e corpo da resposta de cada uma (credenciais sempre mascaradas).

• Simula o pior cenário
Rede 3G ou offline, CPU lenta, modo escuro e movimento reduzido. Também responde chamadas de API com erros simulados, para testar telas de erro e estados vazios sem mexer no backend.

• Mede desempenho
Web Vitals (LCP, CLS, INP, FCP, TTFB) com classificação bom / precisa melhorar / ruim, tempos de carga e os recursos mais lentos.

• Faz QA visual e de acessibilidade
Contraste de texto pelo padrão WCAG AA, tema e cores da página, testes responsivos em vários tamanhos de tela e captura da página inteira.

• Entrega relatório de verdade
Ao final de cada teste: resultado, passos executados, evidências e passos para reproduzir. Exporte em HTML com as capturas de tela.

━━━━━━━━━━━━━━━━━━━━
TRÊS MODOS NO PAINEL LATERAL
━━━━━━━━━━━━━━━━━━━━

• Conversar: pergunte sobre a página aberta (resumos, comparações, extração de dados).
• Planejar: receba um plano de teste antes de executar.
• Executar: o agente faz o trabalho nas abas que você escolher.

O modo é detectado sozinho a partir do que você escreve.

━━━━━━━━━━━━━━━━━━━━
FEITO PARA O DIA A DIA DE QA
━━━━━━━━━━━━━━━━━━━━

• Grave um fluxo uma vez e repita quando quiser, com variáveis.
• Agende testes para rodar sozinhos e receba notificação quando terminarem.
• Monitore mudanças em uma página.
• Mapeie o site para o agente conhecer a navegação antes de testar.
• Histórico local das conversas, prompts salvos, anexos e entrada por voz.

━━━━━━━━━━━━━━━━━━━━
FUNCIONA COM SEUS AGENTES DE CÓDIGO
━━━━━━━━━━━━━━━━━━━━

Conecte o Claude Code, o Codex ou qualquer cliente MCP ao QAgent pela ponte local "qagent". O seu agente de código passa a usar o seu Chrome de verdade: abre páginas, clica, lê o console e a rede, emula condições e mede desempenho, cada ação como uma ferramenta MCP. Uma etiqueta na página mostra quem está pilotando, com um botão para parar.

━━━━━━━━━━━━━━━━━━━━
SEUS MODELOS, SUAS CHAVES
━━━━━━━━━━━━━━━━━━━━

Use o provedor que preferir: OpenAI, Anthropic (Claude), Google Gemini, DeepSeek, Grok, Groq, Cerebras, OpenRouter, Azure OpenAI, Llama, qualquer API compatível com OpenAI, ou modelos locais com Ollama.
Se um modelo falhar, o QAgent passa para outro configurado e avisa no chat.

━━━━━━━━━━━━━━━━━━━━
PRIVACIDADE
━━━━━━━━━━━━━━━━━━━━

• Sem servidor do QAgent no meio: as chamadas vão direto do seu navegador para o provedor que você configurou.
• Chaves de API e histórico ficam guardados localmente no seu Chrome.
• Estatísticas de uso anônimas vêm desligadas e só são enviadas se você ativar.
• Com Ollama, tudo pode rodar na sua máquina.

━━━━━━━━━━━━━━━━━━━━
COMO COMEÇAR
━━━━━━━━━━━━━━━━━━━━

1. Instale e abra o painel lateral (ícone do QAgent ou Ctrl+Shift+.).
2. Em Configurações, adicione a chave de um provedor ou aponte para o seu Ollama.
3. Abra o site que quer testar e descreva o teste.

Importante: no modo Executar o agente age de verdade nas páginas, inclusive em ações sensíveis. Use contas de teste e acompanhe pelo painel; você pode pausar ou parar a qualquer momento.

Ideal para smoke tests, regressão rápida, reprodução de bugs, testes exploratórios, QA de acessibilidade e automação de tarefas repetitivas no navegador.

Interface em português, inglês e chinês tradicional.

---

## English

### Name (36)
QAgent: AI QA Agent for Your Browser

### Summary (132)
Describe a test in plain words and AI runs it in your Chrome: clicks, fills forms, catches console and network errors, reports back.

### Description

Test your site like a QA analyst, by describing what you want in one sentence.

QAgent is an AI agent that works inside your own Chrome. Write "test the checkout with an invalid zip code" and it opens the pages, clicks, fills forms, reads the console and network requests, and hands you a report of what passed, what failed and how to reproduce it.

No scripts to record, no framework to set up, no leaving the browser you are already signed in to.

━━━━━━━━━━━━━━━━━━━━
WHAT IT DOES FOR YOU
━━━━━━━━━━━━━━━━━━━━

• Runs tests from plain language
A planner breaks the request into steps and a navigator carries them out: clicks, typing, uploads, drag and drop, menus, iframes, dialogs and multiple tabs.

• Finds the bugs users never see
Reads console errors with stack traces, lists failed requests and opens the headers and response body of each one (credentials always masked).

• Simulates the worst case
3G or offline network, slow CPU, dark mode and reduced motion. It can also answer API calls with simulated errors, so you can test error and empty states without touching the backend.

• Measures performance
Web Vitals (LCP, CLS, INP, FCP, TTFB) rated good / needs improvement / poor, load timings and the slowest resources.

• Visual and accessibility QA
Text contrast against WCAG AA, page theme and colors, responsive checks at several screen sizes and full-page captures.

• Real reports
At the end of every test: outcome, steps taken, evidence and steps to reproduce. Export to HTML with screenshots.

━━━━━━━━━━━━━━━━━━━━
THREE MODES IN THE SIDE PANEL
━━━━━━━━━━━━━━━━━━━━

• Chat: ask about the open page (summaries, comparisons, data extraction).
• Plan: get a test plan before anything runs.
• Act: the agent does the work in the tabs you choose.

The mode is picked automatically from what you write.

━━━━━━━━━━━━━━━━━━━━
BUILT FOR EVERYDAY QA
━━━━━━━━━━━━━━━━━━━━

• Record a flow once and replay it any time, with variables.
• Schedule tests to run on their own and get notified when they finish.
• Watch a page for changes.
• Map a site so the agent knows its navigation before testing.
• Local chat history, saved prompts, attachments and voice input.

━━━━━━━━━━━━━━━━━━━━
WORKS WITH YOUR CODING AGENTS
━━━━━━━━━━━━━━━━━━━━

Connect Claude Code, Codex or any MCP client to QAgent through the local "qagent" bridge. Your coding agent then drives your real Chrome: it opens pages, clicks, reads the console and network, emulates conditions and measures performance, each action exposed as an MCP tool. A tag on the page shows who is in control, with a stop button.

━━━━━━━━━━━━━━━━━━━━
YOUR MODELS, YOUR KEYS
━━━━━━━━━━━━━━━━━━━━

Use the provider you prefer: OpenAI, Anthropic (Claude), Google Gemini, DeepSeek, Grok, Groq, Cerebras, OpenRouter, Azure OpenAI, Llama, any OpenAI-compatible API, or local models with Ollama.
If a model fails, QAgent switches to another one you configured and says so in the chat.

━━━━━━━━━━━━━━━━━━━━
PRIVACY
━━━━━━━━━━━━━━━━━━━━

• No QAgent server in between: calls go straight from your browser to the provider you configured.
• API keys and history are stored locally in your Chrome.
• Anonymous usage statistics are off by default and only sent if you turn them on.
• With Ollama, everything can run on your machine.

━━━━━━━━━━━━━━━━━━━━
GETTING STARTED
━━━━━━━━━━━━━━━━━━━━

1. Install it and open the side panel (QAgent icon or Ctrl+Shift+.).
2. In Settings, add a provider key or point it at your Ollama.
3. Open the site you want to test and describe the test.

Important: in Act mode the agent really acts on pages, including sensitive actions. Use test accounts and watch it from the panel; you can pause or stop at any time.

Great for smoke tests, quick regression, bug reproduction, exploratory testing, accessibility QA and automating repetitive browser work.

Interface in English, Portuguese and Traditional Chinese.

---

## 繁體中文

### 名稱
QAgent：瀏覽器中的 AI QA 測試代理

### 摘要
用自然語言描述測試，AI 直接在 Chrome 中執行：點擊、填寫表單、找出主控台與網路錯誤，並產生報告。

### 說明

只要用一句話描述，就能像 QA 分析師一樣測試你的網站。

QAgent 是在你自己的 Chrome 中運作的 AI 代理。輸入「用無效的郵遞區號測試結帳」，它會開啟頁面、點擊、填寫表單、讀取主控台與網路請求，最後交給你一份報告：哪些通過、哪些失敗，以及如何重現。

不需錄製腳本、不需設定框架，也不必離開你已登入的瀏覽器。

• 以自然語言執行測試：規劃器拆解步驟，導覽器負責點擊、輸入、上傳、拖放、選單、iframe、對話框與多分頁操作。
• 找出使用者看不到的錯誤：讀取含呼叫堆疊的主控台錯誤，列出失敗的請求並檢視標頭與回應內容（憑證一律遮蔽）。
• 模擬最差情境：3G 或離線網路、低速 CPU、深色模式與減少動態效果；也能以模擬錯誤回應 API，測試錯誤與空白狀態。
• 效能量測：Web Vitals（LCP、CLS、INP、FCP、TTFB）評級、載入時間與最慢的資源。
• 視覺與無障礙 QA：WCAG AA 對比檢查、頁面主題、響應式檢查與整頁擷取。
• 完整報告：結果、執行步驟、證據與重現步驟，可匯出含截圖的 HTML。

側邊面板三種模式：對話、規劃、執行，系統會依你的輸入自動判斷。

可錄製流程並重播、排程自動執行並在完成時通知、監看頁面變化、繪製網站地圖。

透過本機「qagent」橋接，Claude Code、Codex 或任何 MCP 用戶端都能操控你真正的 Chrome。

支援 OpenAI、Anthropic (Claude)、Google Gemini、DeepSeek、Grok、Groq、Cerebras、OpenRouter、Azure OpenAI、Llama、任何相容 OpenAI 的 API，以及透過 Ollama 使用本機模型。模型失敗時會自動切換到其他已設定的模型。

隱私：沒有 QAgent 伺服器居中，請求直接從你的瀏覽器送到你設定的供應商；API 金鑰與記錄都儲存在本機；匿名使用統計預設關閉。

注意：執行模式下代理會實際操作頁面，包含敏感操作。請使用測試帳號，並可隨時暫停或停止。

---

## Campos do painel (Privacy practices)

- **Finalidade única:** agente de IA que testa e automatiza tarefas em páginas web a pedido do usuário, no próprio navegador.
- **Política de privacidade:** a ficha atual não tem. Recomendo publicar uma página simples, por exemplo
  `docs/privacy.md` no GitHub ou GitHub Pages, com o que está na seção PRIVACIDADE acima, e colar o link.
- **Dados:** declare honestamente. As estatísticas de uso são opt-in e vêm desligadas. O conteúdo das páginas é enviado
  ao provedor de LLM escolhido pelo usuário, como parte da função principal.
