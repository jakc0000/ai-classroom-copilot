import { config, isDemoMode } from "../config.js";
import { assertUsageCredits, estimateTokens, recordTokenUsage } from "../storage/token-usage.js";

export async function analyzeBoardImage({ buffer, mimeType, session, usage = {} }) {
  if (isDemoMode()) {
    return [
      "黑板图片分析（演示模式）：老师可能正在讲汽车电路诊断。",
      "可见主题：Voltage Drop、Multimeter、Load、Ground。",
      "后续听课时应优先匹配电压降测试、负载状态测试和接地回路诊断。"
    ].join("\n");
  }

  assertUsageCredits(usage);

  const imageUrl = `data:${mimeType};base64,${buffer.toString("base64")}`;
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${config.openaiApiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: config.textModel,
      temperature: 0.1,
      instructions: [
        "You are an AI classroom assistant reading a whiteboard or blackboard image.",
        "Extract what the teacher is likely teaching at this point in the lesson.",
        "Use Chinese for all explanation text. Keep English only for professional automotive/electrical terms, labels, formulas, part names, or visible quoted text.",
        "Do not provide bilingual duplicate sentences.",
        "Focus on visible topics, formulas, diagrams, labels, arrows, and likely lesson intent.",
        "If handwriting is unclear, say what is uncertain instead of inventing details.",
        "Return concise sections: 黑板内容, 正在讲什么, 后续听课匹配关键词."
      ].join("\n"),
      input: [{
        role: "user",
        content: [
          {
            type: "input_text",
            text: [
              `Course: ${session.course}`,
              `Lesson title: ${session.title || "Untitled"}`,
              "Please analyze this classroom board image and summarize how it should guide later transcript matching."
            ].join("\n")
          },
          { type: "input_image", image_url: imageUrl }
        ]
      }]
    })
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`OpenAI image analysis failed: ${response.status} ${detail}`);
  }

  const data = await response.json();
  const text = data.output_text ? data.output_text.trim() : data.output
    ?.flatMap((item) => item.content || [])
    ?.map((part) => part.text || "")
    ?.join("")
    ?.trim() || "";

  recordTokenUsage({
    ...usage,
    feature: "image_analysis",
    task: "image_analysis",
    provider: "openai",
    model: config.textModel,
    input_tokens: estimateTokens(`${session.course}\n${session.title || "Untitled"}`),
    output_tokens: estimateTokens(text),
    image_count: 1,
    raw_usage: data.usage || null,
    estimated: !data.usage
  });

  return text;
}
