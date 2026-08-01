import { config, isDemoMode } from "../config.js";
import { assertUsageCredits, recordTokenUsage } from "../storage/token-usage.js";
import speech from "@google-cloud/speech";

const PHRASES = [
  "voltage drop",
  "Ohm's Law",
  "current",
  "voltage",
  "resistance",
  "short to ground",
  "open circuit",
  "fuse rating",
  "fuse element",
  "fuse link",
  "wire gauge",
  "relay coil",
  "control path",
  "load path",
  "multimeter",
  "rated for 10 amps",
  "rated for 15 amps",
  "rated for 20 amps"
];

let speechClient = null;

function getSpeechClient() {
  if (!speechClient) {
    speechClient = config.googleSpeechApiKey
      ? new speech.SpeechClient({ apiKey: config.googleSpeechApiKey })
      : new speech.SpeechClient();
  }
  return speechClient;
}

function normalizeLanguageCode(code = "en") {
  const clean = String(code || "en").toLowerCase();
  if (clean === "en") return "en-US";
  if (clean === "zh") return "zh-CN";
  if (clean === "es") return "es-US";
  if (clean === "ja") return "ja-JP";
  if (clean === "ko") return "ko-KR";
  if (clean === "fr") return "fr-FR";
  if (clean === "de") return "de-DE";
  return clean.includes("-") ? clean : `${clean}-${clean.toUpperCase()}`;
}

export function sliceNewPcmAudio(buffer, cursorBytes = 0) {
  if (!buffer?.length) return Buffer.alloc(0);
  const cursor = Math.max(0, Math.min(Number(cursorBytes || 0), buffer.length));
  return buffer.subarray(cursor);
}

export function createGoogleStreamingSpeechSession({
  sampleRateHertz = 24000,
  languageCode = "en",
  usage = {},
  provider = "google_streaming",
  model = "speech-to-text-v1-streaming-recognize",
  onTranscript = () => {},
  onError = () => {}
} = {}) {
  if (isDemoMode()) {
    return {
      write() {
        onTranscript({ transcript: "Check the battery voltage.", isFinal: false });
      },
      close() {}
    };
  }

  assertUsageCredits(usage);

  let closed = false;
  let pendingAudioSeconds = 0;
  const request = {
    config: {
      encoding: "LINEAR16",
      sampleRateHertz,
      languageCode: normalizeLanguageCode(languageCode),
      model: "latest_long",
      enableAutomaticPunctuation: true,
      speechContexts: [{ phrases: PHRASES, boost: 15 }]
    },
    interimResults: true,
    singleUtterance: false
  };

  const stream = getSpeechClient()
    .streamingRecognize(request)
    .on("error", (error) => {
      if (!closed) {
        closed = true;
        onError(error);
      }
    })
    .on("data", (data) => {
      if (closed) return;
      const result = data.results?.[0];
      const transcript = result?.alternatives?.[0]?.transcript?.replace(/\s+/g, " ")?.trim() || "";
      if (!transcript) return;
      onTranscript({
        transcript,
        isFinal: Boolean(result.isFinal),
        stability: result.stability,
        raw: data
      });
    });

  function recordStreamingUsage(force = false) {
    if (!pendingAudioSeconds || (!force && pendingAudioSeconds < 1)) return;
    recordTokenUsage({
      ...usage,
      feature: "stt",
      task: usage.task || "google_streaming_speech_recognition",
      provider,
      model,
      audio_seconds: pendingAudioSeconds,
      raw_usage: null,
      estimated: true
    });
    pendingAudioSeconds = 0;
  }

  return {
    write(buffer) {
      if (closed || !buffer?.length) return false;
      try {
        stream.write(buffer);
      } catch (error) {
        closed = true;
        onError(error);
        return false;
      }
      pendingAudioSeconds += buffer.length / 2 / sampleRateHertz;
      recordStreamingUsage(false);
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      recordStreamingUsage(true);
      try { stream.end(); } catch {}
    },
    isClosed() {
      return closed;
    }
  };
}

export async function googleSpeechRecognizePcm16({
  pcmBuffer,
  sampleRateHertz = 24000,
  languageCode = "en",
  audioSeconds = 0,
  usage = {},
  provider = "google",
  model = "speech-to-text-v1-latest_long"
} = {}) {
  if (!pcmBuffer?.length) return "";
  if (isDemoMode()) return "Check the battery voltage.";
  if (!config.googleSpeechApiKey) throw new Error("GOOGLE_SPEECH_API_KEY is not configured");
  assertUsageCredits(usage);

  const response = await fetch(`https://speech.googleapis.com/v1/speech:recognize?key=${encodeURIComponent(config.googleSpeechApiKey)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      config: {
        encoding: "LINEAR16",
        sampleRateHertz,
        languageCode: normalizeLanguageCode(languageCode),
        model: "latest_long",
        enableAutomaticPunctuation: true,
        speechContexts: [{ phrases: PHRASES, boost: 15 }]
      },
      audio: {
        content: pcmBuffer.toString("base64")
      }
    })
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Google Speech-to-Text failed: ${response.status} ${detail}`);
  }

  const data = await response.json();
  const transcript = (data.results || [])
    .map((result) => result.alternatives?.[0]?.transcript || "")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  recordTokenUsage({
    ...usage,
    feature: "stt",
    task: usage.task || "google_speech_recognition",
    provider,
    model,
    audio_seconds: audioSeconds || 0,
    raw_usage: null,
    estimated: true
  });

  return transcript;
}
