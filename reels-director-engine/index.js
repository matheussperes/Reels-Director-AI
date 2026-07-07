require("dotenv").config();

const path = require("path");
const fs = require("fs-extra");
const { execFile } = require("child_process");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);

const config = require("./config.json");
const { generateScript } = require("./core/scripter");
const { synthesizeNarration } = require("./core/voiceSynth");
const { buildTimeline } = require("./core/timelineBuilder");
const { buildCaptionCues, computeSafeMarginV } = require("./core/captionBurner");
const { fetchBrollForBlocks } = require("./core/assetFetcher");
const { mixAudioWithDucking } = require("./core/audioEngine");
const { publishReel, computeNextPeakSlot } = require("./core/metaPublisher");

function resolveEnv(value) {
  if (typeof value === "string" && value.startsWith("env:")) {
    return process.env[value.slice(4)] || "";
  }
  return value;
}

function resolveConfig(node) {
  if (Array.isArray(node)) return node.map(resolveConfig);
  if (node && typeof node === "object") {
    const out = {};
    for (const [key, value] of Object.entries(node)) out[key] = resolveConfig(value);
    return out;
  }
  return resolveEnv(node);
}

async function pickBackgroundTrack(musicDir) {
  await fs.ensureDir(musicDir);
  const files = (await fs.readdir(musicDir)).filter((f) => /\.(mp3|wav|m4a)$/i.test(f));
  if (files.length === 0) {
    throw new Error(
      `Nenhuma trilha de fundo encontrada em ${musicDir}. Adicione arquivos .mp3/.wav livres de direitos autorais.`
    );
  }
  const chosen = files[Math.floor(Math.random() * files.length)];
  return path.join(musicDir, chosen);
}

function renderVideo({ timelinePath, brollDir, audioPath, outputPath }) {
  const pythonBin = process.env.PYTHON_BIN || "python3";
  const scriptPath = path.join(__dirname, "core", "videoEditor.py");
  return execFileAsync(
    pythonBin,
    [scriptPath, "--timeline", timelinePath, "--broll-dir", brollDir, "--audio", audioPath, "--output", outputPath],
    { maxBuffer: 1024 * 1024 * 64 }
  );
}

function buildCaption(script) {
  const hashtags = (script.hashtags || []).map((h) => (h.startsWith("#") ? h : `#${h}`)).join(" ");
  return `${script.caption_text}\n\n${hashtags}`.trim();
}

async function runPipeline(theme) {
  const cfg = resolveConfig(config);
  const jobId = `job_${Date.now()}`;

  const brollDir = path.join(cfg.paths.broll, jobId);
  const distDir = cfg.paths.dist;
  await fs.ensureDir(brollDir);
  await fs.ensureDir(cfg.paths.voices);
  await fs.ensureDir(distDir);

  console.log(`[1/6] Gerando roteiro psicologico para o tema: "${theme}"`);
  const script = await generateScript({ theme, anthropic: cfg.anthropic });
  await fs.writeJson(path.join(distDir, `${jobId}_script.json`), script, { spaces: 2 });

  console.log("[2/6] Sintetizando narracao e capturando timestamps por palavra");
  const narrationPath = path.join(cfg.paths.voices, `${jobId}_narration.mp3`);
  const alignment = await synthesizeNarration({
    fullText: script.blocks.map((b) => b.text).join(" "),
    outPath: narrationPath,
    elevenlabs: cfg.elevenlabs,
  });

  console.log("[3/6] Construindo timeline real (corte na batida da voz) e legendas cineticas");
  const timeline = buildTimeline({ script, alignment });
  timeline.captions = {
    cues: buildCaptionCues(timeline.words),
    marginV: computeSafeMarginV(),
  };
  const timelinePath = path.join(distDir, `${jobId}_timeline.json`);
  await fs.writeJson(timelinePath, timeline, { spaces: 2 });

  console.log("[4/6] Baixando b-roll por bloco (Pexels/Pixabay)");
  await fetchBrollForBlocks({ blocks: timeline.blocks, outDir: brollDir, pexels: cfg.pexels, pixabay: cfg.pixabay });

  console.log("[5/6] Mixando audio com ducking automatico (voz vs. trilha)");
  const musicPath = await pickBackgroundTrack(cfg.paths.music);
  const mixedAudioPath = path.join(distDir, `${jobId}_mixed_audio.wav`);
  await mixAudioWithDucking({ narrationPath, musicPath, outPath: mixedAudioPath });

  console.log("[6/6] Renderizando video final (FFmpeg + legendas cineticas)");
  const outputPath = path.join(distDir, `${jobId}_reel.mp4`);
  await renderVideo({ timelinePath, brollDir, audioPath: mixedAudioPath, outputPath });

  console.log(`Reel finalizado em: ${outputPath}`);

  if (cfg.meta.accessToken && cfg.meta.igUserId) {
    if (cfg.postingWindow?.autoSchedule) {
      const target = computeNextPeakSlot(cfg.postingWindow);
      const delayMs = Math.max(target.getTime() - Date.now(), 0);
      console.log(`Aguardando o horario de pico configurado (${target.toISOString()}) para publicar...`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    console.log("Publicando no Instagram via Meta Graph API...");
    await publishReel({ videoPath: outputPath, caption: buildCaption(script), meta: cfg.meta });
    console.log("Publicado com sucesso.");
  } else {
    console.log("Credenciais da Meta ausentes — pulando publicacao automatica.");
  }

  return outputPath;
}

if (require.main === module) {
  const theme = process.argv.slice(2).join(" ").trim();
  if (!theme) {
    console.error('Uso: node index.js "<tema do reels>"');
    process.exit(1);
  }

  runPipeline(theme).catch((err) => {
    console.error("Falha no pipeline do ReelsDirector AI:", err);
    process.exit(1);
  });
}

module.exports = { runPipeline };
