import { defineConfig } from "vite";

// Site estático: as camadas vêm de VITE_DADOS_URL (repositório de dados) ou, sem ela, de /dados-web.
// Em desenvolvimento (npm run dev), /dados-web vem do nginx da pilha Docker (porta 8090).
// base "./": caminhos relativos, para o site funcionar numa subpasta do GitHub Pages.
export default defineConfig({
  base: "./",
  server: {
    port: 5173,
    proxy: {
      "/dados-web": "http://localhost:8090",
      "/geoserver": "http://localhost:8090",
    },
  },
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 1200 }, // o MapLibre sozinho tem ~1 MB
});
