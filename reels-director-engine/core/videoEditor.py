#!/usr/bin/env python3
"""
videoEditor.py — ReelsDirector AI

Monta o vídeo vertical final (1080x1920, 30fps) a partir de:
  - timeline.json: blocos do roteiro com timestamps REAIS (derivados da
    narração) e as "cues" de legenda cinética já decididas por
    core/captionBurner.js (texto/cor/tempo por palavra);
  - o diretório com os clipes de b-roll baixados por bloco;
  - o áudio final já mixado (voz + trilha com ducking).

Fluxo: valida cada b-roll com ffprobe/MoviePy -> corta exatamente na janela
de tempo real do bloco -> normaliza para 9:16 -> concatena -> queima as
legendas cinéticas (.ass via libass) -> multiplexa o áudio final.

Se um arquivo de b-roll estiver ausente ou corrompido, é substituído
automaticamente por um fundo de degradê dinâmico gerado localmente, para que
uma falha de asset externo nunca quebre a renderização (Critério de
Resiliência de Renderização).
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

# MoviePy é usado apenas como segunda camada de verificação de integridade
# (tenta de fato decodificar um frame) — a montagem pesada roda via FFmpeg
# diretamente, para máxima velocidade e controle total sobre os filtros
# (concat, ducking já aplicado no áudio, queima de legendas ASS).
# O submódulo `moviepy.editor` foi removido no MoviePy 2.x (VideoFileClip
# passou a ser exportado direto de `moviepy`) — tenta os dois caminhos para
# funcionar em qualquer versão >= 1.0.3 instalada.
try:
    from moviepy.editor import VideoFileClip
except ModuleNotFoundError:
    from moviepy import VideoFileClip

WIDTH, HEIGHT, FPS = 1080, 1920, 30
FFMPEG_BIN = os.environ.get("FFMPEG_BIN", "ffmpeg")
FFPROBE_BIN = os.environ.get("FFPROBE_BIN", "ffprobe")

MIN_BLOCK_DURATION = 0.34  # nunca gera um corte de vídeo com duração <= 0


def run(cmd: list[str]) -> None:
    """Executa um comando ffmpeg/ffprobe, propagando stderr em caso de falha."""
    result = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if result.returncode != 0:
        raise RuntimeError(
            f"Comando falhou ({' '.join(cmd)}):\n{result.stderr.decode(errors='ignore')}"
        )


def is_valid_media(path: str) -> bool:
    """
    Confirma que o arquivo existe, tem um stream de vídeo decodificável e
    consegue de fato render um frame — cobre tanto arquivos ausentes/vazios
    quanto downloads truncados ou corrompidos.
    """
    if not path or not os.path.isfile(path) or os.path.getsize(path) == 0:
        return False
    try:
        probe = subprocess.run(
            [
                FFPROBE_BIN, "-v", "error", "-select_streams", "v:0",
                "-show_entries", "stream=codec_type,width,height",
                "-of", "json", path,
            ],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=15,
        )
        if probe.returncode != 0:
            return False
        info = json.loads(probe.stdout.decode() or "{}")
        streams = info.get("streams", [])
        if not streams or streams[0].get("codec_type") != "video":
            return False

        with VideoFileClip(path) as clip:
            clip.get_frame(0)
        return True
    except Exception:
        return False


# Paletas (topo, base) usadas no degradê dinâmico de fallback — cicladas por
# índice de bloco para dar variedade visual entre cortes consecutivos.
GRADIENT_PALETTES = [
    ((15, 15, 40), (120, 20, 90)),
    ((10, 30, 60), (0, 130, 150)),
    ((40, 10, 60), (200, 60, 20)),
    ((5, 40, 30), (10, 90, 140)),
]


def generate_gradient_fallback(block_index: int, duration: float, out_path: str) -> None:
    """
    Cria um clipe de fundo com degradê diagonal DINÂMICO (leve zoom lento via
    zoompan) para substituir automaticamente um b-roll ausente/corrompido,
    garantindo que a renderização nunca quebre por falha de asset externo.
    """
    top, bottom = GRADIENT_PALETTES[block_index % len(GRADIENT_PALETTES)]

    t = np.linspace(0.0, 1.0, HEIGHT, dtype=np.float32).reshape(HEIGHT, 1, 1)
    top_arr = np.array(top, dtype=np.float32).reshape(1, 1, 3)
    bottom_arr = np.array(bottom, dtype=np.float32).reshape(1, 1, 3)
    gradient_column = top_arr * (1.0 - t) + bottom_arr * t
    frame = np.broadcast_to(gradient_column, (HEIGHT, WIDTH, 3)).astype(np.uint8)

    tmp_png = out_path + ".png"
    Image.fromarray(frame).save(tmp_png)

    try:
        # zoompan cria a sensação de "degradê dinâmico" (movimento lento) em
        # vez de uma imagem estática parada.
        zoom_expr = "min(zoom+0.0007,1.15)"
        vf = (
            f"scale={WIDTH * 2}:{HEIGHT * 2},"
            f"zoompan=z='{zoom_expr}':d={max(int(duration * FPS), 1)}:s={WIDTH}x{HEIGHT}:fps={FPS}"
        )
        run([
            FFMPEG_BIN, "-y", "-loop", "1", "-i", tmp_png,
            "-t", f"{duration:.3f}", "-vf", vf,
            "-pix_fmt", "yuv420p", out_path,
        ])
    finally:
        os.remove(tmp_png)


def normalize_block_clip(src_path: str, duration: float, out_path: str) -> None:
    """
    Corta `duration` segundos do início do clipe de origem, faz crop 9:16
    preenchendo o quadro sem distorcer (corta as bordas em vez de deformar) e
    normaliza fps/pixel format para bater exatamente com o restante do vídeo.
    """
    vf = (
        f"scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=increase,"
        f"crop={WIDTH}:{HEIGHT},fps={FPS},format=yuv420p"
    )
    run([
        FFMPEG_BIN, "-y",
        "-i", src_path,
        "-t", f"{duration:.3f}",
        "-vf", vf, "-an",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
        out_path,
    ])


def concat_clips(clip_paths: list[str], out_path: str) -> None:
    """Concatena os clipes já normalizados via demuxer concat (corte seco, sem transições)."""
    list_file_fd, list_file = tempfile.mkstemp(suffix=".txt")
    try:
        with os.fdopen(list_file_fd, "w") as f:
            for p in clip_paths:
                f.write(f"file '{os.path.abspath(p)}'\n")

        run([
            FFMPEG_BIN, "-y", "-f", "concat", "-safe", "0", "-i", list_file,
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
            "-pix_fmt", "yuv420p", out_path,
        ])
    finally:
        os.remove(list_file)


def _sec_to_ass_time(t: float) -> str:
    t = max(t, 0.0)
    h = int(t // 3600)
    m = int((t % 3600) // 60)
    s = t % 60
    return f"{h:d}:{m:02d}:{s:05.2f}"


# Formato ASS de cor: &HAABBGGRR (alpha, azul, verde, vermelho).
ASS_COLOR_MAP = {
    "yellow": "&H0000FFFF",  # amarelo neon opaco
    "green": "&H0000FF00",   # verde neon opaco
}

ASS_HEADER = """[Script Info]
Title: ReelsDirector Kinetic Captions
ScriptType: v4.00+
PlayResX: {width}
PlayResY: {height}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Kinetic,Montserrat Black,112,&H00FFFFFF,&H000000FF,&H00101010,&H00000000,1,0,0,0,100,100,0,0,1,6,3,2,60,60,{margin_v},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""


def _derive_cues_from_words(words: list[dict]) -> list[dict]:
    """
    Fallback: se a timeline não trouxer `captions.cues` pré-computadas (por
    exemplo, ao rodar este script isoladamente, sem o pipeline Node), deriva
    as cues diretamente da lista de palavras, alternando amarelo/verde neon.
    """
    cues = []
    for i, w in enumerate(words):
        word = (w.get("word") or "").strip()
        if not word:
            continue
        start = w["start"]
        end = max(w["end"], start + 0.12)
        cues.append({
            "text": word.upper(),
            "start": start,
            "end": end,
            "color": "yellow" if i % 2 == 0 else "green",
        })
    return cues


def build_kinetic_ass(cues: list[dict], margin_v: int, out_path: str) -> None:
    """
    Grava um arquivo .ass com UMA linha de diálogo por PALAVRA (não por
    frase), centralizada horizontalmente, com fonte pesada (Montserrat
    Black) e cor alternando amarelo/verde neon — exatamente o Motor de
    Legendas Cinéticas descrito no PRD. MarginV posiciona o texto fora da
    zona de UI do Instagram Reels (curtir/comentar/legenda na base).
    """
    lines = [ASS_HEADER.format(width=WIDTH, height=HEIGHT, margin_v=margin_v)]
    for cue in cues:
        color = ASS_COLOR_MAP.get(cue.get("color"), ASS_COLOR_MAP["yellow"])
        start = _sec_to_ass_time(cue["start"])
        end = _sec_to_ass_time(cue["end"])
        text = cue["text"].replace("{", "").replace("}", "")
        styled_text = f"{{\\c{color}}}{text}"
        lines.append(f"Dialogue: 0,{start},{end},Kinetic,,0,0,0,,{styled_text}\n")

    Path(out_path).write_text("".join(lines), encoding="utf-8")


def burn_captions(in_video: str, ass_path: str, out_path: str) -> None:
    """Queima as legendas .ass no vídeo via libass (filtro `ass` do FFmpeg)."""
    # No filtergraph do FFmpeg, ':' e '\' precisam ser escapados dentro do
    # caminho do arquivo passado ao filtro `ass`.
    escaped_path = ass_path.replace("\\", "\\\\").replace(":", "\\:")
    run([
        FFMPEG_BIN, "-y", "-i", in_video,
        "-vf", f"ass={escaped_path}",
        "-c:v", "libx264", "-preset", "medium", "-crf", "18",
        "-pix_fmt", "yuv420p", "-an",
        out_path,
    ])


def mux_audio(video_path: str, audio_path: str, out_path: str) -> None:
    """Multiplexa o vídeo já legendado com o áudio final (voz + música com ducking)."""
    run([
        FFMPEG_BIN, "-y",
        "-i", video_path, "-i", audio_path,
        "-map", "0:v:0", "-map", "1:a:0",
        "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
        "-r", str(FPS), "-shortest",
        out_path,
    ])


def build_reel(timeline_path: str, broll_dir: str, mixed_audio_path: str, output_path: str) -> str:
    timeline = json.loads(Path(timeline_path).read_text(encoding="utf-8"))
    blocks = timeline["blocks"]
    words = timeline.get("words", [])

    with tempfile.TemporaryDirectory(prefix="reelsdirector_") as tmp:
        clip_paths: list[str] = []

        for block in blocks:
            idx = block["index"]
            duration = max(block["end"] - block["start"], MIN_BLOCK_DURATION)
            candidate = os.path.join(broll_dir, block.get("asset_filename", f"block_{idx}.mp4"))
            clip_out = os.path.join(tmp, f"clip_{idx:03d}.mp4")

            if is_valid_media(candidate):
                try:
                    normalize_block_clip(candidate, duration, clip_out)
                except Exception as exc:
                    print(
                        f"[videoEditor] Bloco {idx}: falha ao normalizar '{candidate}' ({exc}); "
                        "usando fallback de degrade.",
                        file=sys.stderr,
                    )
                    generate_gradient_fallback(idx, duration, clip_out)
            else:
                print(
                    f"[videoEditor] Bloco {idx}: asset ausente/corrompido ('{candidate}'); "
                    "usando fallback de degrade dinamico.",
                    file=sys.stderr,
                )
                generate_gradient_fallback(idx, duration, clip_out)

            clip_paths.append(clip_out)

        concatenated = os.path.join(tmp, "concatenated.mp4")
        concat_clips(clip_paths, concatenated)

        captions = timeline.get("captions") or {}
        cues = captions.get("cues") or _derive_cues_from_words(words)
        margin_v = captions.get("marginV", 340)

        ass_path = os.path.join(tmp, "captions.ass")
        build_kinetic_ass(cues, margin_v, ass_path)

        captioned = os.path.join(tmp, "captioned.mp4")
        burn_captions(concatenated, ass_path, captioned)

        Path(output_path).parent.mkdir(parents=True, exist_ok=True)
        mux_audio(captioned, mixed_audio_path, output_path)

    return output_path


def main() -> None:
    parser = argparse.ArgumentParser(description="ReelsDirector AI — Montagem final do Reels")
    parser.add_argument("--timeline", required=True, help="Caminho para timeline.json")
    parser.add_argument("--broll-dir", required=True, help="Diretorio com os clipes de b-roll baixados")
    parser.add_argument("--audio", required=True, help="Audio final ja mixado (voz + musica com ducking)")
    parser.add_argument("--output", required=True, help="Caminho do .mp4 final")
    args = parser.parse_args()

    result = build_reel(args.timeline, args.broll_dir, args.audio, args.output)
    print(json.dumps({"output": result}))


if __name__ == "__main__":
    main()
