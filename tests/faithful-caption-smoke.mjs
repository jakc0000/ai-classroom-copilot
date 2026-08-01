import assert from "node:assert/strict";

process.env.DATABASE_PATH = `/tmp/classcopilot-faithful-smoke-${process.pid}.sqlite`;
process.env.AUTH_USERNAME = "smoke";

globalThis.fetch = async (url, options = {}) => {
  const body = JSON.parse(options.body || "{}");
  const forbiddenPromptTerms = ["examples", "background knowledge", "explanations"];
  assert.equal(url, "https://api.openai.com/v1/responses");
  assert.match(body.instructions, /faithful classroom caption translator/);
  assert.match(body.instructions, /Do not add facts/);
  assert.match(body.input, /The battery is basically the electrical source\./);
  assert.ok(forbiddenPromptTerms.some((term) => body.instructions.includes(term)));
  return {
    ok: true,
    async json() {
      return { output_text: "电池基本上就是电源。" };
    }
  };
};

const { translateCaptionFaithfully } = await import("../src/services/openai.js");
const translated = await translateCaptionFaithfully("The battery is basically the electrical source.", { course: "AUTO 131" });

assert.equal(translated, "电池基本上就是电源。");
for (const forbidden of ["提供电压", "推动电流", "汽车电气系统", "储存", "供电", "诊断"]) {
  assert.ok(!translated.includes(forbidden), `Faithful caption included expansion: ${forbidden}`);
}

console.log("faithful-caption-smoke ok");
