import fs from "node:fs";
import path from "node:path";
import { config, isDemoMode, projectRoot } from "../config.js";
import { assertUsageCredits, estimateTokens, inferUsageFeature, recordTokenUsage } from "../storage/token-usage.js";

const soulsDir = path.resolve(projectRoot, "souls");
const modelsDir = path.resolve(projectRoot, "models");

const TASK_TIER_DEFAULTS = {
  daily_qa: "budget",
  simple_explanation: "budget",
  flashcard_feedback: "budget",
  lesson_summary: "standard",
  homework_explanation: "standard",
  diagnostic_walkthrough: "standard",
  complex_diagnosis: "premium",
  personalized_learning_plan: "premium"
};

function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function listJsonConfigs(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  return fs.readdirSync(dirPath)
    .filter((fileName) => fileName.endsWith(".json"))
    .map((fileName) => readJsonFile(path.join(dirPath, fileName)));
}

export function listSouls() {
  return listJsonConfigs(soulsDir);
}

export function listModelTiers() {
  return listJsonConfigs(modelsDir);
}

export function getSoul(soulId = "auto106_beginner_coach") {
  return listSouls().find((soul) => soul.id === soulId) || listSouls()[0] || null;
}

export function getModelTier(tier = "budget") {
  return listModelTiers().find((modelTier) => modelTier.tier === tier) || listModelTiers()[0] || null;
}

function inferTier({ task, requestedTier, soul }) {
  if (requestedTier) return requestedTier;
  if (task && TASK_TIER_DEFAULTS[task]) return TASK_TIER_DEFAULTS[task];
  return soul?.preferred_model_tier || "budget";
}

function buildInstructions({ soul, instructions }) {
  return [
    soul ? `AI Soul: ${soul.name}\nTone: ${soul.tone}\nTeaching style: ${soul.teaching_style}\nSoul system prompt: ${soul.system_prompt}` : "",
    instructions
  ].filter(Boolean).join("\n\n");
}

async function callOpenAIResponses({ modelTier, instructions, input, temperature }) {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${config.openaiApiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: modelTier.model || config.textModel,
      instructions,
      input,
      temperature,
      max_output_tokens: modelTier.max_tokens
    })
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`LLM Gateway OpenAI request failed: ${response.status} ${detail}`);
  }

  const data = await response.json();
  const text = data.output_text ? data.output_text.trim() : data.output
    ?.flatMap((item) => item.content || [])
    ?.map((part) => part.text || "")
    ?.join("")
    ?.trim() || "";

  return { text, raw_usage: data.usage || null };
}

export async function runLLMTask({
  soul_id,
  task = "daily_qa",
  model_tier,
  instructions,
  input,
  temperature = 0.2,
  usage = {}
}) {
  const soul = getSoul(soul_id);
  const selectedTier = inferTier({ task, requestedTier: model_tier, soul });
  const modelTier = getModelTier(selectedTier);
  if (!modelTier) throw new Error("No model tier is configured");

  const finalInstructions = buildInstructions({ soul, instructions });
  const estimatedInputTokens = estimateTokens(`${finalInstructions}\n\n${input}`);

  if (isDemoMode()) {
    const demoText = `演示模式回答：使用 Soul「${soul?.name || "default"}」和 ${modelTier.tier} 引擎。真正部署时 Gateway 会按任务和预算选择模型。`;
    recordTokenUsage({
      ...usage,
      feature: inferUsageFeature(task),
      task,
      soul_id: soul?.id,
      model_tier: modelTier.tier,
      provider: modelTier.provider,
      model: modelTier.model,
      input_tokens: estimatedInputTokens,
      output_tokens: estimateTokens(demoText),
      estimated: true
    });
    return {
      text: demoText,
      soul,
      model_tier: modelTier,
      provider: modelTier.provider,
      demoMode: true
    };
  }

  if (modelTier.provider !== "openai") {
    throw new Error(`Provider ${modelTier.provider} is configured but not implemented in gateway V1`);
  }

  assertUsageCredits(usage);

  const result = await callOpenAIResponses({
    modelTier,
    instructions: finalInstructions,
    input,
    temperature
  });
  recordTokenUsage({
    ...usage,
    feature: inferUsageFeature(task),
    task,
    soul_id: soul?.id,
    model_tier: modelTier.tier,
    provider: modelTier.provider,
    model: modelTier.model,
    input_tokens: estimatedInputTokens,
    output_tokens: estimateTokens(result.text),
    raw_usage: result.raw_usage,
    estimated: !result.raw_usage
  });

  return {
    text: result.text,
    soul,
    model_tier: modelTier,
    provider: modelTier.provider,
    demoMode: false
  };
}
