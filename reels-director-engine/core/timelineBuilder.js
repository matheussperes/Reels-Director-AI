/**
 * Converte o alinhamento caractere-a-caractere da narracao (ElevenLabs) em:
 *
 *   1) uma lista de palavras com start/end REAIS (usada pelas legendas
 *      cineticas em captionBurner.js);
 *   2) os limites REAIS (start/end) de cada bloco do roteiro, obtidos por
 *      contagem cumulativa de palavras faladas.
 *
 * Isso garante que o corte de video acompanhe a voz de fato (nao uma
 * estimativa do LLM), atendendo ao criterio de sincronia <= 100ms.
 */
function buildTimeline({ script, alignment }) {
  const words = extractWords(alignment);
  const blocks = mapBlocksToWords(script.blocks, words);

  const total_duration = words.length ? words[words.length - 1].end : 0;

  return { blocks, words, total_duration };
}

function extractWords(alignment) {
  const { characters, startTimes, endTimes } = alignment;
  const words = [];
  let current = { chars: [], start: null, end: null };

  const flush = () => {
    if (current.chars.length > 0) {
      words.push({
        word: current.chars.join(""),
        start: current.start,
        end: current.end,
      });
    }
    current = { chars: [], start: null, end: null };
  };

  for (let i = 0; i < characters.length; i++) {
    const ch = characters[i];
    if (/\s/.test(ch)) {
      flush();
      continue;
    }
    if (current.start === null) current.start = startTimes[i];
    current.end = endTimes[i];
    current.chars.push(ch);
  }
  flush();

  return words;
}

function mapBlocksToWords(scriptBlocks, words) {
  const blocks = [];
  let wordCursor = 0;

  for (const block of scriptBlocks) {
    const blockWordCount = block.text.trim().split(/\s+/).filter(Boolean).length;
    const sliceStart = wordCursor;
    const sliceEnd = Math.min(wordCursor + blockWordCount, words.length);
    const sliceWords = words.slice(sliceStart, sliceEnd);

    const previousEnd = blocks.length ? blocks[blocks.length - 1].end : 0;
    const start = sliceWords.length > 0 ? sliceWords[0].start : previousEnd;
    const end =
      sliceWords.length > 0
        ? sliceWords[sliceWords.length - 1].end
        : start + (block.approx_duration || 2.5);

    blocks.push({
      index: block.index,
      text: block.text,
      visual_mood: block.visual_mood,
      keywords: block.keywords,
      start,
      end: Math.max(end, start + 0.34),
      asset_filename: `block_${block.index}.mp4`,
    });

    wordCursor = sliceEnd;
  }

  return blocks;
}

module.exports = { buildTimeline };
