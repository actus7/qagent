// Captures real screenshots of the QAgent extension UI for the Chrome Web Store listing.
// Run with `node store-listing/capture.mjs` against the built extension in dist/ (run `pnpm build` first if dist/ is missing).
// The LLM is a local fake (OpenAI-compatible), so no real API key or network model is used.
// Output: store-listing/raw/*.png (2x device scale).
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';

const extensionDir = path.resolve(import.meta.dirname, '..', 'dist');
const outDir = path.resolve(import.meta.dirname, 'raw');
const DEVICE_SCALE = 2;
const MODEL_DELAY_MS = 1500;
const TASK_PROMPT = 'Teste o checkout da Loja Aurora: adicione um produto ao carrinho, preencha o formulário e finalize a compra';
const CHAT_PROMPT = 'Resuma esta página e liste os produtos com preço';
const BUG_TITLE = 'Bug: checkout falha ao finalizar o pedido';

// ---------- Demo store "Loja Aurora" ----------
const STYLE = `
:root{--ink:#1d1b2e;--muted:#6b6880;--accent:#6d4aff;--bg:#f6f5fa;--line:#e7e5f0}
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--ink)}
header{display:flex;justify-content:space-between;align-items:center;padding:18px 48px;background:#fff;border-bottom:1px solid var(--line);position:sticky;top:0;z-index:2}
.brand{font-weight:800;font-size:22px;letter-spacing:-.3px;text-decoration:none;color:var(--ink)}
.brand span{color:var(--accent)}
nav a{color:var(--ink);text-decoration:none;margin-left:24px;font-weight:500;font-size:15px}
nav a.cart{background:var(--ink);color:#fff;padding:9px 16px;border-radius:999px}
.hero{padding:52px 48px 16px}
h1{font-size:36px;margin:0 0 8px;letter-spacing:-.5px}
.hero p{color:var(--muted);margin:0;font-size:17px}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:22px;padding:28px 48px 56px}
.card{background:#fff;border-radius:18px;overflow:hidden;box-shadow:0 1px 2px rgba(20,10,60,.06),0 10px 28px rgba(20,10,60,.07)}
.art{height:210px;position:relative;overflow:hidden}
.art div{position:absolute}
.body{padding:16px 18px 20px}
.body h3{margin:0 0 4px;font-size:17px}
.body small{color:var(--muted);font-size:13px}
.price{font-size:20px;font-weight:700;margin:12px 0 14px}
button{font:inherit;cursor:pointer}
button.add{width:100%;padding:11px;border:0;border-radius:10px;background:var(--accent);color:#fff;font-weight:600;font-size:15px}
.art-camiseta{background:linear-gradient(135deg,#ffc3a0,#ff7e8b)}
.art-camiseta .a{left:50%;top:48px;width:150px;height:130px;margin-left:-75px;background:#fff;border-radius:14px 14px 22px 22px;opacity:.92}
.art-camiseta .b{left:50%;top:40px;width:70px;height:26px;margin-left:-35px;background:#ff7e8b;border-radius:0 0 40px 40px}
.art-tenis{background:linear-gradient(135deg,#a8edea,#fed6e3)}
.art-tenis .a{left:34px;top:70px;width:210px;height:76px;background:#2f2b4a;border-radius:60px 60px 18px 18px;transform:rotate(-8deg)}
.art-tenis .b{left:34px;top:138px;width:220px;height:18px;background:#fff;border-radius:10px}
.art-mochila{background:linear-gradient(160deg,#2c3e50,#4ca1af)}
.art-mochila .a{left:72px;top:34px;width:146px;height:160px;background:#f0b429;border-radius:46px 46px 14px 14px}
.art-mochila .b{left:100px;top:116px;width:90px;height:60px;background:#e09b12;border-radius:12px}
.art-garrafa{background:linear-gradient(135deg,#f6d365,#fda085)}
.art-garrafa .a{left:95px;top:26px;width:70px;height:40px;background:#3b3b58;border-radius:10px 10px 0 0}
.art-garrafa .b{left:82px;top:64px;width:96px;height:130px;background:#fff;border-radius:18px}
.wrap{display:grid;grid-template-columns:1.25fr 1fr;gap:28px;padding:40px 48px 56px;max-width:1100px;margin:0 auto}
.panel{background:#fff;border-radius:18px;padding:28px;box-shadow:0 1px 2px rgba(20,10,60,.06),0 10px 28px rgba(20,10,60,.07)}
.panel h2{margin:0 0 20px;font-size:20px}
label{display:block;font-size:14px;font-weight:600;margin:0 0 14px;color:var(--ink)}
input{display:block;width:100%;margin-top:6px;padding:11px 12px;border:1px solid #cfcbe0;border-radius:10px;font:inherit;font-size:15px}
.row{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.line{display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px solid var(--line);font-size:15px}
.total{display:flex;justify-content:space-between;font-weight:800;font-size:18px;margin-top:14px}
.aviso{margin:16px 0 0;padding:12px 14px;border-radius:10px;background:#fdecec;color:#9b1c1c;font-size:14px}
.submit{width:100%;margin-top:22px;padding:14px;border:0;border-radius:12px;background:var(--accent);color:#fff;font-weight:700;font-size:16px}
`;

const PRODUCTS = [
  { id: 'camiseta', name: 'Camiseta Aurora', desc: 'Algodão orgânico, corte reto', price: 'R$ 79,90' },
  { id: 'tenis', name: 'Tênis Horizonte', desc: 'Solado leve para caminhada', price: 'R$ 329,90' },
  { id: 'mochila', name: 'Mochila Noturna', desc: 'Compartimento para notebook 15"', price: 'R$ 189,00' },
  { id: 'garrafa', name: 'Garrafa Térmica', desc: 'Mantém a bebida gelada por 24 h', price: 'R$ 59,90' },
];

const HEADER = `<header>
  <a class="brand" href="/loja">Loja <span>Aurora</span></a>
  <nav><a href="/loja">Produtos</a><a href="/loja">Novidades</a><a class="cart" id="carrinho-link" href="/checkout">Carrinho (0)</a></nav>
</header>`;

const CART_SCRIPT = `<script>
  (() => {
    const cart = JSON.parse(localStorage.getItem('aurora-carrinho') || '[]');
    const link = document.getElementById('carrinho-link');
    if (link) link.textContent = 'Carrinho (' + cart.length + ')';
  })();
</script>`;

const storePage = () => `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Loja Aurora</title><style>${STYLE}</style></head><body>
${HEADER}
<section class="hero"><h1>Moda e acessórios para o dia a dia</h1><p>Peças leves, duráveis e com entrega para todo o Brasil.</p></section>
<main class="grid">
${PRODUCTS.map(
  p => `<article class="card"><div class="art art-${p.id}"><div class="a"></div><div class="b"></div></div>
  <div class="body"><h3>${p.name}</h3><small>${p.desc}</small><div class="price">${p.price}</div>
  <button class="add" type="button" data-produto="${p.name}">Adicionar ao carrinho</button></div></article>`,
).join('\n')}
</main>
<script>
  for (const button of document.querySelectorAll('button.add')) {
    button.addEventListener('click', () => {
      const cart = JSON.parse(localStorage.getItem('aurora-carrinho') || '[]');
      cart.push(button.dataset.produto);
      localStorage.setItem('aurora-carrinho', JSON.stringify(cart));
      document.getElementById('carrinho-link').textContent = 'Carrinho (' + cart.length + ')';
    });
  }
</script>
${CART_SCRIPT}</body></html>`;

const checkoutPage = () => `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Checkout | Loja Aurora</title><style>${STYLE}</style></head><body>
${HEADER}
<main class="wrap">
  <form class="panel" id="checkout" onsubmit="return false">
    <h2>Dados de entrega</h2>
    <label>Nome completo<input id="nome" name="nome" placeholder="Ex.: Ana Souza" autocomplete="name"></label>
    <label>E-mail<input id="email" name="email" type="email" placeholder="voce@exemplo.com.br" autocomplete="email"></label>
    <div class="row">
      <label>CEP<input id="cep" name="cep" placeholder="00000-000" autocomplete="postal-code"></label>
      <label>Cidade<input id="cidade" name="cidade" placeholder="São Paulo"></label>
    </div>
    <div class="aviso" id="aviso" hidden></div>
    <button class="submit" id="finalizar" type="button">Finalizar compra</button>
  </form>
  <aside class="panel">
    <h2>Resumo do pedido</h2>
    <div id="itens"></div>
    <div class="line"><span>Frete</span><span>Calculado no pedido</span></div>
    <div class="total"><span>Total</span><span id="total">R$ 0,00</span></div>
  </aside>
</main>
<script>
  const prices = { 'Camiseta Aurora': 79.9, 'Tênis Horizonte': 329.9, 'Mochila Noturna': 189.0, 'Garrafa Térmica': 59.9 };
  const cart = JSON.parse(localStorage.getItem('aurora-carrinho') || '[]');
  const brl = value => 'R$ ' + value.toFixed(2).replace('.', ',');
  const itens = document.getElementById('itens');
  for (const name of cart) {
    const line = document.createElement('div');
    line.className = 'line';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = name;
    const priceSpan = document.createElement('span');
    priceSpan.textContent = brl(prices[name]);
    line.append(nameSpan, priceSpan);
    itens.append(line);
  }
  document.getElementById('total').textContent = brl(cart.reduce((sum, name) => sum + prices[name], 0));
  document.getElementById('finalizar').addEventListener('click', async () => {
    console.error('TypeError: Cannot read properties of undefined (reading "total")');
    const aviso = document.getElementById('aviso');
    const response = await fetch('/api/pedidos', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nome: nome.value, email: email.value, cep: cep.value }),
    });
    const body = await response.json().catch(() => ({}));
    aviso.hidden = false;
    aviso.textContent = 'Não foi possível concluir seu pedido' + (body.erro ? ': ' + body.erro : '.') + ' Tente novamente.';
  });
</script>${CART_SCRIPT}</body></html>`;

// ---------- Fake OpenAI-compatible LLM ----------
const CHAT_MARKDOWN = [
  'Aqui está um resumo da **Loja Aurora**: uma vitrine de moda e acessórios com quatro produtos em destaque.\n\n',
  '## Produtos em destaque\n\n',
  '| Produto | Descrição | Preço |\n|---|---|---|\n',
  '| Camiseta Aurora | Algodão orgânico, corte reto | R$ 79,90 |\n',
  '| Tênis Horizonte | Solado leve para caminhada | R$ 329,90 |\n',
  '| Mochila Noturna | Compartimento para notebook 15" | R$ 189,00 |\n',
  '| Garrafa Térmica | Mantém a bebida gelada por 24 h | R$ 59,90 |\n\n',
  '## Pontos principais\n\n',
  '- Frete calculado no momento do pedido\n',
  '- Pagamento por cartão ou Pix\n',
  '- Troca em até 30 dias\n\n',
  'Quer que eu faça um teste completo do checkout?',
];

const PLANNER_STEPS = [
  'Adicionar um produto ao carrinho e abrir o carrinho',
  'Preencher o formulário de entrega com dados de teste',
  'Finalizar a compra e observar a resposta da página',
  'Verificar o console e a requisição de /api/pedidos',
  'Confirmar a causa e registrar o bug',
];

// Each navigator call: what the agent says about its state, then the action to take.
// Actions that target page elements receive the DOM prompt and look up the element index.
const NAVIGATOR_SCRIPT = [
  {
    brain: {
      evaluation_previous_goal: 'Início da tarefa',
      memory: 'Loja Aurora aberta com 4 produtos. Objetivo: testar o checkout de ponta a ponta.',
      next_goal: 'Adicionar a Camiseta Aurora ao carrinho',
    },
    action: prompt => ({ click_element: { intent: 'Adicionar ao carrinho', index: elementIndex(prompt, String.raw`<button[^\n]*>\s*Adicionar ao carrinho`) } }),
  },
  {
    brain: {
      evaluation_previous_goal: 'Produto adicionado ao carrinho',
      memory: 'Carrinho com 1 item (Camiseta Aurora).',
      next_goal: 'Abrir o carrinho',
    },
    action: prompt => ({ click_element: { intent: 'Abrir o carrinho', index: elementIndex(prompt, String.raw`<a[^\n]*>\s*Carrinho \(1\)`) } }),
  },
  {
    brain: {
      evaluation_previous_goal: 'Página de checkout carregada com o resumo do pedido',
      memory: 'Resumo: Camiseta Aurora, total R$ 79,90. Formulário de entrega vazio.',
      next_goal: 'Preencher o nome completo',
    },
    action: prompt => ({ input_text: { intent: 'Nome', index: elementIndex(prompt, String.raw`<input[^\n]*nome`), text: 'Ana Souza' } }),
  },
  {
    brain: {
      evaluation_previous_goal: 'Nome preenchido',
      memory: 'Nome preenchido. Faltam e-mail e CEP.',
      next_goal: 'Preencher o e-mail',
    },
    action: prompt => ({ input_text: { intent: 'E-mail', index: elementIndex(prompt, String.raw`<input[^\n]*email`), text: 'ana.souza@exemplo.com.br' } }),
  },
  {
    brain: {
      evaluation_previous_goal: 'E-mail preenchido',
      memory: 'Nome e e-mail preenchidos. Falta o CEP.',
      next_goal: 'Preencher o CEP',
    },
    action: prompt => ({ input_text: { intent: 'CEP', index: elementIndex(prompt, String.raw`<input[^\n]*cep`), text: '01310-100' } }),
  },
  {
    brain: {
      evaluation_previous_goal: 'CEP preenchido; formulário completo',
      memory: 'Formulário completo. Próximo: finalizar a compra e observar o resultado.',
      next_goal: 'Clicar em Finalizar compra',
    },
    action: prompt => ({ click_element: { intent: 'Finalizar compra', index: elementIndex(prompt, String.raw`<button[^\n]*>\s*Finalizar compra`) } }),
  },
  {
    brain: {
      evaluation_previous_goal: 'Clique enviado; a página mostrou um aviso de erro',
      memory: 'Aviso exibido: "Não foi possível concluir seu pedido". Verificar o console.',
      next_goal: 'Ler as mensagens do console',
    },
    action: () => ({ read_console_messages: { intent: 'Erros do console após finalizar', level: 'error' } }),
  },
  {
    brain: {
      evaluation_previous_goal: 'Console com TypeError em "total"',
      memory: 'TypeError ao ler "total" no console. Verificar a requisição da compra.',
      next_goal: 'Ler as requisições de rede',
    },
    action: () => ({ read_network_requests: { intent: 'Requisição do pedido', url_pattern: '/api/pedidos' } }),
  },
  {
    brain: {
      evaluation_previous_goal: 'Requisição /api/pedidos retornou 500',
      memory: 'Causa registrada: "Falha ao calcular frete". Reproduzido com os dados de teste.',
      next_goal: 'Concluir com o relatório do bug',
    },
    action: () => ({ done: { text: BUG_REPORT, success: false } }),
  },
];

const BUG_REPORT = `## ${BUG_TITLE}

O fluxo de compra não conclui. Ao clicar em **Finalizar compra**, o pedido não é criado e a página mostra apenas um aviso genérico.

**Evidências**
- Console: \`TypeError: Cannot read properties of undefined (reading "total")\` (nível error)
- Rede: \`POST /api/pedidos\` respondeu **500** com \`{"erro":"Falha ao calcular frete"}\`

**Passos para reproduzir**
1. Abra a Loja Aurora e clique em **Adicionar ao carrinho** em qualquer produto.
2. Abra o carrinho pelo botão **Carrinho (1)**.
3. Preencha nome, e-mail e CEP (ex.: \`01310-100\`).
4. Clique em **Finalizar compra**.

**Resultado esperado:** pedido criado e confirmação exibida.
**Resultado obtido:** aviso de erro e pedido não criado.

**Severidade:** Crítica. Impede qualquer venda que dependa do cálculo de frete.`;

// Finds the index of the DOM element whose line matches `fragment` (the DOM prompt lists `[index]<tag ...>text />`).
function elementIndex(prompt, fragment) {
  const index = prompt.match(new RegExp(String.raw`\[(\d+)\](?:\[ref=e\d+\])?${fragment}`, 'i'))?.[1];
  if (index === undefined) throw new Error(`elemento não encontrado no prompt: ${fragment}`);
  return Number(index);
}

const state = { navigatorSteps: 0, delayMs: MODEL_DELAY_MS };

function promptText(body) {
  return (body.messages ?? [])
    .map(message => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content)))
    .join('\n');
}

function completionFor(body) {
  const tool = body.tools?.[0]?.function?.name ?? body.response_format?.json_schema?.name ?? '';
  const prompt = promptText(body);
  // The mode classifier asks for one word; "chat" is right for every message this capture sends that is not a task.
  if (!body.tools && !body.response_format && !body.stream) return 'chat';

  let payload;
  if (/planner/i.test(tool)) {
    const done = state.navigatorSteps >= NAVIGATOR_SCRIPT.length;
    payload = {
      observation: done ? 'Todas as etapas foram executadas' : 'Página da loja carregada',
      challenges: '',
      done,
      next_steps: PLANNER_STEPS[Math.min(state.navigatorSteps, PLANNER_STEPS.length - 1)],
      final_answer: done ? BUG_REPORT : '',
      reasoning: 'Roteiro de teste do checkout',
      web_task: true,
    };
  } else {
    const step = NAVIGATOR_SCRIPT[state.navigatorSteps];
    state.navigatorSteps += 1;
    if (!step) throw new Error('roteiro do navegador esgotado');
    payload = { current_state: step.brain, action: [step.action(prompt)] };
  }
  return { payload, tool, viaTool: Boolean(body.tools?.length) };
}

function completionResponse(body) {
  const result = completionFor(body);
  if (typeof result === 'string') {
    return { id: 'fake', object: 'chat.completion', created: 0, model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: result }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
  }
  const { payload, tool, viaTool } = result;
  const message = viaTool
    ? { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: tool, arguments: JSON.stringify(payload) } }] }
    : { role: 'assistant', content: JSON.stringify(payload) };
  return { id: 'fake', object: 'chat.completion', created: 0, model: body.model, choices: [{ index: 0, message, finish_reason: viaTool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
}

// Streams the chat answer in small chunks, like a real model would.
async function streamChat(res, body, chunks) {
  const chunk = (delta, finishReason) => ({
    id: 'fake',
    object: 'chat.completion.chunk',
    created: 0,
    model: body.model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  });
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const text of chunks) {
    res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: text }, null))}\n\n`);
    await new Promise(resolve => setTimeout(resolve, 35));
  }
  res.write(`data: ${JSON.stringify(chunk({}, 'stop'))}\n\n`);
  res.end('data: [DONE]\n\n');
}

function splitChunks(text, size = 18) {
  return text.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) ?? [];
}

function startServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET') {
      if (url.pathname === '/' || url.pathname === '') {
        res.writeHead(302, { location: '/loja' });
        return res.end();
      }
      if (url.pathname === '/loja') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(storePage());
      }
      if (url.pathname === '/checkout') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(checkoutPage());
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('not found');
    }
    let raw = '';
    req.on('data', chunk => (raw += chunk));
    req.on('end', () => {
      if (url.pathname === '/api/pedidos') {
        // The bug: the order endpoint fails while computing shipping.
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ erro: 'Falha ao calcular frete' }));
      }
      const body = JSON.parse(raw || '{}');
      const reply = async () => {
        if (body.stream) {
          const wantsSummary = promptText(body).includes(CHAT_PROMPT);
          return streamChat(res, body, splitChunks(wantsSummary ? CHAT_MARKDOWN.join('') : 'Resposta de demonstração.'));
        }
        try {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(completionResponse(body)));
        } catch (error) {
          res.writeHead(500, { 'content-type': 'text/plain' });
          res.end(String(error));
        }
      };
      setTimeout(reply, state.delayMs);
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// ---------- Capture ----------
const LLM_CONFIG = {
  providers: {
    openai: { name: 'OpenAI', type: 'openai', apiKey: 'sk-test', baseUrl: '', modelNames: ['gpt-4o'], createdAt: 1 },
  },
};

const DEMO_PROVIDERS = {
  providers: {
    openai: { name: 'OpenAI', type: 'openai', apiKey: 'sk-demo', baseUrl: 'https://api.openai.com/v1', modelNames: ['gpt-4o', 'gpt-4o-mini'], createdAt: 1 },
    anthropic: { name: 'Anthropic', type: 'anthropic', apiKey: 'sk-ant-demo', modelNames: ['claude-sonnet-4-5'], createdAt: 2 },
    gemini: { name: 'Gemini', type: 'gemini', apiKey: 'demo-gemini', modelNames: ['gemini-2.5-pro'], createdAt: 3 },
    ollama: { name: 'Ollama', type: 'ollama', apiKey: 'ollama', baseUrl: 'http://localhost:11434', modelNames: ['llama3.1'], createdAt: 4 },
  },
};

async function main() {
  await fs.access(path.join(extensionDir, 'manifest.json')).catch(() => {
    throw new Error(`dist/ não encontrado em ${extensionDir}; rode pnpm build antes.`);
  });
  await fs.mkdir(outDir, { recursive: true });

  const server = await startServer();
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const llmBaseUrl = `${baseUrl}/v1`;

  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: !process.env.CAPTURE_HEADED,
    deviceScaleFactor: DEVICE_SCALE,
    args: ['--lang=pt-BR', `--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
    env: { ...process.env, LANGUAGE: 'pt_BR' },
  });
  // The light theme is chosen per origin in localStorage; set it on every extension page before it renders.
  await context.addInitScript(() => {
    if (location.protocol === 'chrome-extension:') localStorage.setItem('qagent-theme', 'light');
  });

  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const extensionId = new URL(worker.url()).host;
    const extensionUrl = file => `chrome-extension://${extensionId}/${file}`;
    const shot = (page, name) => page.screenshot({ path: path.join(outDir, name), animations: 'disabled' });

    const openExtensionPage = async (file, viewport) => {
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      await page.goto(extensionUrl(file));
      return page;
    };

    // Provider config for the fake LLM, written from an extension page (chrome.storage is only there).
    const panelSetup = await openExtensionPage('side-panel/index.html', { width: 420, height: 800 });
    await panelSetup.evaluate(
      async ({ config, url }) => {
        config.providers.openai.baseUrl = url;
        await chrome.storage.local.set({
          'llm-api-keys': config,
          'agent-models': {
            agents: {
              planner: { provider: 'openai', modelName: 'gpt-4o' },
              navigator: { provider: 'openai', modelName: 'gpt-4o' },
            },
          },
        });
      },
      { config: LLM_CONFIG, url: llmBaseUrl },
    );
    await panelSetup.reload();
    await panelSetup.getByRole('combobox', { name: 'Entrada de mensagem' }).waitFor();

    // 1. Empty panel, before any page is picked.
    await shot(panelSetup, 'panel-welcome.png');
    console.log('ok panel-welcome.png');

    // The store opens in its own window; move it next to the panel so the panel's tab list (current window) sees it.
    const store = await context.newPage();
    await store.setViewportSize({ width: 1280, height: 800 });
    await store.goto(`${baseUrl}/loja`);
    await panelSetup.evaluate(async storeUrl => {
      const [tab] = await chrome.tabs.query({ url: `${storeUrl}*` });
      const current = await chrome.windows.getCurrent();
      await chrome.tabs.move(tab.id, { windowId: current.id, index: -1 });
      await chrome.tabs.update(tab.id, { active: true });
    }, `${baseUrl}/loja`);

    // 2. Act task driven through the panel: type the request, then press send.
    await panelSetup.getByRole('combobox', { name: 'Entrada de mensagem' }).fill(TASK_PROMPT);
    await panelSetup.getByRole('button', { name: 'Enviar', exact: true }).click();

    // Mid-task: after the CEP is filled, the agent cursor and "pilotando" tag should be on the store page.
    const waitForStep = async target => {
      while (state.navigatorSteps < target) await new Promise(resolve => setTimeout(resolve, 150));
    };
    await waitForStep(6);
    await new Promise(resolve => setTimeout(resolve, 400));
    await shot(store, 'page-store.png');
    console.log('ok page-store.png (mid-task)');

    // The final answer is the message bubble; the step timeline repeats the same text in a hidden element.
    await panelSetup.locator('.wrap-break-word', { hasText: BUG_TITLE }).last().waitFor({ timeout: 240_000 });
    await panelSetup.getByRole('button', { name: 'Enviar', exact: true }).waitFor();
    await new Promise(resolve => setTimeout(resolve, 800));
    await shot(panelSetup, 'panel-act.png');
    console.log('ok panel-act.png');

    // 3. Chat question in a new chat, with the store page still selected as context.
    await panelSetup.getByRole('button', { name: 'Novo Chat' }).click();
    await panelSetup.getByRole('combobox', { name: 'Entrada de mensagem' }).fill(CHAT_PROMPT);
    await panelSetup.getByRole('button', { name: 'Enviar', exact: true }).click();
    await panelSetup.getByText('Quer que eu faça um teste completo do checkout?').waitFor({ timeout: 60_000 });
    await new Promise(resolve => setTimeout(resolve, 600));
    await shot(panelSetup, 'panel-chat.png');
    console.log('ok panel-chat.png');

    // 4. Options: replace the fake config with a realistic multi-provider setup (fake keys only).
    await panelSetup.evaluate(async config => chrome.storage.local.set({ 'llm-api-keys': config }), DEMO_PROVIDERS);
    const options = await openExtensionPage('options/index.html', { width: 1280, height: 800 });
    await options.getByRole('button', { name: 'Modelos', exact: true }).click();
    await options.getByText('Ollama', { exact: true }).first().waitFor();
    await new Promise(resolve => setTimeout(resolve, 500));
    await shot(options, 'options-models.png');
    console.log('ok options-models.png');

    await options.getByRole('button', { name: 'Geral', exact: true }).click();
    await new Promise(resolve => setTimeout(resolve, 500));
    await shot(options, 'options-general.png');
    console.log('ok options-general.png');

    await options.getByRole('button', { name: 'Integrações', exact: true }).click();
    const mcpSection = options.getByText('Controle por clientes MCP (Claude Code, Codex)');
    await mcpSection.waitFor();
    await mcpSection.scrollIntoViewIfNeeded();
    await new Promise(resolve => setTimeout(resolve, 500));
    await shot(options, 'options-mcp.png');
    console.log('ok options-mcp.png');
  } finally {
    await context.close();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
