const axios = require("axios");
const fs = require("fs-extra");
const { execFile } = require("child_process");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);
const FFPROBE_BIN = process.env.FFPROBE_BIN || "ffprobe";

/**
 * Publica o Reels finalizado via Meta Graph API usando o fluxo de UPLOAD
 * RESUMIVEL (o arquivo permanece local, sem necessidade de hospeda-lo
 * publicamente antes de enviar):
 *
 *   1) cria um container de midia (media_type=REELS, upload_type=resumable)
 *   2) envia os bytes do arquivo para o endpoint rupload.facebook.com
 *   3) aguarda o processamento do container (status_code=FINISHED)
 *   4) publica o container (media_publish)
 *
 * A Graph API nao suporta agendamento nativo de publicacao de Reels (o
 * parametro scheduled_publish_time so existe para posts de Pagina/video do
 * Facebook) — por isso o "agendamento para o horario de pico" e resolvido
 * pelo orquestrador (index.js), que atrasa a CHAMADA a esta funcao ate a
 * janela configurada, publicando imediatamente quando ela e invocada.
 */
async function publishReel({ videoPath, caption, meta }) {
  if (!meta || !meta.accessToken || !meta.igUserId) {
    throw new Error("Credenciais da Meta ausentes (meta.accessToken / meta.igUserId).");
  }
  if (!(await fs.pathExists(videoPath))) {
    throw new Error(`Arquivo de video nao encontrado: ${videoPath}`);
  }

  await inspectVideo(videoPath);

  const baseUrl = `https://graph.facebook.com/${meta.graphApiVersion}`;
  const stats = await fs.stat(videoPath);

  const { data: container } = await axios.post(`${baseUrl}/${meta.igUserId}/media`, null, {
    params: {
      media_type: "REELS",
      upload_type: "resumable",
      caption,
      share_to_feed: true,
      access_token: meta.accessToken,
    },
  });

  const containerId = container.id;
  const fileBuffer = await fs.readFile(videoPath);

  await axios.post(
    `https://rupload.facebook.com/ig-api-upload/${meta.graphApiVersion}/${containerId}`,
    fileBuffer,
    {
      headers: {
        Authorization: `OAuth ${meta.accessToken}`,
        offset: 0,
        file_size: stats.size,
        "Content-Type": "application/octet-stream",
      },
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    }
  );

  await waitForContainerReady(baseUrl, containerId, meta.accessToken);

  const { data: publishResult } = await axios.post(`${baseUrl}/${meta.igUserId}/media_publish`, null, {
    params: { creation_id: containerId, access_token: meta.accessToken },
  });

  return publishResult;
}

/**
 * Inspeciona o .mp4 final com ffprobe antes do upload, conferindo resolucao
 * 1080x1920 e taxa de quadros de 30fps (criterios de aceitacao do Modulo 4).
 * Falha cedo, com uma mensagem clara, em vez de deixar a Meta rejeitar o
 * upload silenciosamente por um formato incorreto.
 */
async function inspectVideo(videoPath, { width = 1080, height = 1920, fps = 30 } = {}) {
  const { stdout } = await execFileAsync(FFPROBE_BIN, [
    "-v", "error",
    "-select_streams", "v:0",
    "-show_entries", "stream=width,height,r_frame_rate",
    "-of", "json",
    videoPath,
  ]);

  const info = JSON.parse(stdout || "{}");
  const stream = (info.streams || [])[0];
  if (!stream) {
    throw new Error(`Nao foi possivel inspecionar o video final: ${videoPath}`);
  }

  const [num, den] = String(stream.r_frame_rate || "0/1").split("/").map(Number);
  const actualFps = den ? num / den : 0;

  if (stream.width !== width || stream.height !== height) {
    throw new Error(
      `Resolucao invalida no video final: ${stream.width}x${stream.height} (esperado ${width}x${height}).`
    );
  }
  if (Math.round(actualFps) !== fps) {
    throw new Error(`Taxa de quadros invalida no video final: ${actualFps}fps (esperado ${fps}fps).`);
  }

  return { width: stream.width, height: stream.height, fps: actualFps };
}

async function waitForContainerReady(baseUrl, containerId, accessToken, { maxAttempts = 30, intervalMs = 10000 } = {}) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { data } = await axios.get(`${baseUrl}/${containerId}`, {
      params: { fields: "status_code", access_token: accessToken },
    });

    if (data.status_code === "FINISHED") return true;
    if (data.status_code === "ERROR") {
      throw new Error(`Processamento do container ${containerId} falhou no lado da Meta.`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Tempo esgotado aguardando o container ${containerId} ficar pronto.`);
}

/**
 * Calcula o proximo horario de pico de postagem configurado (ex.: 19h no
 * fuso configurado). Usado pelo orquestrador para decidir quanto tempo
 * aguardar antes de chamar publishReel().
 */
function computeNextPeakSlot(postingWindow) {
  const now = new Date();
  const target = new Date(now);
  target.setHours(postingWindow.hour, postingWindow.minute || 0, 0, 0);
  if (target <= now) target.setDate(target.getDate() + 1);
  return target;
}

module.exports = { publishReel, computeNextPeakSlot, inspectVideo };
