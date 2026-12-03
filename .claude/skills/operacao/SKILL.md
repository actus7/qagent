---
name: operacao
description: Checagem de saúde do QAgent (repo, gates de qualidade, build da extensão, bridge MCP). Use no início e no fim de cada sessão de trabalho, antes de merge na main, antes de release e quando o dono perguntar "como está o QAgent", "está pronto para subir", ou por que algo quebrou. Mede com números e separa fato de suspeita.
---

# Operação do QAgent

Regra: **medir antes de concluir**. Cada item abaixo tem comando e resultado; nada é "provavelmente ok".

Só use scripts definidos no `package.json` (regra do CLAUDE.md). Não invente comandos.

## 1. Estado do repositório

```bash
git status -sb
git log --oneline -5
git log origin/main..HEAD --oneline   # commits não publicados
```

- Árvore limpa, sem `??` que não seja intencional.
- Branch de trabalho publicada (`git status -sb` mostra `origin/...`). Commit só local é risco: diga isso.
- Não há `.env*` ou credenciais no `git status`.

## 2. Gate rápido (sempre)

```bash
pnpm smoke:quick          # type-check + lint + testes unitários
```

Se falhar, pare e mostre a saída do primeiro erro. Não siga para o próximo passo com gate vermelho.

Para só testes unitários: `pnpm -F chrome-extension test`. Para um teste: `pnpm -F chrome-extension test -- -t "nome"`.

Nota: `pnpm lint` roda `eslint --fix`. Se ele alterar arquivos, mostre o `git diff` dessas mudanças antes de commitar.

## 3. Build e e2e (quando mexe em comportamento da extensão)

```bash
pnpm build                # gera dist/ (não apaga dist antes)
pnpm e2e                  # build + e2e em Chromium headless (22 cenários no último registro)
```

- Primeira vez na máquina: `pnpm e2e:setup`.
- `dist/` precisa existir depois do build. Se sumir, é regressão: o Chrome descarta a extensão descompactada e as configurações dela.
- E2E já teve falha intermitente (teste de pausa). Se falhar, rode de novo uma vez e reporte as duas saídas. Não marque como "passou" sem a saída.

## 4. Pacote de release (só antes de publicar)

```bash
pnpm zip                  # limpa dist, builda e gera o zip em dist-zip/
pnpm smoke:zip            # checagem do pacote
```

- A versão de `chrome-extension/package.json` precisa bater com o manifest gerado. Versões são atualizadas com `pnpm update-version`, não à mão.
- O upload para a Chrome Web Store é manual e exige credenciais do dono. Não tente publicar.

## 5. Bridge MCP (quando a sessão usa `qagent`)

- Com o MCP conectado, chame `qagent_get_status`. Se responder, diga a versão e se a extensão está conectada.
- Se não responder: confirme se a extensão está carregada no Chrome e se o daemon `qagent` está rodando. Não assuma que é problema de código.

## Formato da resposta

Uma tabela curta, uma linha por item:

| Item | Resultado | Evidência |
|---|---|---|
| Repo | limpo / N arquivos | `git status -sb` |
| Gate rápido | verde / vermelho | `smoke:quick` (primeiro erro se vermelho) |
| Build/e2e | ... | ... |

Depois, no máximo três linhas: o que está pronto, o que bloqueia, e o próximo passo. Separe fato ("lint falhou em X") de suspeita ("provavelmente X").

## Limites

- Não faça `git push --force`, `reset --hard` nem apague branch sem o dono pedir.
- Não edite `dist/`, `build/` nem `packages/i18n/lib/` (gerados).
- Não mexa em `turbo.json`, `pnpm-workspace.yaml` ou `tsconfig*` sem aprovação.
- Não publique na Chrome Web Store nem envie nada para fora sem confirmação.
