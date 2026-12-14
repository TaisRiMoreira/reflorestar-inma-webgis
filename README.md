# WebGIS Reflorestar

Mapa interativo das áreas apoiadas pelo **Programa Reflorestar** (Governo do Espírito Santo), com a biomassa acima do
solo estimada ano a ano de 2016 a 2025. Faz parte do projeto *Avaliação Geoespacial de Políticas Públicas com Visualização em WebGIS* (FAPES, Edital 13/2025 Universal, Termo de Outorga 1583/2025), executado pelo Instituto Nacional da Mata Atlântica (INMA). Responsável: Taís Rizzo Moreira.

**Acesse:** https://taisrimoreira.github.io/reflorestar-inma-webgis/

## Como funciona

O site é estático (GitHub Pages), sem servidor. As camadas ficam como arquivos no repositório de dados
[reflorestar-inma/reflorestar-webgis-dados](https://huggingface.co/datasets/reflorestar-inma/reflorestar-webgis-dados):

- polígonos do Reflorestar e mapas de biomassa em PMTiles, lidos aos pedaços pelo navegador;
- mapas de biomassa em GeoTIFF otimizado (COG): o clique lê só o pixel; os arquivos também servem de download;
- downloads filtrados (CSV e GeoJSON) montados no próprio navegador.

O mapa é feito em [MapLibre GL JS](https://maplibre.org/), com [PMTiles](https://protomaps.com/docs/pmtiles) e
[geotiff.js](https://geotiffjs.github.io/).

## Desenvolvimento

```bash
npm install
VITE_DADOS_URL=https://huggingface.co/datasets/reflorestar-inma/reflorestar-webgis-dados/resolve/main npm run dev
```

A cada envio na branch `main`, o GitHub Actions compila o site e publica no GitHub Pages
(`.github/workflows/pages.yml`). Este repositório recebe o código a partir do repositório de análise do projeto.

## Dados e limitações

- Polígonos: Programa Reflorestar (SEAMA/ES), base pública pseudonimizada (sem nomes de produtores, LGPD).
- Biomassa: modelo Random Forest calibrado com o Inventário Florestal Nacional no ES (IFN-ES, SFB) e imagens Landsat,
  Sentinel-1 e ALOS-2 PALSAR-2. Erro típico de ±25 Mg/ha num pixel; subestima florestas densas. Veja a página
  "Sobre" do site.

## Licença

Código: MIT (arquivo `LICENSE`). Dados: veja o repositório de dados.
Apoio: FAPES. Execução: INMA.
