import assert from "node:assert/strict";

process.env.DATABASE_PATH = `/tmp/classcopilot-google-mode-smoke-${process.pid}.sqlite`;
process.env.AUTH_USERNAME = "smoke";
process.env.OPENAI_API_KEY = "test-openai-key";
process.env.GOOGLE_TRANSLATE_API_KEY = "test-google-key";
process.env.GEMINI_API_KEY = "test-gemini-key";
process.env.TRANSLATION_PROVIDER = "google";
process.env.SECOND_PASS_PROVIDER = "gemini";

const calls = [];
globalThis.fetch = async (url, options = {}) => {
  calls.push({ url: String(url), body: JSON.parse(options.body || "{}") });
  if (String(url).includes("translation.googleapis.com")) {
    return {
      ok: true,
      async json() {
        return { data: { translations: [{ translatedText: "检查电池电压。" }] } };
      }
    };
  }
  if (String(url).includes("generativelanguage.googleapis.com")) {
    return {
      ok: true,
      async json() {
        return {
          candidates: [{ content: { parts: [{ text: "检查电池电压。" }] } }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 }
        };
      }
    };
  }
  throw new Error(`Unexpected fetch URL: ${url}`);
};

const {
  geminiSecondPassTranslate,
  googleFirstPassTranslate,
  normalizeTranslationCacheKey,
  shouldRefineGoogleSegment,
  shouldFinalizeGoogleSegment,
  shouldRunGoogleDraftTranslation
} = await import("../src/services/google-translation.js");
const { sliceNewPcmAudio } = await import("../src/services/google-speech.js");
const { calculateUsageCost } = await import("../src/storage/token-usage.js");

const draft = await googleFirstPassTranslate("Check the battery voltage.", {
  sourceLanguage: "en",
  targetLanguage: "zh",
  usage: { username: "smoke", session_id: "smoke", course: "AUTO 131", charge_credits: false }
});
assert.equal(draft, "检查电池电压。");

const finalText = await geminiSecondPassTranslate({
  sourceText: "Check the battery voltage.",
  draftTranslation: draft,
  recentContext: "The starter motor is a high-current load. / 起动机是高电流负载。",
  course: "AUTO 131",
  sourceLanguage: "en",
  targetLanguage: "zh",
  usage: { username: "smoke", session_id: "smoke", course: "AUTO 131", charge_credits: false }
});
assert.equal(finalText, "检查电池电压。");

assert.equal(shouldFinalizeGoogleSegment({
  text: "One. Two. Three. Four.",
  startedAt: 0,
  lastTextAt: 1000,
  now: 1000
}).finalize, true);

assert.equal(shouldFinalizeGoogleSegment({
  text: "This is a live classroom explanation about voltage drop.",
  startedAt: 0,
  lastTextAt: 1000,
  now: 26000
}).reason, "elapsed");

assert.equal(shouldRunGoogleDraftTranslation({
  text: "Check the battery voltage.",
  previousText: "Check the battery",
  now: 1000,
  lastCallAt: 500
}), false);

assert.equal(shouldRunGoogleDraftTranslation({
  text: "Check the battery voltage.",
  previousText: "Check the battery",
  now: 1300,
  lastCallAt: 500
}), true);

assert.equal(normalizeTranslationCacheKey("  Check   the Battery Voltage. "), "check the battery voltage.");
assert.equal(shouldRefineGoogleSegment({ mode: "full", sourceText: "okay", draftTranslation: "好的。" }), true);
assert.equal(shouldRefineGoogleSegment({ mode: "lite", sourceText: "okay", draftTranslation: "好的。" }), false);
assert.equal(shouldRefineGoogleSegment({ mode: "lite", sourceText: "The relay coil controls current in this circuit.", draftTranslation: "继电器线圈控制这个电路中的电流。" }), true);

const pcm = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]);
assert.deepEqual([...sliceNewPcmAudio(pcm, 4)], [3, 0, 4, 0]);
assert.deepEqual([...sliceNewPcmAudio(pcm, 99)], []);

assert.equal(calls.filter((call) => call.url.includes("translation.googleapis.com")).length, 1);
assert.equal(calls.filter((call) => call.url.includes("generativelanguage.googleapis.com")).length, 1);

const googleSpeechCost = calculateUsageCost({
  provider: "google",
  model: "speech-to-text-v1-latest_long",
  feature: "stt",
  audio_seconds: 60
});
assert.equal(googleSpeechCost.cost_usd, 0.016);

const googleLiteSpeechCost = calculateUsageCost({
  provider: "google_streaming",
  model: "speech-to-text-v1-lite-incremental",
  feature: "stt",
  audio_seconds: 60
});
assert.equal(googleLiteSpeechCost.cost_usd, 0.016);

const googleTranslationCost = calculateUsageCost({
  provider: "google",
  model: "cloud-translation-v2-nmt",
  feature: "translation",
  total_tokens: 1000
});
assert.equal(googleTranslationCost.cost_usd, 0.02);

console.log("google-mode-smoke ok");
