const path = require("path");
const fs = require("fs-extra");
const { execFile } = require("child_process");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);
const FFMPEG_BIN = process.env.FFMPEG_BIN || "ffmpeg";

/**
 * Mixa a narracao com a trilha de fundo aplicando "ducking" automatico de
 * audio: o filtro sidechaincompress usa a VOZ como gatilho para comprimir a
 * MUSICA sempre que ha fala ativa, restaurando o volume total da trilha nos
 * trechos silenciosos.
 *
 * threshold=0.03 (~ -30dB) e ratio=20 fazem a musica cair para ~30% da sua
 * amplitude (reducao de ~70%, conforme o criterio do PRD) assim que a voz
 * ultrapassa o limiar; attack/release curtos evitam "pumping" perceptivel.
 */
async function mixAudioWithDucking({ narrationPath, musicPath, outPath }) {
  if (!(await fs.pathExists(narrationPath))) {
    throw new Error(`Narracao nao encontrada em: ${narrationPath}`);
  }
  if (!(await fs.pathExists(musicPath))) {
    throw new Error(`Trilha de fundo nao encontrada em: ${musicPath}`);
  }

  await fs.ensureDir(path.dirname(outPath));

  // O pad [voice] precisa ser duplicado via asplit: ele alimenta tanto o
  // gatilho do sidechaincompress quanto o amix final — um pad nomeado so
  // pode ser consumido uma unica vez no filtergraph do FFmpeg.
  const filterComplex = [
    "[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo,volume=1.35,asplit=2[voice_trigger][voice_mix]",
    "[1:a]aformat=sample_fmts=fltp:channel_layouts=stereo,volume=0.9,aloop=loop=-1:size=2e9[music_loop]",
    "[music_loop][voice_trigger]sidechaincompress=threshold=0.03:ratio=20:attack=5:release=350:makeup=1[music_ducked]",
    "[voice_mix][music_ducked]amix=inputs=2:duration=first:dropout_transition=2:weights=1 0.85[mixed]",
    "[mixed]loudnorm=I=-14:TP=-1.5:LRA=11[out]",
  ].join(";");

  await execFileAsync(
    FFMPEG_BIN,
    [
      "-y",
      "-i", narrationPath,
      "-i", musicPath,
      "-filter_complex", filterComplex,
      "-map", "[out]",
      "-c:a", "pcm_s16le",
      outPath,
    ],
    { maxBuffer: 1024 * 1024 * 64 }
  );

  return outPath;
}

module.exports = { mixAudioWithDucking };
