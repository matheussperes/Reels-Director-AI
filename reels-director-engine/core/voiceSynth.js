const path = require("path");
const fs = require("fs-extra");
const axios = require("axios");

const ELEVENLABS_BASE = "https://api.elevenlabs.io/v1";

/**
 * Sintetiza a narracao COMPLETA em uma unica chamada (mantendo a cadencia e
 * entonacao naturais entre blocos) e retorna o alinhamento caractere-a-
 * caractere fornecido pela ElevenLabs. Esse alinhamento e a fonte de verdade
 * usada pelo timelineBuilder para derivar os timestamps REAIS de cada
 * palavra e bloco — o que garante sincronia de ate 100ms entre voz e corte
 * de video (Criterio de Sincronia Perfeita).
 */
async function synthesizeNarration({ fullText, outPath, elevenlabs }) {
  if (!elevenlabs || !elevenlabs.apiKey) {
    throw new Error("Chave de API da ElevenLabs ausente (config.elevenlabs.apiKey / ELEVENLABS_API_KEY).");
  }
  if (!fullText || !fullText.trim()) {
    throw new Error("Texto de narracao vazio — verifique o roteiro gerado.");
  }

  const voiceId = elevenlabs.voiceId;
  const url = `${ELEVENLABS_BASE}/text-to-speech/${voiceId}/with-timestamps`;

  const response = await axios.post(
    url,
    {
      text: fullText,
      model_id: elevenlabs.modelId || "eleven_multilingual_v2",
      voice_settings: {
        stability: 0.45,
        similarity_boost: 0.85,
        style: 0.35,
        use_speaker_boost: true,
      },
    },
    {
      headers: {
        "xi-api-key": elevenlabs.apiKey,
        "Content-Type": "application/json",
      },
      timeout: 120000,
    }
  );

  const { audio_base64: audioBase64, alignment } = response.data || {};
  if (!audioBase64 || !alignment) {
    throw new Error("Resposta da ElevenLabs nao contem audio ou alinhamento de caracteres.");
  }

  await fs.ensureDir(path.dirname(outPath));
  await fs.writeFile(outPath, Buffer.from(audioBase64, "base64"));

  return {
    characters: alignment.characters,
    startTimes: alignment.character_start_times_seconds,
    endTimes: alignment.character_end_times_seconds,
  };
}

module.exports = { synthesizeNarration };
