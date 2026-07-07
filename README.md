# ReelsDirector AI — O Orquestrador Cinematográfico Autônomo

Engine local que transforma um tema bruto em um Reels vertical (9:16, 1080x1920,
30fps) totalmente roteirizado, narrado, editado, legendado com legendas
cinéticas palavra-por-palavra e publicado no Instagram — sem edição humana.

Todo o código vive em [`reels-director-engine/`](./reels-director-engine).

## Pipeline

```
[Tema] -> [1. Roteiro Psicológico] -> [2. Síntese de Voz + timestamps]
       -> [3. Timeline real (corte na batida da voz) + legendas cinéticas]
       -> [4. Download de B-roll] -> [5. Mixagem de áudio com ducking]
       -> [6. Montagem final (FFmpeg) + queima de legendas] -> [7. Publicação Meta]
```

O corte de vídeo é sincronizado a partir dos timestamps REAIS retornados pela
síntese de voz (não de estimativas do roteiro), garantindo sincronia
voz/imagem dentro da tolerância de 100ms exigida.

## Setup

```bash
cd reels-director-engine
npm install
pip install -r requirements.txt   # requer ffmpeg com libass, libx264, sidechaincompress
cp .env.example .env              # preencha com suas chaves de API
```

Coloque ao menos uma trilha de fundo livre de direitos autorais (`.mp3`/`.wav`)
em `assets/music/`.

## Uso

```bash
node index.js "3 hábitos que destroem sua produtividade"
```

## Arquitetura

```
reels-director-engine/
├── index.js                  # Orquestrador central Node.js
├── config.json                # Caminhos e credenciais (via env:VAR)
├── core/
│   ├── scripter.js            # Roteiro psicológico (Claude, output estruturado)
│   ├── voiceSynth.js          # Síntese de voz + timestamps (ElevenLabs)
│   ├── timelineBuilder.js     # Deriva timestamps reais de blocos/palavras
│   ├── captionBurner.js       # Decide cues das legendas cinéticas (cor/tempo)
│   ├── assetFetcher.js        # Download de B-roll (Pexels/Pixabay)
│   ├── audioEngine.js         # Mixagem com ducking automático (sidechaincompress)
│   ├── videoEditor.py         # Montagem final + queima de legendas (FFmpeg)
│   └── metaPublisher.js       # Publicação via Meta Graph API (Reels)
├── assets/{broll,music,voices}/
└── dist/                      # Reels finais (.mp4) + artefatos intermediários
```
