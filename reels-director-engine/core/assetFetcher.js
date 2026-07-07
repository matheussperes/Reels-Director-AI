const fs = require("fs-extra");
const path = require("path");
const axios = require("axios");
const { pipeline } = require("stream/promises");

const PEXELS_SEARCH_URL = "https://api.pexels.com/videos/search";
const PIXABAY_SEARCH_URL = "https://pixabay.com/api/videos/";

async function searchPexels(query, pexelsKey) {
  const { data } = await axios.get(PEXELS_SEARCH_URL, {
    headers: { Authorization: pexelsKey },
    params: { query, orientation: "portrait", per_page: 5 },
    timeout: 20000,
  });

  return (data.videos || [])
    .map((video) => {
      const verticalFiles = (video.video_files || [])
        .filter((f) => f.width && f.height && f.height >= f.width)
        .sort((a, b) => b.width - a.width);
      const file = verticalFiles[0] || (video.video_files || [])[0];
      return file ? { url: file.link, source: "pexels" } : null;
    })
    .filter(Boolean);
}

async function searchPixabay(query, pixabayKey) {
  const { data } = await axios.get(PIXABAY_SEARCH_URL, {
    params: { key: pixabayKey, q: query, video_type: "film", per_page: 5 },
    timeout: 20000,
  });

  return (data.hits || [])
    .map((hit) => {
      const url = hit.videos?.large?.url || hit.videos?.medium?.url || hit.videos?.small?.url;
      return url ? { url, source: "pixabay" } : null;
    })
    .filter(Boolean);
}

async function downloadTo(url, destPath) {
  const response = await axios.get(url, { responseType: "stream", timeout: 60000 });
  await fs.ensureDir(path.dirname(destPath));
  const writer = fs.createWriteStream(destPath);
  await pipeline(response.data, writer);
}

/**
 * Para cada bloco do roteiro, busca no Pexels (com fallback para Pixabay) um
 * video vertical de alta qualidade correspondente as palavras-chave do bloco
 * e baixa para assets/broll/{jobId}/block_{n}.mp4.
 *
 * Falhas de busca/download NUNCA derrubam o pipeline: o bloco simplesmente
 * fica sem arquivo valido e o videoEditor.py aplica automaticamente o
 * fallback de degrade dinamico (Criterio de Resiliencia de Renderizacao).
 */
async function fetchBrollForBlocks({ blocks, outDir, pexels, pixabay }) {
  await fs.ensureDir(outDir);

  for (const block of blocks) {
    const query = (block.keywords || []).join(" ") || block.visual_mood || "cinematic background";
    const destPath = path.join(outDir, block.asset_filename);
    let candidates = [];

    try {
      if (pexels?.apiKey) candidates = await searchPexels(query, pexels.apiKey);
    } catch (err) {
      console.warn(`[assetFetcher] Pexels falhou para "${query}": ${err.message}`);
    }

    if (candidates.length === 0 && pixabay?.apiKey) {
      try {
        candidates = await searchPixabay(query, pixabay.apiKey);
      } catch (err) {
        console.warn(`[assetFetcher] Pixabay falhou para "${query}": ${err.message}`);
      }
    }

    if (candidates.length === 0) {
      console.warn(
        `[assetFetcher] Nenhum asset encontrado para o bloco ${block.index} ("${query}"); videoEditor.py usara fallback de degrade.`
      );
      continue;
    }

    try {
      await downloadTo(candidates[0].url, destPath);
    } catch (err) {
      console.warn(`[assetFetcher] Falha ao baixar asset do bloco ${block.index}: ${err.message}`);
    }
  }
}

module.exports = { fetchBrollForBlocks };
