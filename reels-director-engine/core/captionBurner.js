const NEON_YELLOW = "yellow";
const NEON_GREEN = "green";

const MIN_WORD_DISPLAY_SECONDS = 0.12;

/**
 * Converte a timeline de palavras (com timestamps REAIS da narracao) em
 * "cues" de legenda cinetica: uma entrada por PALAVRA (nao por frase), com a
 * cor alternando entre amarelo e verde neon, exatamente como especificado no
 * Motor de Legendas Cineticas do PRD. O renderizador (videoEditor.py) apenas
 * grava essas cues em um arquivo .ass e queima via FFmpeg — toda a decisao
 * de estilo/tempo acontece aqui.
 */
function buildCaptionCues(words) {
  return (words || [])
    .filter((w) => w.word && w.word.trim().length > 0 && Number.isFinite(w.start) && Number.isFinite(w.end))
    .map((w, i) => ({
      text: sanitizeForAss(w.word.toUpperCase()),
      start: w.start,
      end: Math.max(w.end, w.start + MIN_WORD_DISPLAY_SECONDS),
      color: i % 2 === 0 ? NEON_YELLOW : NEON_GREEN,
    }));
}

function sanitizeForAss(text) {
  // Chaves e barras invertidas tem significado especial na sintaxe ASS
  // (tags de estilo) — removidos para que a palavra nunca quebre o parser.
  return text.replace(/[{}\\]/g, "");
}

/**
 * Calcula a margem vertical segura (em pixels, a partir da base do quadro)
 * para que a legenda nunca fique atras dos elementos de UI do proprio
 * Instagram Reels: botoes de curtir/comentar/compartilhar e a legenda do
 * post ocupam tipicamente os ~300-340px inferiores da tela em 1080x1920.
 */
function computeSafeMarginV({ bottomUiReservePx = 340 } = {}) {
  return bottomUiReservePx;
}

module.exports = { buildCaptionCues, computeSafeMarginV };
