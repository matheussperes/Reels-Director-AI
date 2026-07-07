const Anthropic = require("@anthropic-ai/sdk");

/**
 * Schema JSON estrito que o modelo deve seguir. Garante blocos de 2-3s,
 * clima visual e palavras-chave (em ingles, para busca em bancos de video)
 * por bloco, alem da legenda/hashtags finais do post.
 */
const SCRIPT_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    hook: {
      type: "string",
      description: "Frase de gancho de altissimo impacto para os primeiros 3 segundos",
    },
    total_duration: { type: "integer", minimum: 15, maximum: 30 },
    blocks: {
      type: "array",
      minItems: 6,
      maxItems: 12,
      items: {
        type: "object",
        properties: {
          index: { type: "integer" },
          approx_duration: {
            type: "number",
            description: "Duracao estimada do bloco em segundos (entre 2 e 3)",
          },
          text: { type: "string", description: "Texto falado neste bloco" },
          visual_mood: {
            type: "string",
            description: "Clima visual exigido para a cena de fundo neste bloco",
          },
          keywords: {
            type: "array",
            items: { type: "string" },
            minItems: 2,
            maxItems: 5,
            description: "Palavras-chave em ingles para busca em Pexels/Pixabay",
          },
        },
        required: ["index", "approx_duration", "text", "visual_mood", "keywords"],
        additionalProperties: false,
      },
    },
    caption_text: {
      type: "string",
      description: "Texto da legenda do post no Instagram (sem hashtags)",
    },
    hashtags: {
      type: "array",
      items: { type: "string" },
      minItems: 5,
      maxItems: 15,
    },
  },
  required: ["title", "hook", "total_duration", "blocks", "caption_text", "hashtags"],
  additionalProperties: false,
};

const SYSTEM_PROMPT = `Voce e um roteirista psicologico especialista em retencao de audiencia para Instagram Reels.
Escreva roteiros de ate 30 segundos, divididos em blocos ESTRITOS de 2 a 3 segundos cada.
O primeiro bloco precisa ser um gancho de altissimo impacto (curiosidade, choque, contradicao ou promessa clara) capaz de impedir o scroll do usuario nos primeiros 3 segundos.
Para cada bloco, descreva tambem o "clima visual" (visual_mood) necessario para a cena de fundo e uma lista de palavras-chave em INGLES (para busca em bancos de video como Pexels/Pixabay) que representem esse clima.
Escreva o texto falado em portugues do Brasil, com tom direto, cinematografico e frases curtas — cada bloco deve caber confortavelmente na sua duracao em segundos quando narrado.
A legenda final e as hashtags devem maximizar alcance organico e ser coerentes com o tema.`;

/**
 * Gera o roteiro estruturado do Reels via Claude, usando output estruturado
 * (json_schema) para garantir um JSON valido e diretamente consumivel pelo
 * restante do pipeline (voz, montagem e legendas).
 */
async function generateScript({ theme, anthropic }) {
  if (!theme || !theme.trim()) {
    throw new Error("Um tema e obrigatorio para gerar o roteiro.");
  }
  if (!anthropic || !anthropic.apiKey) {
    throw new Error("Chave de API da Anthropic ausente (config.anthropic.apiKey / ANTHROPIC_API_KEY).");
  }

  const client = new Anthropic({ apiKey: anthropic.apiKey });

  const response = await client.messages.create({
    model: anthropic.model || "claude-opus-4-8",
    max_tokens: 4096,
    system: SYSTEM_PROMPT,
    output_config: {
      format: { type: "json_schema", schema: SCRIPT_SCHEMA },
    },
    messages: [
      {
        role: "user",
        content: `Tema do video: "${theme}"\n\nGere o roteiro completo seguindo rigorosamente o schema JSON fornecido.`,
      },
    ],
  });

  const textBlock = response.content.find((block) => block.type === "text");
  if (!textBlock) {
    throw new Error("O modelo nao retornou um bloco de texto com o roteiro estruturado.");
  }

  const script = JSON.parse(textBlock.text);
  script.blocks = script.blocks
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((block, i) => ({ ...block, index: i }));

  return script;
}

module.exports = { generateScript, SCRIPT_SCHEMA };
