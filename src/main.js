import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Protocol } from "pmtiles";
import { fromUrl } from "geotiff";
import proj4 from "proj4";
import "./estilo.css";

// ---------------------------------------------------------------------------- constantes
// Site estático: as camadas são arquivos (scripts/21_exportar_site.py). As leves (PMTiles dos polígonos e da biomassa,
// GeoJSON e downloads) ficam no próprio site, em dados-web/ (no GitHub Pages, copiadas do repositório de dados a cada
// publicação). Os COGs (2,4 GB, valor do pixel e download) ficam no repositório de dados: VITE_COG_URL.
// Localmente, as duas pastas vêm do nginx (/dados-web e /dados-web/cog).
const DADOS = new URL(import.meta.env.VITE_DADOS_URL || `${import.meta.env.BASE_URL}dados-web`, window.location.href)
  .href.replace(/\/$/, "");
const COGS = (import.meta.env.VITE_COG_URL || `${DADOS}/cog`).replace(/\/$/, "");
const UTM24S = "+proj=utm +zone=24 +south +ellps=GRS80 +units=m +no_defs"; // SIRGAS 2000 / UTM 24S (EPSG:31984), grade dos COGs
const ZOOM_POLIGONOS = 9;
const ZOOM_CONTORNO = 12; // ≈ 1:75.000: daqui para dentro, contorno escuro (como no estilo do GeoServer)
const PADDING_ESTADO = window.matchMedia("(max-width: 800px)").matches
  ? { top: 20, bottom: 210, left: 20, right: 20 }
  : { top: 24, bottom: 24, left: 230, right: 24 }; // a legenda ocupa o canto inferior esquerdo // abaixo disso o mapa mostra a área por município; acima, os polígonos
const CAMPOS_CSV = [
  "cod_feicao", "cod_contrato", "edital", "coorte", "grupo_analise", "poligono", "modalidade",
  "modalidade_rotulo", "grupo_modalidade", "tipo_efeito", "status", "area_ha", "cd_mun", "nm_mun",
];

// Biomassa (modelo v2): mesmas rampas dos SLDs do GeoServer (webgis/geoserver/estilos/), já aplicadas nos tiles
const BIO_ANOS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025];
const BIO_TENDENCIA = "tendencia_2016_2025";
const RAMPA_BIO = [[0, "#f7fcf5"], [20, "#d9f0d3"], [40, "#a6dba0"], [60, "#74c476"], [80, "#41ab5d"], [100, "#238b45"], [125, "#00441b"]];
const RAMPA_TEND = [[-4, "#9e1f20"], [-2, "#ec4647"], [-1, "#efefef"], [1.5, "#efefef"], [2.5, "#257de0"], [4, "#0e3d7e"]];
const RUIDO_TEND = [-1, 1.5]; // faixa que o teste de estabilidade mostrou ser ruído num pixel de pasto
const FATOR_C = 0.47; // carbono = 0,47 × biomassa
const FATOR_CO2 = 44 / 12; // CO₂eq = 44/12 × carbono
// Carbono orgânico do solo 0–30 cm (MapBiomas Solo col. 3), t C/ha: um COG com uma banda por ano
const SOLO_ANOS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024];
const SOLO_COG = "solo_carbono_mapbiomas";
const RAMPA_SOLO = [[30, "#fff5e6"], [45, "#fdd9a8"], [60, "#fbb05e"], [75, "#e8822e"], [90, "#b85718"], [110, "#7a3507"]];
// Variação da biomassa por polígono (A-9: ano anterior ao edital → 2025), Mg/ha; cinza = sem série
const RAMPA_VAR = [[-20, "#9e1f20"], [-10, "#ec4647"], [-2.5, "#efefef"], [2.5, "#efefef"], [10, "#257de0"], [20, "#0e3d7e"]];
// Linha de base (A-1): diferença em diferenças do NDVI do polígono em relação aos seus controles pareados
// (anos depois do edital menos os 10 anos antes); faixa neutra = margem de equivalência do relatório (±0,025)
const RAMPA_NDVI = [[-0.1, "#9e1f20"], [-0.05, "#ec4647"], [-0.025, "#efefef"], [0.025, "#efefef"], [0.05, "#257de0"], [0.1, "#0e3d7e"]];
// CAR do ES (SICAR, carga de 14/12/2026): camadas de referência, carregadas só quando ligadas, visíveis a partir de
// ZOOM_CAR (os PMTiles começam no z10). Cores fora da paleta dos grupos do Reflorestar.
const ZOOM_CAR = 10;
const CAR = [
  { id: "car_imoveis", rotulo: "Imóveis rurais", tipo: "linha", cor: "#4d4d4d" },
  { id: "car_reserva_legal", rotulo: "Reserva legal", tipo: "area", cor: "#1b7a3a", opac: 0.22 },
  { id: "car_app", rotulo: "APP (total declarada)", tipo: "area", cor: "#7b4fd6", opac: 0.22 },
  { id: "car_app_recompor", rotulo: "APP a recompor (art. 61-A)", tipo: "area", cor: "#e0569b", opac: 0.4 },
];
const carLigadas = new Set();
// onde o placebo (edital 2025) acompanhou o "efeito": parte da diferença vem da escolha das áreas
const PLACEBO_ACOMPANHA = new Set(["regeneracao_natural", "floresta_em_pe"]);
// Rótulos de cada camada raster: unidade e fator sobre o valor do COG/legenda (o carbono usa os tiles da biomassa)
const VARIAVEIS = {
  biomassa: { nome: "Biomassa acima do solo", unid: "Mg/ha", fator: 1 },
  carbono: { nome: "Carbono acima do solo", unid: "t C/ha", fator: FATOR_C },
  solo: { nome: "Carbono orgânico do solo (0–30 cm)", unid: "t C/ha", fator: 1 },
};

const nf0 = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const ha = (v) => (v >= 100 ? nf0.format(v) : nf1.format(v));
const reais = (v) => (v >= 1e9 ? `R$ ${nf1.format(v / 1e9)} bi` : v >= 1e8 ? `R$ ${nf0.format(v / 1e6)} mi`
  : v >= 1e6 ? `R$ ${nf1.format(v / 1e6)} mi` : `R$ ${nf0.format(v / 1e3)} mil`);
const CURTO = { floresta_em_pe: "Floresta em pé", recuperacao_plantio: "Plantio", regeneracao_natural: "Regeneração",
  saf: "SAF", silvipastoril: "Silvipastoril", floresta_manejada: "Fl. manejada" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------- estado
let R; // resumo_filtros.json + índices
let mapa;
let popup;
let classes = []; // limites da classificação do mapa por município
let mapaPronto = false; // isStyleLoaded() fica falso enquanto a fonte GeoJSON carrega; por isso a marcação própria
const estado = { modalidades: new Set(), coortes: new Set(), status: new Set(), municipio: "" };
// camada raster ligada: biomassa, carbono acima do solo (mesmos tiles, outra unidade) ou carbono do solo
const bio = { ligado: false, variavel: "biomassa", modo: "ano", ano: BIO_ANOS[BIO_ANOS.length - 1], opacidade: 0.85 };
const anoSolo = () => Math.min(Math.max(bio.ano, SOLO_ANOS[0]), SOLO_ANOS[SOLO_ANOS.length - 1]);
// camadas de uso, relevo e zoneamento: títulos, cores e COGs em camadas_legendas.json (script 21)
const EXTRA = { uso: "uso_cobertura_2025", elevacao: "elevacao", declividade: "declividade" };
const zon = { camada: "indicada" };
let LEG = null;
const ehExtra = () => bio.variavel in EXTRA || bio.variavel === "zoneamento";
const chaveExtra = () => (bio.variavel === "zoneamento" ? zon.camada : EXTRA[bio.variavel]);
const camadaBio = () => (ehExtra() ? chaveExtra() : bio.variavel === "solo" ? `solo_carbono_${anoSolo()}`
  : bio.modo === "ano" ? `biomassa_${bio.ano}` : BIO_TENDENCIA);
const cogBio = () => (ehExtra() ? LEG[chaveExtra()].cog : bio.variavel === "solo" ? SOLO_COG : camadaBio());
async function carregarLegendas() {
  LEG ??= await fetch(`${DADOS}/camadas_legendas.json`).then((r) => r.json());
  return LEG;
}
const corPoligonos = { modo: "modalidade" }; // "modalidade" ou "variacao" (A-9)
const chaveCoorte = (c) => (c === null || c === undefined ? "ind" : String(c));
maplibregl.addProtocol("pmtiles", new Protocol().tile);

// ---------------------------------------------------------------------------- início
async function iniciar() {
  const [resumo, municipios] = await Promise.all([
    fetch("dados/resumo_filtros.json").then((r) => r.json()),
    fetch("dados/municipios_es.geojson").then((r) => r.json()),
  ]);
  R = resumo;
  R.i = Object.fromEntries(R.colunas.map((c, k) => [c, k]));
  R.grupoDe = Object.fromEntries(R.modalidades.map((m) => [m.id, m.grupo]));
  R.grupo = Object.fromEntries(R.grupos.map((g) => [g.id, g]));
  R.temIndeterminado = R.linhas.some((l) => l[R.i.coorte] === null);
  R.opcoesCoorte = [...R.coortes.map(String), ...(R.temIndeterminado ? ["ind"] : [])];
  municipios.features.forEach((f, k) => (f.id = k));
  R.idMun = Object.fromEntries(municipios.features.map((f) => [f.properties.cd_mun, f.id]));
  R.municipiosGeo = municipios;

  restaurarFiltros();
  montarFiltros();
  montarMapa(municipios);
  ligarInterface();
}

function restaurarFiltros() {
  estado.modalidades = new Set(R.modalidades.map((m) => m.id));
  estado.coortes = new Set(R.opcoesCoorte);
  estado.status = new Set(R.status);
  estado.municipio = "";
}

// ---------------------------------------------------------------------------- filtros
function montarFiltros() {
  const sel = $("municipio");
  for (const m of R.municipios) sel.add(new Option(m.nm, m.cd));

  // Modalidades agrupadas pela cor do mapa
  const caixaMod = $("filtro-modalidade");
  caixaMod.innerHTML = R.grupos.map((g) => `
    <div class="grupo-mod">
      <label class="opcao grupo-rotulo">
        <input type="checkbox" data-grupo="${g.id}" />
        <span class="amostra" style="background:${g.cor}"></span>${esc(g.rotulo)}
      </label>
      ${R.modalidades.filter((m) => m.grupo === g.id).map((m) => `
        <label class="opcao sub"><input type="checkbox" data-modalidade="${m.id}" />${esc(m.rotulo)}</label>`).join("")}
    </div>`).join("") + atalhos("modalidades");

  $("filtro-coorte").innerHTML = R.opcoesCoorte.map((c) => `
    <label class="chip"><input type="checkbox" data-coorte="${c}" /><span>${c === "ind" ? "Indeterminado" : c}</span></label>`).join("")
    + atalhos("coortes");

  $("filtro-status").innerHTML = R.status.map((s) => `
    <label class="opcao"><input type="checkbox" data-status="${esc(s)}" />${esc(s)}</label>`).join("") + atalhos("status");

  document.querySelector(".painel").addEventListener("change", (ev) => {
    const t = ev.target;
    if (t.dataset.modalidade) alternar(estado.modalidades, t.dataset.modalidade, t.checked);
    else if (t.dataset.grupo) {
      for (const m of R.grupo[t.dataset.grupo].modalidades) alternar(estado.modalidades, m, t.checked);
    } else if (t.dataset.coorte) alternar(estado.coortes, t.dataset.coorte, t.checked);
    else if (t.dataset.status) alternar(estado.status, t.dataset.status, t.checked);
    else if (t.id === "municipio") {
      estado.municipio = t.value;
      enquadrarMunicipio();
    } else return;
    atualizar();
  });
  document.querySelector(".painel").addEventListener("click", (ev) => {
    const a = ev.target.closest("[data-atalho]");
    if (!a) return;
    const [conjunto, acao] = a.dataset.atalho.split(":");
    const todos = { modalidades: R.modalidades.map((m) => m.id), coortes: R.opcoesCoorte, status: R.status }[conjunto];
    estado[conjunto] = new Set(acao === "todos" ? todos : []);
    atualizar();
  });
  $("limpar").addEventListener("click", () => {
    restaurarFiltros();
    enquadrarMunicipio();
    atualizar();
  });
}

const atalhos = (conjunto) => `<div class="atalhos">
  <button class="link" data-atalho="${conjunto}:todos">Todos</button> ·
  <button class="link" data-atalho="${conjunto}:nenhum">Nenhum</button></div>`;

function alternar(conjunto, valor, ligado) {
  if (ligado) conjunto.add(valor);
  else conjunto.delete(valor);
}

function sincronizarCaixas() {
  document.querySelectorAll("[data-modalidade]").forEach((c) => (c.checked = estado.modalidades.has(c.dataset.modalidade)));
  document.querySelectorAll("[data-grupo]").forEach((c) => {
    const mods = R.grupo[c.dataset.grupo].modalidades;
    const n = mods.filter((m) => estado.modalidades.has(m)).length;
    c.checked = n === mods.length;
    c.indeterminate = n > 0 && n < mods.length;
  });
  document.querySelectorAll("[data-coorte]").forEach((c) => (c.checked = estado.coortes.has(c.dataset.coorte)));
  document.querySelectorAll("[data-status]").forEach((c) => (c.checked = estado.status.has(c.dataset.status)));
  $("municipio").value = estado.municipio;
}

// Filtro dos polígonos (expressão do MapLibre), equivalente ao filtro aplicado no resumo
const nadaSelecionado = () => !estado.modalidades.size || !estado.coortes.size || !estado.status.size;
function filtroPoligonos() {
  // ["==", 1, 0] seria lido como filtro no formato antigo, rejeitado, e o mapa manteria o filtro anterior
  if (nadaSelecionado()) return ["literal", false];
  const partes = [];
  if (estado.modalidades.size < R.modalidades.length) {
    partes.push(["in", ["get", "modalidade"], ["literal", [...estado.modalidades]]]);
  }
  if (estado.coortes.size < R.opcoesCoorte.length) {
    const anos = [...estado.coortes].filter((c) => c !== "ind").map(Number);
    partes.push(["case", ["has", "coorte"], ["in", ["to-number", ["get", "coorte"]], ["literal", anos]], estado.coortes.has("ind")]);
  }
  if (estado.status.size < R.status.length) partes.push(["in", ["get", "status"], ["literal", [...estado.status]]]);
  if (estado.municipio) partes.push(["==", ["get", "cd_mun"], estado.municipio]);
  return partes.length ? ["all", ...partes] : null;
}

// O mesmo filtro, nos atributos de um polígono (download filtrado)
const passaFiltro = (p) => estado.modalidades.has(p.modalidade)
  && estado.coortes.has(chaveCoorte(p.coorte))
  && estado.status.has(p.status)
  && (!estado.municipio || p.cd_mun === estado.municipio);

function linhasFiltradas() {
  const i = R.i;
  return R.linhas.filter((l) =>
    estado.modalidades.has(l[i.modalidade])
    && estado.coortes.has(chaveCoorte(l[i.coorte]))
    && estado.status.has(l[i.status])
    && (!estado.municipio || l[i.cd_mun] === estado.municipio));
}

// ---------------------------------------------------------------------------- mapa
const fonteBio = () => ({
  type: "raster", url: `pmtiles://${DADOS}/${camadaBio()}.pmtiles`, tileSize: 256,
  attribution: bio.variavel === "solo" ? "Carbono do solo: MapBiomas Solo, coleção 3"
    : bio.variavel === "uso" ? "Uso e cobertura: MapBiomas, coleção 11"
      : bio.variavel === "elevacao" || bio.variavel === "declividade" ? "Relevo: NASADEM"
        : bio.variavel === "zoneamento" ? "Zoneamento: projeto FAPES 13/2025 (INMA)" : "Biomassa: projeto FAPES 13/2025 (INMA)",
});

// Cor dos polígonos: grupo de modalidade ou variação da biomassa (A-9); sem série (polígono pequeno) = cinza
const rampaExpr = (rampa, campo) => ["interpolate", ["linear"], ["get", campo], ...rampa.flat()];
const corPoligono = () => (corPoligonos.modo === "variacao"
  ? ["case", ["has", "dbio_mgha"], rampaExpr(RAMPA_VAR, "dbio_mgha"), "#bdbdbd"]
  : corPoligonos.modo === "controles"
    ? ["case", ["has", "ndvi_did"], rampaExpr(RAMPA_NDVI, "ndvi_did"), "#bdbdbd"]
    : corGrupo());

// Séries do NDVI (polígono e média dos controles), baixadas uma vez no primeiro clique num polígono com controles
let linhaBase = null;
let baseCache = null;
const carregarLinhaBase = () => (linhaBase ??= fetch(`${DADOS}/baseline_ndvi.json`)
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
  .then((js) => (baseCache = js))
  .catch((erro) => {
    console.warn("Linha de base:", erro);
    linhaBase = null;
    return null;
  }));

// Polígonos: cor do grupo com contorno escuro de perto; de longe, contorno na cor do grupo para os polígonos
// pequenos não sumirem. Com um mapa de fundo ligado, sem preenchimento (o mapa aparece por dentro): a cor escolhida
// (modalidade, variação ou controles) vai no contorno, sobre um halo branco.
const CAMADAS_POLIGONOS = ["refl-preenchimento", "refl-contorno-grupo", "refl-halo", "refl-contorno"];
const aparecer = (max) => ["interpolate", ["linear"], ["zoom"], ZOOM_POLIGONOS - 0.5, 0, ZOOM_POLIGONOS + 0.5, max];
const corGrupo = () => ["match", ["get", "grupo_modalidade"], ...R.grupos.flatMap((g) => [g.id, g.cor]), "#999999"];

function adicionarPoligonos() {
  mapa.addSource("reflorestar", {
    type: "vector", url: `pmtiles://${DADOS}/reflorestar.pmtiles`,
    attribution: "Polígonos: Programa Reflorestar (SEAMA)",
  });
  const base = { source: "reflorestar", "source-layer": "reflorestar", minzoom: ZOOM_POLIGONOS - 0.5 };
  mapa.addLayer({ ...base, id: "refl-preenchimento", type: "fill", paint: { "fill-color": corGrupo() } }, "mun-contorno");
  mapa.addLayer({ ...base, id: "refl-contorno-grupo", type: "line", maxzoom: ZOOM_CONTORNO,
    paint: { "line-color": corGrupo(), "line-width": 1.2 } }, "mun-contorno");
  mapa.addLayer({ ...base, id: "refl-halo", type: "line",
    paint: { "line-color": "#ffffff", "line-width": 2.4, "line-opacity": 0.9 } }, "mun-contorno");
  mapa.addLayer({ ...base, id: "refl-contorno", type: "line", paint: { "line-color": "#191919" } }, "mun-contorno");
  estiloPoligonos();
}

function estiloPoligonos() {
  const so = bio.ligado;
  mapa.setPaintProperty("refl-preenchimento", "fill-color", corPoligono());
  mapa.setPaintProperty("refl-contorno-grupo", "line-color", corPoligono());
  mapa.setPaintProperty("refl-preenchimento", "fill-opacity", so ? 0
    : ["interpolate", ["linear"], ["zoom"], ZOOM_POLIGONOS - 0.5, 0, ZOOM_POLIGONOS + 0.5, 1, ZOOM_CONTORNO - 0.5, 1, ZOOM_CONTORNO, 0.85]);
  mapa.setLayoutProperty("refl-contorno-grupo", "visibility", so ? "none" : "visible");
  mapa.setPaintProperty("refl-contorno-grupo", "line-opacity", aparecer(1));
  mapa.setLayoutProperty("refl-halo", "visibility", so ? "visible" : "none");
  mapa.setPaintProperty("refl-halo", "line-width", ["interpolate", ["linear"], ["zoom"], ZOOM_POLIGONOS, 2.6, 15, 4.2]);
  mapa.setPaintProperty("refl-contorno", "line-color", so ? corPoligono() : "#191919");
  mapa.setPaintProperty("refl-contorno", "line-width", so ? ["interpolate", ["linear"], ["zoom"], ZOOM_POLIGONOS, 1.4, 15, 2.4] : 0.6);
  mapa.setPaintProperty("refl-contorno", "line-opacity", so ? aparecer(1)
    : ["step", ["zoom"], 0, ZOOM_CONTORNO, 0.6]);
}

// Mapa base: OpenStreetMap ou satélite (Sentinel-2 sem nuvens)
class ControleMapaBase {
  onAdd(m) {
    this.div = document.createElement("div");
    this.div.className = "maplibregl-ctrl maplibregl-ctrl-group mapa-base periodo";
    this.div.setAttribute("role", "group");
    this.div.setAttribute("aria-label", "Mapa base");
    this.div.innerHTML = `<button type="button" data-base="osm" aria-pressed="true">Mapa</button>`
      + `<button type="button" data-base="satelite" aria-pressed="false">Satélite</button>`;
    this.div.addEventListener("click", (ev) => {
      const b = ev.target.closest("button");
      if (!b) return;
      for (const x of this.div.querySelectorAll("button")) {
        const ativo = x === b;
        x.setAttribute("aria-pressed", String(ativo));
        m.setLayoutProperty(x.dataset.base, "visibility", ativo ? "visible" : "none");
      }
    });
    return this.div;
  }
  onRemove() { this.div.remove(); }
}

function montarMapa(municipios) {
  mapa = new maplibregl.Map({
    container: "mapa",
    style: {
      version: 8,
      sources: {
        osm: {
          type: "raster", tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"], tileSize: 256, maxzoom: 19,
          attribution: '© colaboradores do <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
        },
        // Sentinel-2 sem nuvens de 2025 (EOX), 10 m: licença CC BY-NC-SA 4.0, uso não comercial com atribuição;
        // acima do z15 o MapLibre amplia os tiles
        satelite: {
          type: "raster", tileSize: 256, maxzoom: 15,
          tiles: ["https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2025_3857/default/g/{z}/{y}/{x}.jpg"],
          attribution: '<a href="https://cloudless.eox.at">EOxCloudless</a> by EOX IT Services GmbH (contém dados modificados do Copernicus Sentinel de 2025)',
        },
      },
      layers: [{ id: "osm", type: "raster", source: "osm", paint: { "raster-saturation": -0.35 } },
        { id: "satelite", type: "raster", source: "satelite", layout: { visibility: "none" } }],
    },
    bounds: R.bbox,
    fitBoundsOptions: { padding: PADDING_ESTADO },
    attributionControl: { compact: true },
  });
  mapa.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), "top-right");
  mapa.addControl(new ControleMapaBase(), "top-left");
  mapa.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");

  mapa.on("load", () => {
    camadaBioAtual = camadaBio();
    mapa.addSource("biomassa", fonteBio());
    mapa.addLayer({
      id: "biomassa", type: "raster", source: "biomassa", layout: { visibility: "none" },
      paint: { "raster-opacity": bio.opacidade, "raster-fade-duration": 0, "raster-resampling": "nearest" },
    });
    mapa.addSource("municipios", { type: "geojson", data: municipios });
    mapa.addLayer({
      id: "mun-preenchimento", type: "fill", source: "municipios",
      paint: {
        "fill-color": ["to-color", ["coalesce", ["feature-state", "cor"], "rgba(0,0,0,0)"]],
        "fill-opacity": ["interpolate", ["linear"], ["zoom"], 7, 0.85, ZOOM_POLIGONOS, 0.3, ZOOM_POLIGONOS + 1.5, 0],
      },
    });
    mapa.addLayer({
      id: "mun-contorno", type: "line", source: "municipios",
      paint: {
        "line-color": "#666666",
        "line-width": ["case",
          ["boolean", ["feature-state", "selecionado"], false], 2.5,
          ["boolean", ["feature-state", "hover"], false], 2, 0.6],
        "line-opacity": 0.85,
      },
    });
    adicionarPoligonos();
    mapaPronto = true;
    for (const id of carLigadas) alternarCar(id, true); // camadas do CAR marcadas antes de o mapa carregar
    atualizar();
  });
  mapa.on("error", (e) => console.error("MapLibre:", e.error?.message ?? e));
  // quando os blocos de uma camada de biomassa recém-criada terminam de chegar, o mapa nem sempre se redesenha sozinho
  mapa.on("sourcedata", (e) => {
    if (e.sourceId === "biomassa" && e.isSourceLoaded) mapa.triggerRepaint();
  });

  let hoverId = null;
  const dica = $("dica");
  mapa.on("mousemove", "mun-preenchimento", (e) => {
    if (mapa.getZoom() >= ZOOM_POLIGONOS) return esconderDica();
    const f = e.features[0];
    if (hoverId !== null && hoverId !== f.id) mapa.setFeatureState({ source: "municipios", id: hoverId }, { hover: false });
    hoverId = f.id;
    mapa.setFeatureState({ source: "municipios", id: hoverId }, { hover: true });
    const v = R.porMun?.get(f.properties.cd_mun);
    dica.innerHTML = `<strong>${esc(f.properties.nm_mun)}</strong><br>${v ? `${ha(v.area)} ha · ${nf0.format(v.n)} polígonos` : "Sem área apoiada na seleção"}`;
    dica.style.left = `${e.point.x + 14}px`;
    dica.style.top = `${e.point.y + 14}px`;
    dica.hidden = false;
    mapa.getCanvas().style.cursor = "pointer";
  });
  const esconderDica = () => {
    if (hoverId !== null) mapa.setFeatureState({ source: "municipios", id: hoverId }, { hover: false });
    hoverId = null;
    dica.hidden = true;
    mapa.getCanvas().style.cursor = "";
  };
  mapa.on("mouseleave", "mun-preenchimento", esconderDica);
  mapa.on("movestart", () => (dica.hidden = true));
  mapa.on("zoomend", desenharLegenda);

  mapa.on("click", async (e) => {
    const pixel = bio.ligado ? consultarBiomassa(e.lngLat) : Promise.resolve(null);
    if (mapa.getZoom() >= ZOOM_POLIGONOS) {
      const feats = consultarPoligonos(e.point);
      const car = consultarCar(e.point);
      if (feats.length === 1 && typeof feats[0].properties.ndvi_did === "number") await carregarLinhaBase();
      const valor = await pixel;
      if (feats.length || car.length || valor !== null) {
        return mostrarPopup(e.lngLat, htmlPixel(valor) + (feats.length ? htmlPoligonos(feats) : "") + htmlCar(car));
      }
    }
    const f = mapa.queryRenderedFeatures(e.point, { layers: ["mun-preenchimento"] })[0];
    const valor = await pixel;
    if (f || valor !== null) mostrarPopup(e.lngLat, htmlPixel(valor) + (f ? htmlMunicipio(f.properties) : ""));
  });
}

function mostrarPopup(lngLat, html) {
  popup?.remove();
  popup = new maplibregl.Popup({ maxWidth: "320px" }).setLngLat(lngLat).setHTML(html).addTo(mapa);
}

// Liga ou desliga uma camada do CAR; a fonte só é criada na primeira vez (não baixa nada antes disso)
function alternarCar(id, ligado) {
  const c = CAR.find((x) => x.id === id);
  if (ligado) carLigadas.add(id);
  else carLigadas.delete(id);
  if (!mapaPronto) return;
  if (ligado && !mapa.getSource(id)) {
    mapa.addSource(id, { type: "vector", url: `pmtiles://${DADOS}/${id}.pmtiles`, attribution: "CAR: SICAR/SFB" });
    const base = { source: id, "source-layer": id, minzoom: ZOOM_CAR };
    if (c.tipo === "area") {
      mapa.addLayer({ ...base, id: `${id}-area`, type: "fill", paint: { "fill-color": c.cor, "fill-opacity": c.opac } }, "refl-preenchimento");
    }
    mapa.addLayer({ ...base, id: `${id}-linha`, type: "line",
      paint: { "line-color": c.cor, "line-width": c.tipo === "linha" ? 0.9 : 0.6, "line-opacity": 0.9 } }, "refl-preenchimento");
  }
  for (const sufixo of ["-area", "-linha"]) {
    if (mapa.getLayer(id + sufixo)) mapa.setLayoutProperty(id + sufixo, "visibility", ligado ? "visible" : "none");
  }
  desenharLegenda();
}

// CAR sob o clique, por camada ligada (o imóvel pelo contorno: o ponto cai dentro do polígono da área)
function consultarCar(pt) {
  if (!carLigadas.size || mapa.getZoom() < ZOOM_CAR) return [];
  const m = 3;
  const caixa = [[pt.x - m, pt.y - m], [pt.x + m, pt.y + m]];
  const saida = [];
  for (const c of CAR) {
    if (!carLigadas.has(c.id)) continue;
    let feats = [];
    if (c.tipo === "area") feats = mapa.queryRenderedFeatures(caixa, { layers: [`${c.id}-area`] });
    else {
      // imóvel: sem preenchimento desenhado; procura a feição que contém o ponto entre as carregadas no tile
      const p = mapa.unproject([pt.x, pt.y]);
      feats = mapa.querySourceFeatures(c.id, { sourceLayer: c.id })
        .filter((f) => contemPonto(f.geometry, [p.lng, p.lat]));
    }
    const vistos = new Map();
    for (const f of feats) {
      const k = `${f.properties.cod_imovel}|${f.properties.cod_tema ?? ""}|${f.properties.num_area}`;
      if (!vistos.has(k)) vistos.set(k, f);
    }
    for (const f of [...vistos.values()].slice(0, 2)) saida.push({ camada: c, p: f.properties });
  }
  return saida;
}

function contemPonto(geom, [x, y]) {
  const anel = (r) => {
    let dentro = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i], [xj, yj] = r[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) dentro = !dentro;
    }
    return dentro;
  };
  const poligono = (pol) => anel(pol[0]) && !pol.slice(1).some(anel);
  if (geom.type === "Polygon") return poligono(geom.coordinates);
  if (geom.type === "MultiPolygon") return geom.coordinates.some(poligono);
  return false;
}

const TIPO_IMOVEL = { IRU: "imóvel rural", AST: "assentamento", PCT: "povos e comunidades tradicionais" };
function htmlCar(itens) {
  if (!itens.length) return "";
  return `<div class="popup car-popup">${itens.map(({ camada: c, p }) => {
    const titulo = c.id === "car_reserva_legal"
      ? (p.cod_tema === "ARL_AVERBADA" ? "Reserva legal averbada" : "Reserva legal proposta")
      : c.id === "car_imoveis" ? "Imóvel rural" : c.rotulo.replace(" (total declarada)", "");
    const extra = c.id === "car_imoveis"
      ? `<dt>Tipo</dt><dd>${esc(TIPO_IMOVEL[p.ind_tipo] ?? p.ind_tipo)}</dd>
         <dt>Módulos fiscais</dt><dd>${nf1.format(p.mod_fiscal ?? 0)}</dd>` : "";
    return `<div class="popup-item"><div class="popup-titulo"><span class="amostra" style="background:${c.cor}"></span>CAR: ${esc(titulo)}</div>
      <dl><dt>Área declarada</dt><dd>${ha(p.num_area ?? 0)} ha</dd>${extra}
      <dt>Situação</dt><dd>${esc(p.des_condic)}</dd>
      <dt>Imóvel</dt><dd class="codigo">${esc(p.cod_imovel)}</dd></dl></div>`;
  }).join("")}<p class="nota">Dados autodeclarados no CAR (SICAR, carga de 14/12/2026); a maioria aguarda análise.</p></div>`;
}

// Polígonos sob o clique (até 5, sem repetir o polígono que os tiles cortaram em pedaços)
function consultarPoligonos(pt) {
  if (nadaSelecionado()) return [];
  const m = 4;
  const feats = mapa.queryRenderedFeatures([[pt.x - m, pt.y - m], [pt.x + m, pt.y + m]], { layers: ["refl-preenchimento"] });
  const vistos = new Map();
  for (const f of feats) if (!vistos.has(f.properties.cod_feicao)) vistos.set(f.properties.cod_feicao, f);
  return [...vistos.values()].slice(0, 5);
}

// Valor do pixel de 30 m da camada de biomassa ligada, lido do COG (o navegador baixa só o bloco do pixel).
// Em algumas redes a conexão com o repositório de dados cai no meio (IPv6): até 3 tentativas.
const cogs = new Map();
function imagemCog(nome) {
  if (!cogs.has(nome)) {
    const p = fromUrl(`${COGS}/${nome}.tif`).then((t) => t.getImage());
    p.catch(() => cogs.delete(nome));
    cogs.set(nome, p);
  }
  return cogs.get(nome);
}

async function lerPixel({ lng, lat }) {
  const img = await imagemCog(cogBio());
  const [x, y] = proj4("EPSG:4326", UTM24S, [lng, lat]);
  const [ox, oy] = img.getOrigin();
  const [rx, ry] = img.getResolution();
  const col = Math.floor((x - ox) / rx);
  const lin = Math.floor((y - oy) / ry);
  if (col < 0 || lin < 0 || col >= img.getWidth() || lin >= img.getHeight()) return "sem";
  const L = ehExtra() ? LEG[chaveExtra()] : null;
  const banda = L ? (L.banda ?? 0) : bio.variavel === "solo" ? SOLO_ANOS.indexOf(anoSolo()) : 0; // solo: uma banda por ano
  const [v] = await img.readRasters({ window: [col, lin, col + 1, lin + 1], samples: [banda], interleave: true });
  if (L && v === L.nodata) return "sem";
  return Number.isFinite(v) ? v : "sem";
}

async function consultarBiomassa(ponto) {
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    try {
      return await lerPixel(ponto);
    } catch (erro) {
      console.warn(`Biomassa (tentativa ${tentativa}/3):`, erro);
      await new Promise((r) => setTimeout(r, 400 * tentativa));
    }
  }
  return null;
}

const sinal = (v) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${nf1.format(Math.abs(v))}`;

function htmlPixel(v) {
  if (v === null) return "";
  const caixa = (titulo, nota) => `<div class="popup popup-pixel"><div class="popup-titulo">${titulo}</div><p class="nota">${nota}</p></div>`;
  if (ehExtra()) {
    const L = LEG[chaveExtra()];
    if (v === "sem") return caixa("", "Fora da área avaliada (fora do ES ou dos imóveis do CAR, ou área excluída).");
    if (L.tipo === "categorias") return caixa(`${L.titulo}: ${esc(L.categorias.find((c) => c.v === v)?.nome ?? `classe ${v}`)}`, L.nota);
    const x = v * (L.escala ?? 1);
    const fmt = L.escala && L.escala < 1 ? nf1.format(x) : nf0.format(x);
    const alto = L.limiar == null ? "" : x >= L.limiar ? " (potencial alto)" : ` (alto a partir de ${L.limiar})`;
    return caixa(`${L.titulo}: ${fmt}${L.unid === "(0–100)" ? "" : ` ${L.unid}`}${alto}`, L.nota);
  }
  if (v === "sem") {
    return caixa("", bio.variavel === "solo" ? "Sem estimativa de carbono do solo neste ponto."
      : "Sem estimativa de biomassa neste ponto (área urbana, água, mineração ou afloramento).");
  }
  if (bio.variavel === "solo") {
    return caixa(`Carbono no solo ${anoSolo()}: ${nf1.format(v)} t C/ha`,
      "0–30 cm, MapBiomas Solo (coleção 3), pixel de 30 m. Estimativa modelada a partir do solo, do clima e do uso da terra; não é medição.");
  }
  if (bio.modo === "ano") {
    const c = v * FATOR_C;
    return bio.variavel === "carbono"
      ? caixa(`Carbono acima do solo ${bio.ano}: ${nf1.format(c)} t C/ha`,
        `≈ ${nf1.format(c * FATOR_CO2)} t CO₂eq/ha · biomassa de ${nf1.format(v)} Mg/ha · pixel de 30 m · erro típico de ±12 t C/ha`)
      : caixa(`Biomassa ${bio.ano}: ${nf1.format(v)} Mg/ha`,
        `Pixel de 30 m · ≈ ${nf1.format(v * FATOR_C)} t de carbono por hectare · erro típico de ±25 Mg/ha`);
  }
  const ruido = v >= RUIDO_TEND[0] && v <= RUIDO_TEND[1];
  const f = VARIAVEIS[bio.variavel];
  return caixa(`Tendência 2016–2025: ${sinal(v * f.fator)} ${f.unid} por ano`,
    ruido ? "Dentro da faixa de ruído de um pixel isolado." : "Pixel de 30 m; compare com a vizinhança antes de concluir.");
}

// Série anual da biomassa média do polígono (A-9), com o ano do edital marcado
function graficoSerie(p) {
  const pts = BIO_ANOS.map((a) => [a, p[`b${a}`]]).filter(([, v]) => typeof v === "number" && Number.isFinite(v));
  if (pts.length < 2) return "";
  const L = 240, A = 64, m = { e: 26, d: 6, s: 6, i: 16 };
  const vs = pts.map(([, v]) => v);
  const lo = Math.floor(Math.min(0, ...vs) / 10) * 10, hi = Math.max(10, Math.ceil(Math.max(...vs) / 10) * 10);
  const x = (a) => m.e + ((a - BIO_ANOS[0]) / (BIO_ANOS.length - 1)) * (L - m.e - m.d);
  const y = (v) => m.s + (1 - (v - lo) / (hi - lo)) * (A - m.s - m.i);
  const ed = Number(p.coorte);
  const marca = ed >= BIO_ANOS[0] && ed <= BIO_ANOS[BIO_ANOS.length - 1]
    ? `<line x1="${x(ed)}" x2="${x(ed)}" y1="${m.s}" y2="${A - m.i}" stroke="#9c9c9c" stroke-dasharray="3 2"/>
       <text x="${x(ed) + 3}" y="${m.s + 8}" class="serie-rotulo">edital</text>` : "";
  return `<svg class="serie" viewBox="0 0 ${L} ${A}" role="img" aria-label="Biomassa média do polígono de 2016 a 2025">
    <text x="${m.e - 4}" y="${y(hi) + 4}" text-anchor="end" class="serie-rotulo">${hi}</text>
    <text x="${m.e - 4}" y="${y(lo)}" text-anchor="end" class="serie-rotulo">${lo}</text>
    <line x1="${m.e}" x2="${L - m.d}" y1="${y(lo)}" y2="${y(lo)}" stroke="#e6e6e6"/>${marca}
    <polyline fill="none" stroke="#2a9d4a" stroke-width="2" points="${pts.map(([a, v]) => `${x(a)},${y(v)}`).join(" ")}"/>
    <text x="${m.e}" y="${A - 3}" class="serie-rotulo">2016</text>
    <text x="${L - m.d}" y="${A - 3}" text-anchor="end" class="serie-rotulo">2025</text></svg>`;
}

function htmlSerie(p) {
  if (typeof p.dbio_mgha !== "number") {
    return `<p class="nota">Sem série de biomassa: polígono pequeno demais para o mapa de 30 m.</p>`;
  }
  return `<div class="serie-caixa"><div class="serie-titulo">Biomassa média do polígono (Mg/ha)</div>${graficoSerie(p)}
    <p class="nota">${p.ano_pre_v2} → 2025: ${nf1.format(p.bio_pre_mgha)} → ${nf1.format(p.bio_pos_mgha)} Mg/ha
    (${sinal(p.dbio_mgha)}; ≈ ${sinal(p.dco2_tha)} t CO₂eq/ha). Variação do mapa, não efeito do programa: para isso o
    projeto compara com áreas-controle.</p></div>`;
}

// NDVI anual do polígono e da média dos seus controles (2005–2025), com o edital marcado
function htmlControles(p) {
  if (typeof p.ndvi_did !== "number") return "";
  const reg = baseCache?.p?.[p.cod_feicao];
  const grafico = reg ? (() => {
    const [ed, n, t, c] = reg;
    const anos = baseCache.anos;
    const L = 240, A = 70, m = { e: 28, d: 6, s: 6, i: 16 };
    const vs = [...t, ...c].filter((v) => v !== null);
    const lo = Math.floor(Math.min(...vs) * 10) / 10, hi = Math.ceil(Math.max(...vs) * 10) / 10;
    const x = (k) => m.e + (k / (anos.length - 1)) * (L - m.e - m.d);
    const y = (v) => m.s + (1 - (v - lo) / (hi - lo || 1)) * (A - m.s - m.i);
    const linha = (s, cor, w) => `<polyline fill="none" stroke="${cor}" stroke-width="${w}" points="${s
      .map((v, k) => (v === null ? null : `${x(k)},${y(v)}`)).filter(Boolean).join(" ")}"/>`;
    const k = anos.indexOf(ed);
    return `<svg class="serie" viewBox="0 0 ${L} ${A}" role="img" aria-label="NDVI do polígono e dos controles de ${anos[0]} a ${anos[anos.length - 1]}">
      <text x="${m.e - 4}" y="${y(hi) + 4}" text-anchor="end" class="serie-rotulo">${nf1.format(hi)}</text>
      <text x="${m.e - 4}" y="${y(lo)}" text-anchor="end" class="serie-rotulo">${nf1.format(lo)}</text>
      ${k >= 0 ? `<line x1="${x(k)}" x2="${x(k)}" y1="${m.s}" y2="${A - m.i}" stroke="#9c9c9c" stroke-dasharray="3 2"/>
        <text x="${x(k) + 3}" y="${m.s + 8}" class="serie-rotulo">edital</text>` : ""}
      ${linha(c, "#9c9c9c", 1.5)}${linha(t, "#257de0", 2)}
      <text x="${m.e}" y="${A - 3}" class="serie-rotulo">${anos[0]}</text>
      <text x="${L - m.d}" y="${A - 3}" text-anchor="end" class="serie-rotulo">${anos[anos.length - 1]}</text></svg>
      <p class="nota"><span style="color:#257de0">━</span> este polígono · <span style="color:#9c9c9c">━</span> média de ${n} áreas
      parecidas a até 10 km, fora do programa</p>`;
  })() : "";
  const aviso = PLACEBO_ACOMPANHA.has(p.modalidade)
    ? "Nesta modalidade, áreas que ainda não tinham entrado no programa mostraram diferença parecida: parte dela vem da escolha das áreas."
    : "Diferença de um polígono só varia muito; o efeito do programa é estimado na média de todos.";
  return `<div class="serie-caixa"><div class="serie-titulo">NDVI comparado com áreas-controle</div>${grafico}
    <p class="nota">Diferença em diferenças: ${sinal3(p.ndvi_did)} de NDVI (depois do edital em relação aos 10 anos antes).
    ${aviso}</p></div>`;
}
const sinal3 = (v) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 3, maximumFractionDigits: 3 }).format(Math.abs(v))}`;

function htmlPoligonos(feats) {
  return `<div class="popup">${feats.map(({ properties: p }) => `
    <div class="popup-item">
      <div class="popup-titulo"><span class="amostra" style="background:${R.grupo[p.grupo_modalidade]?.cor ?? "#999"}"></span>${esc(p.modalidade_rotulo)}</div>
      <dl>
        <dt>Grupo</dt><dd>${esc(p.grupo_modalidade_rotulo)}</dd>
        <dt>Edital</dt><dd>${esc(p.edital)}</dd>
        <dt>Situação</dt><dd>${esc(p.status)}</dd>
        <dt>Área</dt><dd>${nf1.format(p.area_ha)} ha</dd>
        <dt>Município</dt><dd>${esc(p.nm_mun)}</dd>
        <dt>Código</dt><dd class="codigo">${esc(p.cod_feicao)}</dd>
      </dl>${feats.length !== 1 ? "" : corPoligonos.modo === "controles" ? htmlControles(p) + htmlSerie(p) : htmlSerie(p) + htmlControles(p)}
    </div>`).join("")}</div>`;
}

function htmlMunicipio(props) {
  const v = R.porMun.get(props.cd_mun);
  if (!v) return `<div class="popup"><div class="popup-titulo">${esc(props.nm_mun)}</div><p>Sem área apoiada na seleção atual.</p></div>`;
  const pct = (100 * v.area) / props.area_mun_ha;
  const linhas = R.grupos.map((g) => `<dt><span class="amostra" style="background:${g.cor}"></span>${esc(g.rotulo)}</dt>
    <dd>${ha(v.grupos[g.id] ?? 0)} ha</dd>`).join("");
  return `<div class="popup"><div class="popup-titulo">${esc(props.nm_mun)}</div>
    <dl><dt>Área apoiada</dt><dd>${ha(v.area)} ha (${nf1.format(pct)}% do município)</dd>
    <dt>Polígonos</dt><dd>${nf0.format(v.n)}</dd>${linhas}</dl>
    ${mapa.getZoom() < ZOOM_POLIGONOS ? '<p class="nota">Aproxime o mapa para ver os polígonos.</p>' : ""}${linkPotencial(props)}</div>`;
}

function linkPotencial(props) {
  const d = POT?.municipios[props.cd_mun];
  if (!d) return "";
  return `<p class="nota">Potencial para o Reflorestar: ${ha(d.cenario_ha)} ha no cenário.
    <button class="link" data-ver-mun="${esc(props.cd_mun)}">Ver no painel</button></p>`;
}

// ---------------------------------------------------------------------------- potencial por município
let POT = null;
let carregandoPot = null;
function desenharPotencial() {
  const caixa = $("potencial");
  if (!POT) {
    caixa.innerHTML = '<p class="nota">Carregando…</p>';
    carregandoPot ??= fetch(`${DADOS}/municipios_potencial.json`).then((r) => r.json())
      .then((j) => { POT = j; desenharPotencial(); })
      .catch(() => { caixa.innerHTML = '<p class="nota">Não foi possível carregar o potencial.</p>'; });
    return;
  }
  const d = estado.municipio ? POT.municipios[estado.municipio] : POT.estado;
  if (!d) {
    caixa.innerHTML = '<p class="nota">Sem imóveis do CAR avaliados neste município.</p>';
    return;
  }
  const linhas = POT.modalidades.map(({ id, rotulo }) => {
    const m = d.mod[id];
    const cor = R.grupo[R.grupoDe[id]]?.cor ?? "#999999";
    return `<tr><th scope="row" title="${esc(rotulo)}"><span class="amostra" style="background:${cor}"></span>${esc(CURTO[id] ?? rotulo)}</th>
      <td>${ha(m.alto_ha)}</td><td>${nf0.format(m.imoveis)}</td><td>${ha(m.cenario_ha)}</td><td>${ha(m.contratado_ha)}</td></tr>`;
  }).join("");
  const pastagem = d.pastagem_degradada_alto_ha == null ? ""
    : `<dt>Pastagem degradada com potencial alto</dt><dd>${ha(d.pastagem_degradada_alto_ha)} ha</dd>`;
  caixa.innerHTML = `
    <p class="pot-titulo">${esc(d.nm)}${d.ciclo2025 ? '<span class="selo">área do ciclo 2025</span>' : ""}</p>
    <div class="cartoes">
      <div class="cartao"><span class="valor">${nf0.format(d.imoveis_elegiveis)}</span><span class="rotulo">imóveis elegíveis, de ${nf0.format(d.imoveis)}</span></div>
      <div class="cartao"><span class="valor">${ha(d.cenario_ha)}</span><span class="rotulo">hectares no cenário</span></div>
      <div class="cartao"><span class="valor">${reais(d.psa_cenario)}</span><span class="rotulo">PSA no cenário (teto)</span></div>
    </div>
    <table class="tabela-pot">
      <thead><tr><th>Modalidade</th><th title="Hectares com potencial alto que cabem nas regras; as modalidades são alternativas para a mesma área e não se somam">Elegível</th>
        <th title="Imóveis com pelo menos 0,5 ha de potencial alto e elegível">Imóveis</th>
        <th title="Hectares: cada mancha de uso do imóvel com só a modalidade mais indicada; soma-se">Cenário</th>
        <th title="Hectares em polígonos do Reflorestar, todos os editais, menos os rescindidos">Contratado</th></tr></thead>
      <tbody>${linhas}</tbody>
    </table>
    <p class="nota">Elegível, cenário e contratado em hectares. Passe o mouse nos títulos para ver o que cada coluna mede.</p>
    <dl class="pot-extra">
      <dt>APP a recompor com potencial alto</dt><dd>${ha(d.app_rec_alto_ha)} de ${ha(d.app_rec_ha)} ha</dd>
      <dt>Floresta de ${POT.ano_uso_alternativo} convertida em uso (não elegível)</dt><dd>${ha(d.supressao_ha)} ha</dd>
      ${pastagem}
    </dl>
    <details class="pot-notas"><summary>Como ler estes números</summary><ul>
      ${POT.avisos.map((a) => `<li>${esc(a)}</li>`).join("")}
    </ul></details>`;
}

function enquadrarMunicipio() {
  if (!mapaPronto) return;
  for (const f of R.municipiosGeo.features) mapa.setFeatureState({ source: "municipios", id: f.id }, { selecionado: false });
  if (!estado.municipio) return mapa.fitBounds(R.bbox, { padding: PADDING_ESTADO });
  const f = R.municipiosGeo.features[R.idMun[estado.municipio]];
  mapa.setFeatureState({ source: "municipios", id: f.id }, { selecionado: true });
  const b = new maplibregl.LngLatBounds();
  const visitar = (c) => (typeof c[0] === "number" ? b.extend(c) : c.forEach(visitar));
  visitar(f.geometry.coordinates);
  mapa.fitBounds(b, { padding: 40 });
}

// ---------------------------------------------------------------------------- atualização
function atualizar() {
  sincronizarCaixas();
  const i = R.i;
  const ls = linhasFiltradas();
  const porMod = new Map();
  const porMun = new Map();
  let n = 0;
  let area = 0;
  for (const l of ls) {
    n += l[i.n];
    area += l[i.area_ha];
    const m = porMod.get(l[i.modalidade]) ?? { n: 0, area: 0 };
    m.n += l[i.n];
    m.area += l[i.area_ha];
    porMod.set(l[i.modalidade], m);
    const g = R.grupoDe[l[i.modalidade]];
    const u = porMun.get(l[i.cd_mun]) ?? { n: 0, area: 0, grupos: {} };
    u.n += l[i.n];
    u.area += l[i.area_ha];
    u.grupos[g] = (u.grupos[g] ?? 0) + l[i.area_ha];
    porMun.set(l[i.cd_mun], u);
  }
  R.porMun = porMun;
  desenharPotencial();

  $("cartoes").innerHTML = `
    <div class="cartao"><span class="valor">${nf0.format(n)}</span><span class="rotulo">polígonos</span></div>
    <div class="cartao"><span class="valor">${ha(area)}</span><span class="rotulo">hectares</span></div>
    <div class="cartao"><span class="valor">${nf0.format(porMun.size)}</span><span class="rotulo">municípios</span></div>`;

  const max = Math.max(1, ...[...porMod.values()].map((v) => v.area));
  $("barras").innerHTML = R.modalidades.map((m) => {
    const v = porMod.get(m.id) ?? { n: 0, area: 0 };
    const cor = R.grupo[m.grupo].cor;
    return `<div class="barra" role="row" title="${esc(m.rotulo)}: ${ha(v.area)} ha em ${nf0.format(v.n)} polígonos">
      <span class="barra-rotulo" role="cell">${esc(m.rotulo)}</span>
      <span class="barra-trilho" role="cell"><span class="barra-valor" style="width:${(100 * v.area) / max}%;background:${cor}"></span></span>
      <span class="barra-numero" role="cell">${ha(v.area)}</span>
    </div>`;
  }).join("");

  // Mapa por município: quantis da área apoiada na seleção atual
  const valores = [...porMun.values()].map((v) => v.area).filter((v) => v > 0).sort((a, b) => a - b);
  const rampa = R.rampa_sequencial;
  classes = [];
  if (valores.length) {
    for (let k = 1; k < rampa.length; k++) classes.push(valores[Math.floor((k * valores.length) / rampa.length)]);
    classes = [...new Set(classes)].filter((c) => c > valores[0]);
  }
  const corDe = (v) => rampa[Math.min(rampa.length - 1, classes.filter((c) => v >= c).length + (rampa.length - 1 - classes.length))];
  if (mapaPronto) {
    for (const f of R.municipiosGeo.features) {
      const v = porMun.get(f.properties.cd_mun);
      mapa.setFeatureState({ source: "municipios", id: f.id }, { cor: v && v.area > 0 ? corDe(v.area) : null });
    }
    const filtro = filtroPoligonos();
    for (const id of CAMADAS_POLIGONOS) if (mapa.getLayer(id)) mapa.setFilter(id, filtro);
  }
  R.valoresMun = valores;
  R.corDe = corDe;
  desenharLegenda();
  desenharDownloads();
}

function desenharLegenda() {
  if (!R) return;
  const zoom = mapa?.getZoom() ?? 0;
  const rampa = R.rampa_sequencial;
  let faixas = "";
  if (R.valoresMun?.length) {
    const lims = [R.valoresMun[0], ...classes, R.valoresMun[R.valoresMun.length - 1]];
    const usadas = rampa.slice(rampa.length - 1 - classes.length);
    faixas = usadas.map((cor, k) => `<li><span class="amostra" style="background:${cor}"></span>${ha(lims[k])} – ${ha(lims[k + 1])}</li>`).join("");
  }
  const blocoMun = `<div class="legenda-bloco ${zoom >= ZOOM_POLIGONOS + 1 ? "apagado" : ""}">
    <h4>Área apoiada por município (ha)</h4>
    <ul>${faixas}<li><span class="amostra vazia"></span>Sem área apoiada</li></ul></div>`;
  const apagado = zoom < ZOOM_POLIGONOS ? "apagado" : "";
  const titulo = `Polígonos${zoom < ZOOM_POLIGONOS ? " (aproxime o mapa)" : ""}`;
  let blocoPol;
  const notaFundo = bio.ligado ? `<p class="nota">Com um mapa de fundo ligado, a cor vai no contorno, e o mapa aparece por dentro.</p>` : "";
  if (corPoligonos.modo === "controles") {
    blocoPol = `<div class="legenda-bloco ${apagado}"><h4>${titulo}: NDVI em relação às áreas-controle</h4>
      ${barra(RAMPA_NDVI, [-0.1, -0.05, 0, 0.05, 0.1], (m) => (m === 0 ? "0" : `${m > 0 ? "+" : "−"}${new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2 }).format(Math.abs(m))}`))}
      <div class="extremos"><span>abaixo dos controles</span><span>acima</span></div>
      <ul><li><span class="amostra" style="background:#bdbdbd"></span>Fora da análise (editais antes de 2018 ou sem controle)</li></ul>
      <p class="nota">Diferença em diferenças do NDVI, polígono a polígono (faixa clara: ±0,025, desprezível). Clique para ver a série.</p>${notaFundo}</div>`;
  } else if (corPoligonos.modo === "variacao") {
    blocoPol = `<div class="legenda-bloco ${apagado}"><h4>${titulo}: variação da biomassa até 2025 (Mg/ha)</h4>
      ${barra(RAMPA_VAR, [-20, -10, 0, 10, 20], (m) => (m === 20 ? "+20+" : m === -20 ? "−20−" : sinalInt(m)))}
      <div class="extremos"><span>perda</span><span>ganho</span></div>
      <ul><li><span class="amostra" style="background:#bdbdbd"></span>Sem série (polígono pequeno)</li></ul>
      <p class="nota">Do ano anterior ao edital até 2025. Variação do mapa, não efeito do programa.</p>${notaFundo}</div>`;
  } else {
    blocoPol = `<div class="legenda-bloco ${apagado}"><h4>${titulo}</h4>
      <ul>${R.grupos.map((g) => `<li><span class="amostra ${bio.ligado ? "vazia" : "contorno"}" style="${bio.ligado
        ? `box-shadow:inset 0 0 0 3px ${g.cor}` : `background:${g.cor}`}"></span>${esc(g.rotulo)}</li>`).join("")}</ul>${notaFundo}</div>`;
  }
  const blocoCar = carLigadas.size ? `<div class="legenda-bloco ${zoom < ZOOM_CAR ? "apagado" : ""}">
    <h4>CAR${zoom < ZOOM_CAR ? " (aproxime o mapa)" : ""}</h4>
    <ul>${CAR.filter((c) => carLigadas.has(c.id)).map((c) => `<li><span class="amostra ${c.tipo === "linha" ? "vazia" : ""}"
      style="${c.tipo === "linha" ? `box-shadow:inset 0 0 0 2px ${c.cor}` : `background:${c.cor};opacity:${Math.min(1, c.opac * 2.5)}`}"></span>${esc(c.rotulo)}</li>`).join("")}</ul></div>` : "";
  $("legenda").innerHTML = (bio.ligado ? blocoBiomassa() : blocoMun) + blocoPol + blocoCar;
}

const sinalInt = (m) => `${m > 0 ? "+" : m < 0 ? "−" : ""}${Math.abs(m)}`;
// Barra de cores com marcas: rampa [[valor, cor]], marcas nos valores da rampa, rótulo de cada marca
function barra(rampa, marcas, rotulo) {
  const a = rampa[0][0], b = rampa[rampa.length - 1][0];
  const pos = (v) => (100 * (v - a)) / (b - a);
  return `<div class="gradiente" style="background:${gradiente(rampa)}"></div>
    <div class="marcas">${marcas.map((m) => `<span style="left:${pos(m)}%">${rotulo(m)}</span>`).join("")}</div>`;
}

function gradiente(rampa) {
  const [a, b] = [rampa[0][0], rampa[rampa.length - 1][0]];
  return `linear-gradient(to right, ${rampa.map(([v, c]) => `${c} ${((100 * (v - a)) / (b - a)).toFixed(1)}%`).join(", ")})`;
}

function blocoBiomassa() {
  if (ehExtra()) {
    const L = LEG[chaveExtra()];
    const corpo = L.tipo === "categorias"
      ? `<ul class="legenda-cat">${L.categorias.map((c) => `<li><span class="amostra" style="background:${c.cor}"></span>${esc(c.nome)}</li>`).join("")}</ul>`
      : barra(L.rampa, L.marcas, (m) => nf0.format(m)) + (L.limiar == null ? "" : `<p class="nota">Potencial alto a partir de ${L.limiar}.</p>`);
    return `<div class="legenda-bloco"><h4>${esc(L.titulo)}${L.unid && L.unid !== "(0–100)" ? ` (${esc(L.unid)})` : ""}</h4>${corpo}
      <p class="nota">${esc(L.nota)}</p></div>`;
  }
  const f = VARIAVEIS[bio.variavel];
  if (bio.variavel === "solo") {
    return `<div class="legenda-bloco"><h4>${f.nome} ${anoSolo()} (t C/ha)</h4>
      ${barra(RAMPA_SOLO, [30, 50, 70, 90, 110], (m) => (m === 110 ? "110+" : m === 30 ? "≤30" : m))}
      <p class="nota">MapBiomas Solo, coleção 3, pixel de 30 m. Estimativa modelada; muda pouco de um ano para outro.</p></div>`;
  }
  // carbono acima do solo: os mesmos tiles da biomassa, com as marcas convertidas (× 0,47)
  const conv = (m) => (f.fator === 1 ? m : Math.round(m * f.fator * 10) / 10);
  if (bio.modo === "ano") {
    return `<div class="legenda-bloco"><h4>${f.nome} ${bio.ano} (${f.unid})</h4>
      ${barra(RAMPA_BIO, [0, 25, 50, 75, 100, 125], (m) => `${nf0.format(conv(m))}${m === 125 ? "+" : ""}`)}
      <p class="nota">Modelo v2, pixel de 30 m.${f.fator === 1 ? "" : " Carbono = 0,47 × biomassa; CO₂eq = 3,67 × carbono."} Sem cor: sem estimativa.</p></div>`;
  }
  const ruido = RUIDO_TEND.map((v) => sinal(v * f.fator)).join(" a ");
  return `<div class="legenda-bloco"><h4>Tendência 2016–2025 (${f.unid} por ano)</h4>
    ${barra(RAMPA_TEND, [-4, -2, 0, 2, 4], (m) => (f.fator === 1 ? sinalInt(m) : sinal(m * f.fator)))}
    <div class="extremos"><span>perda</span><span>ganho</span></div>
    <p class="nota">Faixa clara (${ruido}): ruído num pixel isolado.</p></div>`;
}

// Recria a fonte da biomassa a cada troca de camada (ano ou tendência), em vez de setTiles: assim não sobra
// nenhum bloco da camada anterior na tela enquanto os novos chegam.
let camadaBioAtual = "";
function recriarBiomassa() {
  if (camadaBioAtual === camadaBio()) return;
  camadaBioAtual = camadaBio();
  if (mapa.getLayer("biomassa")) mapa.removeLayer("biomassa");
  if (mapa.getSource("biomassa")) mapa.removeSource("biomassa");
  mapa.addSource("biomassa", fonteBio());
  mapa.addLayer({
    id: "biomassa", type: "raster", source: "biomassa", layout: { visibility: bio.ligado ? "visible" : "none" },
    paint: { "raster-opacity": bio.opacidade, "raster-fade-duration": 0, "raster-resampling": "nearest" },
  }, "mun-preenchimento");
}

function atualizarBiomassa() {
  if (!mapaPronto) return;
  if (bio.ligado) recriarBiomassa();
  mapa.setLayoutProperty("biomassa", "visibility", bio.ligado ? "visible" : "none");
  mapa.setPaintProperty("biomassa", "raster-opacity", bio.opacidade);
  // com a biomassa ligada, o mapa por município sai de cena e os polígonos ficam só com o contorno
  mapa.setPaintProperty("mun-preenchimento", "fill-opacity", bio.ligado ? 0
    : ["interpolate", ["linear"], ["zoom"], 7, 0.85, ZOOM_POLIGONOS, 0.3, ZOOM_POLIGONOS + 1.5, 0]);
  estiloPoligonos();
  mapa.triggerRepaint();
  desenharLegenda();
  desenharDownloads();
}

// Downloads: os filtrados são montados no navegador a partir do GeoJSON completo (baixado uma vez, ~20 MB)
let poligonosGeo = null;
const carregarPoligonos = () => (poligonosGeo ??= fetch(`${DADOS}/reflorestar_poligonos.geojson`)
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
  .catch((erro) => {
    poligonosGeo = null;
    throw erro;
  }));

function salvar(conteudo, nome, tipo) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  a.download = nome;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const campoCsv = (v) => (v === null || v === undefined ? "" : /[",\n;]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

async function baixarFiltrado(formato, botao) {
  const texto = botao.textContent;
  botao.disabled = true;
  botao.textContent = "Preparando…";
  try {
    const geo = await carregarPoligonos();
    const feats = geo.features.filter((f) => passaFiltro(f.properties));
    if (formato === "csv") {
      const linhas = feats.map((f) => CAMPOS_CSV.map((c) => campoCsv(f.properties[c])).join(","));
      salvar(`\uFEFF${[CAMPOS_CSV.join(","), ...linhas].join("\n")}`, "reflorestar_filtrado.csv", "text/csv;charset=utf-8");
    } else {
      salvar(JSON.stringify({ type: "FeatureCollection", features: feats }), "reflorestar_filtrado.geojson", "application/geo+json");
    }
  } catch (erro) {
    console.error("Download:", erro);
    alert("Não foi possível preparar o arquivo. Tente de novo.");
  } finally {
    botao.disabled = false;
    botao.textContent = texto;
  }
}

function desenharDownloads() {
  const vazio = nadaSelecionado();
  const link = (href, rotulo, desc) => `<li><a href="${href}" download>${rotulo}</a> <span class="nota">${desc}</span></li>`;
  const botao = (formato, rotulo, desc) => vazio
    ? `<li><span class="desativado">${rotulo}</span> <span class="nota">${desc}</span></li>`
    : `<li><button type="button" class="link" data-baixar="${formato}">${rotulo}</button> <span class="nota">${desc}</span></li>`;
  const L = ehExtra() && LEG ? LEG[chaveExtra()] : null;
  $("downloads").innerHTML = [
    botao("csv", "Tabela filtrada (CSV)", "atributos, sem geometria"),
    botao("geojson", "Polígonos filtrados (GeoJSON)", "WGS 84"),
    link(`${DADOS}/downloads/reflorestar_webgis.gpkg`, "Base completa (GeoPackage)", "polígonos e resumo por município"),
    L ? link(`${COGS}/${L.cog}.tif`, `${esc(L.cog === "relevo" ? "Relevo: elevação e declividade" : L.titulo)} (GeoTIFF)`,
      L.cog === "relevo" ? "COG, 2 bandas: m e décimos de grau" : "COG, 30 m, SIRGAS 2000 / UTM 24S")
      : bio.variavel === "solo"
      ? link(`${COGS}/${SOLO_COG}.tif`, "Carbono no solo 2016–2024 (GeoTIFF)", "COG, t C/ha, uma banda por ano, ~400 MB")
      : link(`${COGS}/${camadaBio()}.tif`, bio.modo === "ano" ? `Mapa de biomassa ${bio.ano} (GeoTIFF)` : "Mapa de tendência 2016–2025 (GeoTIFF)",
        `COG, Mg/ha${bio.variavel === "carbono" ? " (carbono = 0,47 × biomassa)" : ""}, ~230 MB`),
    link(`${DADOS}/downloads/LEIAME.txt`, "Descrição dos campos (LEIAME)", "e como citar"),
  ].join("");
}

// ---------------------------------------------------------------------------- interface
function ligarInterface() {
  const sobre = $("sobre");
  $("abrir-sobre").addEventListener("click", () => sobre.showModal());
  $("bio-saiba-mais").addEventListener("click", () => {
    sobre.showModal();
    $("sobre-biomassa").scrollIntoView({ block: "start" });
  });
  $("downloads").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-baixar]");
    if (b) baixarFiltrado(b.dataset.baixar, b);
  });
  $("pot-saiba-mais").addEventListener("click", () => {
    sobre.showModal();
    $("sobre-potencial").scrollIntoView({ block: "start" });
  });
  document.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-ver-mun]");
    if (!b) return;
    estado.municipio = b.dataset.verMun;
    $("municipio").value = estado.municipio;
    popup?.remove();
    enquadrarMunicipio();
    atualizar();
    $("t-potencial").scrollIntoView({ block: "start", behavior: "smooth" });
  });
  $("bio-anos").innerHTML = BIO_ANOS.map((a) => `<option value="${a}"></option>`).join("");
  // camada raster: nenhuma, biomassa, carbono acima do solo ou carbono do solo (uma por vez)
  const ajustarAno = () => {
    const anos = bio.variavel === "solo" ? SOLO_ANOS : BIO_ANOS;
    const ano = $("bio-ano");
    ano.min = String(anos[0]);
    ano.max = String(anos[anos.length - 1]);
    bio.ano = Math.min(Math.max(bio.ano, anos[0]), anos[anos.length - 1]);
    ano.value = String(bio.ano);
    $("bio-ano-valor").value = String(bio.ano);
    $("bio-anos").innerHTML = anos.map((a) => `<option value="${a}"></option>`).join("");
    $("bio-escala-anos").innerHTML = `<span>${anos[0]}</span><span>${anos[anos.length - 1]}</span>`;
  };
  $("zon-camada").innerHTML = `<option value="indicada">Modalidade mais indicada</option>`
    + Object.entries(CURTO).map(([m, n]) => `<option value="potencial_${m}">Potencial: ${esc(n)}</option>`).join("");
  $("zon-camada").addEventListener("change", (ev) => {
    zon.camada = ev.target.value;
    popup?.remove();
    atualizarBiomassa();
  });
  document.querySelectorAll('input[name="camada-raster"]').forEach((r) => r.addEventListener("change", async (ev) => {
    bio.ligado = ev.target.value !== "";
    if (bio.ligado) bio.variavel = ev.target.value;
    if (bio.ligado && ehExtra()) {
      try { await carregarLegendas(); } catch { bio.ligado = false; return; }
    }
    const extra = bio.ligado && ehExtra();
    $("bio-controles").hidden = !bio.ligado;
    $("zon-controles").hidden = !(bio.ligado && bio.variavel === "zoneamento");
    $("bio-periodo").hidden = bio.variavel === "solo" || extra;
    $("bio-ano-caixa").hidden = extra || (bio.variavel !== "solo" && bio.modo !== "ano");
    $("aviso-biomassa").hidden = bio.variavel === "solo" || extra;
    $("aviso-solo").hidden = bio.variavel !== "solo";
    ajustarAno();
    popup?.remove();
    atualizarBiomassa();
  }));
  // cor dos polígonos: modalidade ou variação da biomassa (A-9)
  const corPol = (m) => {
    corPoligonos.modo = m;
    $("pol-cor-mod").setAttribute("aria-pressed", String(m === "modalidade"));
    $("pol-cor-var").setAttribute("aria-pressed", String(m === "variacao"));
    $("pol-cor-ctrl").setAttribute("aria-pressed", String(m === "controles"));
    if (mapaPronto) estiloPoligonos();
    desenharLegenda();
  };
  $("pol-cor-mod").addEventListener("click", () => corPol("modalidade"));
  $("pol-cor-var").addEventListener("click", () => corPol("variacao"));
  $("pol-cor-ctrl").addEventListener("click", () => corPol("controles"));
  $("car-camadas").innerHTML = CAR.map((c) => `<label class="opcao"><input type="checkbox" data-car="${c.id}" />
    <span class="amostra ${c.tipo === "linha" ? "vazia" : ""}" style="${c.tipo === "linha" ? `box-shadow:inset 0 0 0 2px ${c.cor}`
      : `background:${c.cor}`}"></span>${esc(c.rotulo)}</label>`).join("");
  $("car-camadas").addEventListener("change", (ev) => {
    if (ev.target.dataset.car) alternarCar(ev.target.dataset.car, ev.target.checked);
  });
  const modo = (m) => {
    bio.modo = m;
    $("bio-modo-ano").setAttribute("aria-pressed", String(m === "ano"));
    $("bio-modo-tend").setAttribute("aria-pressed", String(m === "tendencia"));
    $("bio-ano-caixa").hidden = m !== "ano" && bio.variavel !== "solo";
    popup?.remove();
    atualizarBiomassa();
  };
  $("bio-modo-ano").addEventListener("click", () => modo("ano"));
  $("bio-modo-tend").addEventListener("click", () => modo("tendencia"));
  $("bio-ano").addEventListener("input", (ev) => {
    bio.ano = Number(ev.target.value);
    $("bio-ano-valor").value = String(bio.ano);
    popup?.remove();
    atualizarBiomassa();
  });
  $("bio-opacidade").addEventListener("input", (ev) => {
    bio.opacidade = Number(ev.target.value);
    if (mapaPronto) mapa.setPaintProperty("biomassa", "raster-opacity", bio.opacidade);
  });
  const botao = $("botao-painel");
  const app = document.querySelector(".app");
  if (window.matchMedia("(max-width: 800px)").matches) {
    app.classList.add("painel-fechado");
    botao.setAttribute("aria-expanded", "false");
  }
  botao.addEventListener("click", () => {
    const fechado = app.classList.toggle("painel-fechado");
    botao.setAttribute("aria-expanded", String(!fechado));
    setTimeout(() => mapa.resize(), 220);
  });
}

iniciar().catch((erro) => {
  console.error(erro);
  document.body.insertAdjacentHTML("afterbegin", '<p class="erro">Não foi possível carregar os dados do mapa.</p>');
});
