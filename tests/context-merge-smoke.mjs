import assert from "node:assert/strict";

process.env.DATABASE_PATH = `/tmp/classcopilot-context-smoke-${process.pid}.sqlite`;
process.env.AUTH_USERNAME = "smoke";
process.env.OPENAI_API_KEY = "test-openai-key";

const { buildContextMergeUpdates, reviseCaptionWindow } = await import("../src/services/openai.js");

const updates = buildContextMergeUpdates([
  {
    chunk_id: "seg_1",
    english: "The battery is basically",
    chinese: "电池基本上是"
  },
  {
    chunk_id: "seg_2",
    english: "the electrical source.",
    chinese: "电源。"
  },
  {
    chunk_id: "seg_3",
    english: "Now check the battery voltage.",
    chinese: "现在检查电池电压。"
  }
]);

assert.deepEqual(updates, [
  {
    chunk_ids: ["seg_1", "seg_2"],
    english: "The battery is basically the electrical source.",
    chinese: "电池基本上是电源。"
  }
]);

const separateThoughts = buildContextMergeUpdates([
  {
    chunk_id: "seg_4",
    english: "Check the battery voltage.",
    chinese: "检查电池电压。"
  },
  {
    chunk_id: "seg_5",
    english: "The relay controls the circuit.",
    chinese: "继电器控制电路。"
  }
]);

assert.deepEqual(separateThoughts, []);

globalThis.fetch = async () => ({
  ok: true,
  async json() {
    return {
      output_text: JSON.stringify({
        updates: [
          {
            chunk_ids: ["seg_1"],
            english: "Too old should not change.",
            chinese: "太旧的内容不应该被改。"
          },
          {
            chunk_ids: ["seg_2", "seg_3"],
            english: "Merged target and newest should not apply.",
            chinese: "不应该合并目标和最新段。"
          },
          {
            chunk_ids: ["seg_2"],
            english: "The relay coil is energized.",
            chinese: "继电器线圈通电。"
          }
        ]
      })
    };
  }
});

const targetedRevisions = await reviseCaptionWindow({
  targetChunkIds: ["seg_2"],
  session: { course: "AUTO 131", title: "Smoke", user_id: "smoke" },
  userSettings: { source_language: "en", target_language: "zh" },
  usage: { username: "smoke", session_id: "smoke", charge_credits: false },
  segments: [
    { chunk_id: "seg_1", english: "The battery is basically", chinese: "电池基本上是" },
    { chunk_id: "seg_2", english: "The relay coal is energized.", chinese: "继电器煤被通电。" },
    { chunk_id: "seg_3", english: "Now check the fuse.", chinese: "现在检查保险丝。" }
  ]
});

assert.deepEqual(targetedRevisions, [
  {
    chunk_ids: ["seg_2"],
    english: "The relay coil is energized.",
    chinese: "继电器线圈通电。"
  }
]);

console.log("context-merge-smoke ok");
