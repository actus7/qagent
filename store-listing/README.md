# Kit da Chrome Web Store

| Arquivo | Onde vai no Developer Dashboard |
|---|---|
| `listing.md` | Store listing: descrição (pt-BR, en, zh-TW) e campos de privacidade |
| `out/shot-1-hero.png` … `out/shot-5-models.png` | Screenshots, 1280×800, nesta ordem |
| `out/promo-small.png` | Small promo tile, 440×280 |
| `out/promo-marquee.png` | Marquee promo tile, 1400×560 |

O nome e o resumo da loja vêm do manifest (`app_metadata_name` e `app_metadata_description` em
`packages/i18n/locales/*/messages.json`). Eles só mudam na loja quando uma versão nova é enviada (`pnpm zip`).

## Regerar as imagens

```bash
pnpm build                          # o capture usa o dist/
node store-listing/capture.mjs      # capturas reais da extensão em raw/ (LLM falso, loja demo local)
node store-listing/compose.mjs      # compõe slides/*.html em out/*.png
node store-listing/compose.mjs shot-2   # só os slides cujo nome contém "shot-2"
```

`CAPTURE_HEADED=1` mostra o navegador durante a captura. Os slides usam `slides/base.css`, com as cores de
`packages/tailwind-config/tokens.css`.
