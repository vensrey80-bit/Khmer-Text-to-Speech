import express from "express";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { env as hfEnv, pipeline as hfPipeline } from "@huggingface/transformers";
import * as ort from "onnxruntime-node";
import { WebSocketServer, WebSocket } from "ws";
import {
  GoogleGenAI,
  LiveServerMessage,
  Modality,
  ThinkingLevel,
  Type,
} from "@google/genai";

const execFileAsync = promisify(execFile);

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === "production";

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

function isTransientUnavailable(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("503") ||
    msg.includes("UNAVAILABLE") ||
    msg.includes("high demand") ||
    msg.includes("temporarily unavailable") ||
    msg.includes("DEADLINE_EXCEEDED")
  );
}

function isQuotaExhausted(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("429") ||
    msg.includes("RESOURCE_EXHAUSTED") ||
    msg.toLowerCase().includes("quota") ||
    msg.toLowerCase().includes("rate limit")
  );
}

let hydrogenCooldownUntil = 0;
function shouldSkipHydrogen(): boolean {
  return Date.now() < hydrogenCooldownUntil;
}
function markHydrogenQuotaHit(err: unknown) {
  if (isQuotaExhausted(err)) {
    hydrogenCooldownUntil = Date.now() + 10 * 60 * 1000;
  }
}

async function withRetry<T>(fn: () => Promise<T>, retries = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isTransientUnavailable(err) || attempt === retries) {
        throw err;
      }
      const delayMs =
        700 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastErr;
}

const THAI_SCRIPT_REGEX = /[\u0E00-\u0E7F]/;

function stripThaiChars(input: string): string {
  return input
    .replace(/[\u0E00-\u0E7F]+/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

async function enforcePureKhmerNoThai(text: string): Promise<string> {
  if (!text || !THAI_SCRIPT_REGEX.test(text)) {
    return text;
  }
  const cleanupInstruction =
    "The following Khmer transcript accidentally contains Thai script/words due to speech recognition confusion. Convert or replace ALL Thai script (U+0E00–U+0E7F) into proper, natural Khmer Unicode script (អក្សរខ្មែរ) matching the intended Khmer speech context, or remove untranslatable Thai artifacts. Keep any valid English terms as English. Strictly output ZERO Thai characters. Output only the corrected Khmer text.";
  try {
    const response = await withRetry(() =>
      ai.models.generateContent({
        model: "gemini-3.5-flash-lite",
        contents: text,
        config: {
          systemInstruction: cleanupInstruction,
        },
      })
    );
    const cleaned = (response.text ?? "").trim();
    return stripThaiChars(cleaned || text);
  } catch {
    return stripThaiChars(text);
  }
}

const ALLOWED_NEURAL_VOICES = new Set(["Kore", "Zephyr", "Puck", "Charon", "Fenrir"]);

function pickPrebuiltVoice(gender?: string, preset?: string, requestedVoice?: string): string {
  if (requestedVoice && ALLOWED_NEURAL_VOICES.has(requestedVoice)) {
    return requestedVoice;
  }
  if (gender === "male") {
    if (preset === "short_reel") return "Puck";
    if (preset === "news_anchor") return "Fenrir";
    return "Charon";
  }
  if (preset === "storyteller" || preset === "short_reel") return "Zephyr";
  return "Kore";
}

function resolveTtsLanguageCode(text: string, requestedLanguage?: string): string {
  const clean = (requestedLanguage || "").trim();
  if (clean && clean !== "auto") {
    if (clean === "km") return "km-KH";
    if (clean === "en") return "en-US";
    if (clean === "zh") return "zh-CN";
    if (clean === "th") return "th-TH";
    if (clean === "vi") return "vi-VN";
    if (clean === "ko") return "ko-KR";
    if (clean === "ja") return "ja-JP";
    if (clean === "fr") return "fr-FR";
    if (clean === "es") return "es-ES";
    if (/^[a-z]{2}(-[A-Z]{2})?$/.test(clean)) return clean;
  }
  if (/[\u1780-\u17FF]/.test(text)) return "km-KH";
  if (/[\u0E00-\u0E7F]/.test(text)) return "th-TH";
  if (/[\u4E00-\u9FFF]/.test(text)) return "zh-CN";
  if (/[\uAC00-\uD7AF]/.test(text)) return "ko-KR";
  if (/[\u3040-\u30FF]/.test(text)) return "ja-JP";
  return "en-US";
}

function toFallbackLangCode(bcp47: string): string {
  const base = bcp47.split("-")[0].toLowerCase();
  if (["km", "en", "th", "vi", "ko", "ja", "fr", "es"].includes(base)) return base;
  if (base === "zh") return "zh-CN";
  return "km";
}

function getRequestOrigin(req: express.Request): string {
  const proto =
    (req.headers["x-forwarded-proto"] as string | undefined)?.split(",")[0]?.trim() ||
    req.protocol ||
    "http";
  const host =
    (req.headers["x-forwarded-host"] as string | undefined)?.split(",")[0]?.trim() ||
    req.get("host") ||
    `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function hasGeminiKey(): boolean {
  const k = process.env.GEMINI_API_KEY;
  return Boolean(k && k !== "MY_GEMINI_API_KEY");
}

// --- Azure AI Speech (Microsoft Foundry / Azure AI Services) ---

interface AzureSpeechConfig {
  key: string;
  region: string;
  customEndpoint: string | null;
}

function getAzureSpeechConfig(): AzureSpeechConfig | null {
  const key = (process.env.AZURE_SPEECH_KEY || "").trim();
  const rawRegion = (process.env.AZURE_SPEECH_REGION || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "");
  const rawEndpoint = (process.env.AZURE_SPEECH_ENDPOINT || "").trim();
  if (!key) return null;

  let customEndpoint: string | null = null;
  if (rawEndpoint) {
    try {
      const parsed = new URL(rawEndpoint);
      const host = parsed.hostname.toLowerCase();
      const allowedHost =
        host.endsWith(".cognitive.microsoft.com") ||
        host.endsWith(".cognitiveservices.azure.com") ||
        host.endsWith(".speech.microsoft.com");
      if (parsed.protocol === "https:" && allowedHost) {
        customEndpoint = parsed.origin;
      }
    } catch {
      customEndpoint = null;
    }
  }

  const validRegion = /^[a-z0-9-]+$/.test(rawRegion) ? rawRegion : "";
  if (!validRegion && !customEndpoint) return null;

  return {
    key,
    region: validRegion || "southeastasia",
    customEndpoint,
  };
}

function escapeXml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const DEFAULT_AZURE_VOICES = [
  { shortName: "km-KH-SreymomNeural", displayName: "Sreymom (ខ្មែរ · ស្រី)", locale: "km-KH", gender: "Female" },
  { shortName: "km-KH-PisethNeural", displayName: "Piseth (ខ្មែរ · ប្រុស)", locale: "km-KH", gender: "Male" },
  { shortName: "en-US-AvaMultilingualNeural", displayName: "Ava Multilingual (EN · ស្រី)", locale: "en-US", gender: "Female" },
  { shortName: "en-US-AndrewMultilingualNeural", displayName: "Andrew Multilingual (EN · ប្រុស)", locale: "en-US", gender: "Male" },
  { shortName: "en-US-JennyNeural", displayName: "Jenny (EN · ស្រី)", locale: "en-US", gender: "Female" },
  { shortName: "en-US-GuyNeural", displayName: "Guy (EN · ប្រុស)", locale: "en-US", gender: "Male" },
  { shortName: "zh-CN-XiaoxiaoNeural", displayName: "Xiaoxiao (中文 · ស្រី)", locale: "zh-CN", gender: "Female" },
  { shortName: "zh-CN-YunxiNeural", displayName: "Yunxi (中文 · ប្រុស)", locale: "zh-CN", gender: "Male" },
  { shortName: "th-TH-PremwadeeNeural", displayName: "Premwadee (ไทย · ស្រី)", locale: "th-TH", gender: "Female" },
  { shortName: "th-TH-NiwatNeural", displayName: "Niwat (ไทย · ប្រុស)", locale: "th-TH", gender: "Male" },
  { shortName: "vi-VN-HoaiMyNeural", displayName: "Hoai My (VI · ស្រី)", locale: "vi-VN", gender: "Female" },
  { shortName: "vi-VN-NamMinhNeural", displayName: "Nam Minh (VI · ប្រុស)", locale: "vi-VN", gender: "Male" },
  { shortName: "ko-KR-SunHiNeural", displayName: "SunHi (한국어 · ស្រី)", locale: "ko-KR", gender: "Female" },
  { shortName: "ko-KR-InJoonNeural", displayName: "InJoon (한국어 · ប្រុស)", locale: "ko-KR", gender: "Male" },
  { shortName: "ja-JP-NanamiNeural", displayName: "Nanami (日本語 · ស្រី)", locale: "ja-JP", gender: "Female" },
  { shortName: "ja-JP-KeitaNeural", displayName: "Keita (日本語 · ប្រុស)", locale: "ja-JP", gender: "Male" },
  { shortName: "fr-FR-DeniseNeural", displayName: "Denise (FR · ស្រី)", locale: "fr-FR", gender: "Female" },
  { shortName: "fr-FR-HenriNeural", displayName: "Henri (FR · ប្រុស)", locale: "fr-FR", gender: "Male" },
  { shortName: "es-ES-ElviraNeural", displayName: "Elvira (ES · ស្រី)", locale: "es-ES", gender: "Female" },
  { shortName: "es-ES-AlvaroNeural", displayName: "Alvaro (ES · ប្រុស)", locale: "es-ES", gender: "Male" },
];

function pickAzureVoice(languageCode: string, requestedVoice?: string, gender?: string): string {
  if (requestedVoice && /^[a-z]{2}-[A-Z]{2}-[A-Za-z0-9]+$/.test(requestedVoice)) {
    return requestedVoice;
  }
  const wantMale = gender === "male";
  const matched = DEFAULT_AZURE_VOICES.find(
    (v) =>
      v.locale.toLowerCase() === languageCode.toLowerCase() &&
      (wantMale ? v.gender === "Male" : v.gender === "Female")
  );
  if (matched) return matched.shortName;
  const localeOnly = DEFAULT_AZURE_VOICES.find(
    (v) => v.locale.toLowerCase() === languageCode.toLowerCase()
  );
  return localeOnly?.shortName || (wantMale ? "km-KH-PisethNeural" : "km-KH-SreymomNeural");
}

function buildSafeAzureSsml(params: {
  rawText: string;
  voiceName: string;
  languageCode: string;
  rate: number;
  pitchSemitones: number;
}): string {
  const safeRatePct = `${Math.round((Math.max(0.5, Math.min(2.0, params.rate)) - 1) * 100) >= 0 ? "+" : ""}${Math.round((Math.max(0.5, Math.min(2.0, params.rate)) - 1) * 100)}%`;
  const clampedSt = Math.max(-8, Math.min(8, params.pitchSemitones));
  const safePitch = `${clampedSt >= 0 ? "+" : ""}${clampedSt.toFixed(1)}st`;

  // Preserve safe <break time="...ms|s"/> markers while escaping all other text to prevent XML injection
  const withoutOuterTags = params.rawText
    .replace(/<\/?speak\b[^>]*>/gi, "")
    .replace(/<\/?voice\b[^>]*>/gi, "")
    .replace(/<\/?prosody\b[^>]*>/gi, "")
    .trim();

  const breakTokens: string[] = [];
  const tokenized = withoutOuterTags.replace(
    /<break\b[^>]*time\s*=\s*["'](\d{1,4}(?:\.\d{1,2})?(?:ms|s))["'][^>]*\/?>/gi,
    (_m, dur: string) => {
      const idx = breakTokens.length;
      breakTokens.push(`<break time="${dur}"/>`);
      return `__APSARA_BRK_${idx}__`;
    }
  );
  let escapedBody = escapeXml(tokenized);
  for (let i = 0; i < breakTokens.length; i++) {
    escapedBody = escapedBody.replace(`__APSARA_BRK_${i}__`, breakTokens[i]);
  }

  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${escapeXml(
    params.languageCode
  )}"><voice name="${escapeXml(
    params.voiceName
  )}"><prosody rate="${safeRatePct}" pitch="${safePitch}">${escapedBody}</prosody></voice></speak>`;
}

let azureVoicesCache: { expiresAt: number; voices: typeof DEFAULT_AZURE_VOICES } | null = null;

async function fetchAzureVoicesList(cfg: AzureSpeechConfig) {
  if (azureVoicesCache && Date.now() < azureVoicesCache.expiresAt) {
    return azureVoicesCache.voices;
  }
  const url = `https://${cfg.region}.tts.speech.microsoft.com/cognitiveservices/voices/list`;
  const resp = await fetch(url, {
    headers: {
      "Ocp-Apim-Subscription-Key": cfg.key,
      "User-Agent": "ApsaraVoxStudio",
    },
  });
  if (!resp.ok) {
    throw new Error(`Azure voices HTTP ${resp.status}`);
  }
  const raw = (await resp.json()) as Array<{
    ShortName?: string;
    DisplayName?: string;
    Locale?: string;
    Gender?: string;
  }>;
  const preferredLocales = new Set([
    "km-KH",
    "en-US",
    "zh-CN",
    "th-TH",
    "vi-VN",
    "ko-KR",
    "ja-JP",
    "fr-FR",
    "es-ES",
  ]);
  const filtered = raw
    .filter((v) => v.ShortName && v.Locale && preferredLocales.has(v.Locale))
    .map((v) => ({
      shortName: String(v.ShortName),
      displayName: `${v.DisplayName || v.ShortName} (${v.Locale} · ${v.Gender || "Neutral"})`,
      locale: String(v.Locale),
      gender: String(v.Gender || "Neutral"),
    }));
  const finalVoices = filtered.length > 0 ? filtered : DEFAULT_AZURE_VOICES;
  azureVoicesCache = { expiresAt: Date.now() + 60 * 60 * 1000, voices: finalVoices };
  return finalVoices;
}

async function convertBase64AudioTo16kMonoWav(
  audioBase64: string,
  mimeType: string
): Promise<Buffer> {
  const uid = crypto.randomUUID();
  const ext = mimeType.includes("webm")
    ? ".webm"
    : mimeType.includes("mp3") || mimeType.includes("mpeg")
    ? ".mp3"
    : mimeType.includes("ogg")
    ? ".ogg"
    : mimeType.includes("mp4") || mimeType.includes("m4a")
    ? ".m4a"
    : ".wav";
  const inPath = path.join(os.tmpdir(), `apsara_az_in_${uid}${ext}`);
  const outPath = path.join(os.tmpdir(), `apsara_az_out_${uid}.wav`);
  await fs.promises.writeFile(inPath, Buffer.from(audioBase64, "base64"));
  try {
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-i",
        inPath,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        outPath,
      ],
      { timeout: 30000 }
    );
    return await fs.promises.readFile(outPath);
  } finally {
    await Promise.all([
      fs.promises.unlink(inPath).catch(() => {}),
      fs.promises.unlink(outPath).catch(() => {}),
    ]);
  }
}

function formatSecondsToSrt(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const totalMs = Math.round(safe * 1000);
  const hrs = Math.floor(totalMs / 3600000);
  const mins = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(
    secs
  ).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

async function synthesizeAzureSpeech(params: {
  text: string;
  language?: string;
  voiceName?: string;
  gender?: string;
  rate?: number;
  pitchSemitones?: number;
  format?: "wav" | "mp3";
}): Promise<{ audio: Buffer; contentType: string; voiceName: string; languageCode: string }> {
  const cfg = getAzureSpeechConfig();
  if (!cfg) {
    throw new Error(
      "Azure AI Speech មិនទាន់បានកំណត់ទេ។ សូមបន្ថែម AZURE_SPEECH_KEY និង AZURE_SPEECH_REGION នៅក្នុង Settings > Secrets។"
    );
  }
  const prosody = parseSsmlOrProsody(params.text, params.rate, params.pitchSemitones);
  const rawForSsml = params.text.trim().slice(0, 3000);
  const languageCode = resolveTtsLanguageCode(prosody.text || rawForSsml, params.language);
  const voiceName = pickAzureVoice(languageCode, params.voiceName, params.gender);
  const ssml = buildSafeAzureSsml({
    rawText: rawForSsml,
    voiceName,
    languageCode,
    rate: prosody.rate,
    pitchSemitones: prosody.pitchSemitones,
  });

  const isMp3 = params.format === "mp3";
  const outputFormat = isMp3
    ? "audio-24khz-96kbitrate-mono-mp3"
    : "riff-24khz-16bit-mono-pcm";

  const url = `https://${cfg.region}.tts.speech.microsoft.com/cognitiveservices/v1`;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Ocp-Apim-Subscription-Key": cfg.key,
      "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": outputFormat,
      "User-Agent": "ApsaraVoxStudio",
    },
    body: ssml,
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(
      `Azure TTS HTTP ${resp.status}: ${errText.slice(0, 240) || resp.statusText}`
    );
  }
  const audio = Buffer.from(await resp.arrayBuffer());
  if (audio.length === 0) {
    throw new Error("Azure AI Speech returned empty audio.");
  }
  return {
    audio,
    contentType: isMp3 ? "audio/mpeg" : "audio/wav",
    voiceName,
    languageCode,
  };
}

async function transcribeWithAzureSpeech(params: {
  audioBase64: string;
  mimeType: string;
  language?: string;
  outputFormat?: "text" | "srt" | "diarization";
}): Promise<{
  text: string;
  model: string;
  segments?: {
    id: string;
    speakerId: string;
    speakerLabel: string;
    gender: "male" | "female" | "unknown";
    startSec: number;
    endSec: number;
    text: string;
  }[];
}> {
  const cfg = getAzureSpeechConfig();
  if (!cfg) {
    throw new Error(
      "Azure AI Speech មិនទាន់បានកំណត់ទេ។ សូមបន្ថែម AZURE_SPEECH_KEY និង AZURE_SPEECH_REGION នៅក្នុង Settings > Secrets។"
    );
  }
  const wav16k = await convertBase64AudioTo16kMonoWav(
    params.audioBase64,
    inferAudioMime(undefined, params.mimeType)
  );
  const locale =
    params.language && params.language !== "auto"
      ? resolveTtsLanguageCode("", params.language)
      : "km-KH";

  // 1. Try Azure Fast Transcription API (supports speaker diarization & phrase timestamps)
  if (params.outputFormat === "diarization" || params.outputFormat === "srt") {
    try {
      const fastBase =
        cfg.customEndpoint || `https://${cfg.region}.api.cognitive.microsoft.com`;
      const fastUrl = `${fastBase}/speechtotext/transcriptions:transcribe?api-version=2024-11-15`;
      const form = new FormData();
      form.append(
        "audio",
        new Blob([new Uint8Array(wav16k)], { type: "audio/wav" }),
        "audio.wav"
      );
      form.append(
        "definition",
        JSON.stringify({
          locales: params.language === "auto" ? ["km-KH", "en-US", "zh-CN", "th-TH"] : [locale],
          ...(params.outputFormat === "diarization"
            ? { diarization: { enabled: true } }
            : {}),
        })
      );
      const fastResp = await fetch(fastUrl, {
        method: "POST",
        headers: {
          "Ocp-Apim-Subscription-Key": cfg.key,
          Accept: "application/json",
        },
        body: form,
      });
      if (fastResp.ok) {
        const fastJson = (await fastResp.json()) as {
          combinedPhrases?: Array<{ text?: string }>;
          phrases?: Array<{
            speaker?: number;
            offsetMilliseconds?: number;
            durationMilliseconds?: number;
            text?: string;
          }>;
        };
        const phrases = Array.isArray(fastJson.phrases) ? fastJson.phrases : [];
        if (phrases.length > 0) {
          const segments = phrases
            .filter((p) => (p.text || "").trim().length > 0)
            .map((p, idx) => {
              const spkNum = typeof p.speaker === "number" ? p.speaker : 1;
              const startSec = Number(((p.offsetMilliseconds || 0) / 1000).toFixed(2));
              const durSec = Math.max(0.2, (p.durationMilliseconds || 1000) / 1000);
              return {
                id: `az_seg_${idx + 1}`,
                speakerId: `SPK_${spkNum}`,
                speakerLabel: `អ្នកនិយាយ ${spkNum}`,
                gender: "unknown" as const,
                startSec,
                endSec: Number((startSec + durSec).toFixed(2)),
                text: String(p.text || "").trim(),
              };
            });

          if (params.outputFormat === "srt") {
            const srtText = segments
              .map(
                (s, i) =>
                  `${i + 1}\n${formatSecondsToSrt(s.startSec)} --> ${formatSecondsToSrt(
                    s.endSec
                  )}\n${s.text}`
              )
              .join("\n\n");
            return {
              text: srtText,
              model: `azure-fast-transcribe (${locale})`,
              segments,
            };
          }

          const combined =
            segments
              .map((s) => `[${s.startSec.toFixed(1)}s–${s.endSec.toFixed(1)}s] ${s.speakerLabel}: ${s.text}`)
              .join("\n") ||
            (fastJson.combinedPhrases || []).map((c) => c.text || "").join(" ").trim();
          return {
            text: combined,
            model: `azure-fast-diarization (${locale})`,
            segments,
          };
        }
      }
    } catch {
      // Fall through cleanly to Azure Short Audio REST API
    }
  }

  // 2. Azure Speech Short Audio REST API (real-time low-latency recognition)
  const sttUrl = `https://${cfg.region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=${encodeURIComponent(
    locale
  )}&format=detailed`;
  const resp = await fetch(sttUrl, {
    method: "POST",
    headers: {
      "Ocp-Apim-Subscription-Key": cfg.key,
      "Content-Type": "audio/wav; codecs=audio/pcm; samplerate=16000",
      Accept: "application/json",
    },
    body: new Uint8Array(wav16k),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(
      `Azure STT HTTP ${resp.status}: ${errText.slice(0, 240) || resp.statusText}`
    );
  }
  const data = (await resp.json()) as {
    RecognitionStatus?: string;
    DisplayText?: string;
    Offset?: number;
    Duration?: number;
    NBest?: Array<{ Display?: string; Lexical?: string }>;
  };
  const recognizedText = (
    data.DisplayText ||
    data.NBest?.[0]?.Display ||
    data.NBest?.[0]?.Lexical ||
    ""
  ).trim();
  const startSec = Number(((data.Offset || 0) / 10_000_000).toFixed(2));
  const durSec = Math.max(0.5, (data.Duration || 10_000_000) / 10_000_000);
  return {
    text:
      params.outputFormat === "srt" && recognizedText
        ? `1\n${formatSecondsToSrt(startSec)} --> ${formatSecondsToSrt(
            startSec + durSec
          )}\n${recognizedText}`
        : recognizedText,
    model: `azure-speech-stt (${locale})`,
    segments: recognizedText
      ? [
          {
            id: "az_seg_1",
            speakerId: "SPK_1",
            speakerLabel: "អ្នកនិយាយ 1",
            gender: "unknown",
            startSec,
            endSec: Number((startSec + durSec).toFixed(2)),
            text: recognizedText,
          },
        ]
      : [],
  };
}

function inferAudioMime(filename?: string, rawMime?: string): string {
  if (rawMime && rawMime !== "application/octet-stream") {
    return rawMime.split(";")[0].trim();
  }
  const lower = (filename || "").toLowerCase();
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".m4a")) return "audio/mp4";
  if (lower.endsWith(".ogg") || lower.endsWith(".opus")) return "audio/ogg";
  if (lower.endsWith(".webm")) return "audio/webm";
  if (lower.endsWith(".flac")) return "audio/flac";
  return "audio/wav";
}

function parseMultipartForm(
  body: Buffer,
  contentType: string
): { fields: Record<string, string>; file?: { data: Buffer; filename: string; mimeType: string } } {
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!boundaryMatch) {
    throw new Error("Missing multipart boundary in Content-Type header.");
  }
  const boundaryStr = boundaryMatch[1] || boundaryMatch[2];
  const boundaryBuf = Buffer.from(`--${boundaryStr}`);
  const fields: Record<string, string> = {};
  let parsedFile: { data: Buffer; filename: string; mimeType: string } | undefined;

  let pos = body.indexOf(boundaryBuf);
  while (pos !== -1) {
    pos += boundaryBuf.length;
    if (body[pos] === 45 && body[pos + 1] === 45) break; // -- closing boundary
    if (body[pos] === 13 && body[pos + 1] === 10) pos += 2;

    const headerEnd = body.indexOf(Buffer.from("\r\n\r\n"), pos);
    if (headerEnd === -1) break;

    const headerText = body.subarray(pos, headerEnd).toString("utf8");
    const dataStart = headerEnd + 4;
    const nextBoundary = body.indexOf(boundaryBuf, dataStart);
    if (nextBoundary === -1) break;

    let dataEnd = nextBoundary;
    if (body[dataEnd - 2] === 13 && body[dataEnd - 1] === 10) {
      dataEnd -= 2;
    }
    const partData = body.subarray(dataStart, dataEnd);

    const nameMatch = headerText.match(/name="([^"]+)"/i);
    if (nameMatch) {
      const fieldName = nameMatch[1];
      const filenameMatch = headerText.match(/filename="([^"]*)"/i);
      if (filenameMatch) {
        const ctMatch = headerText.match(/content-type:\s*([^\r\n]+)/i);
        parsedFile = {
          data: partData,
          filename: filenameMatch[1] || "audio.wav",
          mimeType: inferAudioMime(filenameMatch[1], ctMatch?.[1]),
        };
      } else {
        fields[fieldName] = partData.toString("utf8");
      }
    }

    pos = nextBoundary;
  }

  return { fields, file: parsedFile };
}

const ttsWavCache = new Map<string, { wav: Buffer; provider: string; createdAt: number }>();
const ttsModelCooldownUntil = new Map<string, number>();

const MMS_KHMER_ONNX_REPO = "bernettorlando/mms-tts-khm-ONNX-q8";
const MMS_KHMER_BASE_MODEL = "facebook/mms-tts-khm";
const MMS_CACHE_DIR = path.resolve(__dirname, ".cache", "hf");
const mmsWavCache = new Map<
  string,
  { wav: Buffer; durationSec: number; createdAt: number }
>();
type MmsSynthFn = (
  text: string
) => Promise<{ audio: Float32Array | number[]; sampling_rate: number }>;
let mmsPipelinePromise: Promise<MmsSynthFn> | null = null;
let mmsLoaded = false;
let mmsLoading = false;
let mmsLastError: string | null = null;

function isMmsCachedOnDisk(): boolean {
  try {
    return fs.existsSync(
      path.join(
        MMS_CACHE_DIR,
        "bernettorlando",
        "mms-tts-khm-ONNX-q8",
        "onnx",
        "model_quantized.onnx"
      )
    );
  } catch {
    return false;
  }
}

async function getMmsKhmerPipeline(): Promise<MmsSynthFn> {
  if (!mmsPipelinePromise) {
    mmsLoading = true;
    mmsLastError = null;
    hfEnv.cacheDir = MMS_CACHE_DIR;
    hfEnv.allowRemoteModels = true;
    mmsPipelinePromise = hfPipeline("text-to-speech", MMS_KHMER_ONNX_REPO, {
      dtype: "q8",
    })
      .then((synth) => {
        mmsLoaded = true;
        mmsLoading = false;
        return synth as unknown as MmsSynthFn;
      })
      .catch((err) => {
        mmsLoaded = false;
        mmsLoading = false;
        mmsLastError = err instanceof Error ? err.message : String(err);
        mmsPipelinePromise = null;
        throw err;
      });
  }
  return mmsPipelinePromise;
}

function encodeFloat32MonoWav(samples: Float32Array, sampleRate: number): Buffer {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buffer.writeUInt16LE(2, 32); // block align
  buffer.writeUInt16LE(16, 34); // bits per sample
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] || 0));
    buffer.writeInt16LE(s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), 44 + i * 2);
  }
  return buffer;
}

function parseSsmlOrProsody(
  rawText: string,
  rateOverride?: unknown,
  pitchOverride?: unknown
): { text: string; rate: number; pitchSemitones: number } {
  let text = rawText.trim();
  let rate = 1.0;
  let pitchSemitones = 0;

  if (/<speak\b|<prosody\b/i.test(text)) {
    const prosodyMatch = text.match(/<prosody\b([^>]*)>/i);
    if (prosodyMatch) {
      const attrs = prosodyMatch[1] || "";
      const rateMatch = attrs.match(/rate\s*=\s*["']([^"']+)["']/i);
      if (rateMatch) {
        const rv = rateMatch[1].trim().toLowerCase();
        if (rv === "x-slow") rate = 0.65;
        else if (rv === "slow") rate = 0.8;
        else if (rv === "medium") rate = 1.0;
        else if (rv === "fast") rate = 1.25;
        else if (rv === "x-fast") rate = 1.5;
        else if (rv.endsWith("%")) {
          const pct = Number(rv.slice(0, -1));
          if (Number.isFinite(pct) && pct > 0) rate = pct / 100;
        } else {
          const num = Number(rv);
          if (Number.isFinite(num) && num > 0) rate = num;
        }
      }
      const pitchMatch = attrs.match(/pitch\s*=\s*["']([^"']+)["']/i);
      if (pitchMatch) {
        const pv = pitchMatch[1].trim().toLowerCase();
        if (pv === "x-low") pitchSemitones = -4;
        else if (pv === "low") pitchSemitones = -2;
        else if (pv === "medium") pitchSemitones = 0;
        else if (pv === "high") pitchSemitones = 2;
        else if (pv === "x-high") pitchSemitones = 4;
        else if (pv.endsWith("st")) {
          const st = Number(pv.slice(0, -2));
          if (Number.isFinite(st)) pitchSemitones = st;
        } else if (pv.endsWith("%")) {
          const pct = Number(pv.slice(0, -1));
          if (Number.isFinite(pct)) pitchSemitones = (pct / 100) * 6;
        }
      }
    }
    text = text
      .replace(/<break\b[^>]*\/?>/gi, "។ ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  if (rateOverride !== undefined && rateOverride !== null && rateOverride !== "") {
    const r = Number(rateOverride);
    if (Number.isFinite(r) && r > 0) rate = r;
  }
  if (pitchOverride !== undefined && pitchOverride !== null && pitchOverride !== "") {
    const p = Number(pitchOverride);
    if (Number.isFinite(p)) pitchSemitones = p;
  }

  rate = Math.max(0.5, Math.min(2.0, Number(rate.toFixed(2))));
  pitchSemitones = Math.max(-8, Math.min(8, Number(pitchSemitones.toFixed(1))));
  return { text, rate, pitchSemitones };
}

function buildFfmpegProsodyFilter(
  nativeSr: number,
  basePitchSemitones: number,
  rate: number,
  extraPitchSemitones: number
): string {
  const totalSt = Math.max(-10, Math.min(10, basePitchSemitones + extraPitchSemitones));
  const pitchFactor = Math.pow(2, totalSt / 12);
  let targetTempo = rate / pitchFactor;
  const filters: string[] = [];

  if (Math.abs(totalSt) >= 0.05) {
    filters.push(`asetrate=${nativeSr}*${pitchFactor.toFixed(5)}`);
  }
  filters.push("aresample=48000");

  // ffmpeg atempo accepts [0.5, 2.0] per stage; chain safely if outside
  while (targetTempo > 2.0) {
    filters.push("atempo=2.0");
    targetTempo /= 2.0;
  }
  while (targetTempo < 0.5) {
    filters.push("atempo=0.5");
    targetTempo /= 0.5;
  }
  if (Math.abs(targetTempo - 1.0) >= 0.01) {
    filters.push(`atempo=${targetTempo.toFixed(4)}`);
  }
  return filters.join(",");
}

async function synthesizeMetaMmsKhmer48kWav(params: {
  text: string;
  gender?: string;
  rate?: number;
  pitchSemitones?: number;
}): Promise<{ wav: Buffer; durationSec: number; sampleRateHz: 48000; rate: number; pitchSemitones: number }> {
  const prosody = parseSsmlOrProsody(params.text, params.rate, params.pitchSemitones);
  const trimmed = prosody.text.slice(0, 1500);
  if (!trimmed) {
    throw new Error("Text is required for Meta MMS Khmer synthesis.");
  }
  const genderKey = params.gender === "male" ? "male" : "default";
  const cacheKey = JSON.stringify([trimmed, genderKey, prosody.rate, prosody.pitchSemitones]);
  const cached = mmsWavCache.get(cacheKey);
  if (cached && Date.now() - cached.createdAt < 60 * 60 * 1000) {
    return {
      wav: cached.wav,
      durationSec: cached.durationSec,
      sampleRateHz: 48000,
      rate: prosody.rate,
      pitchSemitones: prosody.pitchSemitones,
    };
  }

  const synth = await getMmsKhmerPipeline();
  const chunks = splitTextForFallbackTts(trimmed, 180);
  if (chunks.length === 0) {
    throw new Error("No speakable text provided.");
  }

  const pcmParts: Float32Array[] = [];
  let nativeSr = 16000;
  for (let i = 0; i < chunks.length; i++) {
    const out = await synth(chunks[i]);
    if (Number.isFinite(out.sampling_rate) && out.sampling_rate > 0) {
      nativeSr = out.sampling_rate;
    }
    const arr =
      out.audio instanceof Float32Array
        ? out.audio
        : Float32Array.from(out.audio);
    if (arr.length > 0) {
      pcmParts.push(arr);
      if (i < chunks.length - 1) {
        pcmParts.push(new Float32Array(Math.floor(nativeSr * 0.2)));
      }
    }
  }

  const totalSamples = pcmParts.reduce((sum, p) => sum + p.length, 0);
  if (totalSamples === 0) {
    throw new Error("Meta MMS Khmer returned empty audio.");
  }

  const merged = new Float32Array(totalSamples);
  let offset = 0;
  for (const part of pcmParts) {
    merged.set(part, offset);
    offset += part.length;
  }

  const durationSec = Number((totalSamples / nativeSr).toFixed(2));
  const rawWav = encodeFloat32MonoWav(merged, nativeSr);

  const uid = crypto.randomUUID();
  const inPath = path.join(os.tmpdir(), `apsara_mms_in_${uid}.wav`);
  const outPath = path.join(os.tmpdir(), `apsara_mms_out_${uid}.wav`);
  await fs.promises.writeFile(inPath, rawWav);

  try {
    const baseSt = genderKey === "male" ? -2.2 : 0;
    const audioFilter = buildFfmpegProsodyFilter(
      nativeSr,
      baseSt,
      prosody.rate,
      prosody.pitchSemitones
    );
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-i",
        inPath,
        "-af",
        audioFilter,
        "-ac",
        "1",
        "-ar",
        "48000",
        "-c:a",
        "pcm_s16le",
        outPath,
      ],
      { timeout: 30000 }
    );
    const wav48 = await fs.promises.readFile(outPath);
    if (mmsWavCache.size >= 40) {
      const oldestKey = mmsWavCache.keys().next().value;
      if (oldestKey) mmsWavCache.delete(oldestKey);
    }
    const adjDur = Number((durationSec / prosody.rate).toFixed(2));
    mmsWavCache.set(cacheKey, {
      wav: wav48,
      durationSec: adjDur,
      createdAt: Date.now(),
    });
    return {
      wav: wav48,
      durationSec: adjDur,
      sampleRateHz: 48000,
      rate: prosody.rate,
      pitchSemitones: prosody.pitchSemitones,
    };
  } finally {
    await Promise.all([
      fs.promises.unlink(inPath).catch(() => {}),
      fs.promises.unlink(outPath).catch(() => {}),
    ]);
  }
}

const KHMER_OPEN_REPO_ID = "sengtha/khmer-tts-female-v2";
const KHMER_OPEN_ONNX_FILE = "khmer_tts_v3.onnx";
const KHMER_OPEN_META_FILE = "tts_meta.json";
const KHMER_OPEN_CACHE_DIR = path.resolve(
  __dirname,
  ".cache",
  "hf",
  "sengtha",
  "khmer-tts-female-v2"
);
const KHMER_OPEN_ONNX_PATH = path.join(KHMER_OPEN_CACHE_DIR, KHMER_OPEN_ONNX_FILE);
const KHMER_OPEN_META_PATH = path.join(KHMER_OPEN_CACHE_DIR, KHMER_OPEN_META_FILE);
const KHMER_OPEN_ONNX_URL = `https://huggingface.co/${KHMER_OPEN_REPO_ID}/resolve/main/${KHMER_OPEN_ONNX_FILE}`;
const KHMER_OPEN_META_URL = `https://huggingface.co/${KHMER_OPEN_REPO_ID}/resolve/main/${KHMER_OPEN_META_FILE}`;

interface KhmerOpenMeta {
  vocab: string[];
  add_blank: boolean;
  blank: string;
  sample_rate: number;
}

let khmerOpenSessionPromise: Promise<{
  session: ort.InferenceSession;
  meta: KhmerOpenMeta;
  idOf: Map<string, number>;
  blankId: number;
}> | null = null;
let khmerOpenLoaded = false;
let khmerOpenLoading = false;
let khmerOpenLastError: string | null = null;

const khmerOpenWavCache = new Map<
  string,
  { wav: Buffer; durationSec: number; createdAt: number }
>();

function isKhmerOpenCachedOnDisk(): boolean {
  try {
    return (
      fs.existsSync(KHMER_OPEN_ONNX_PATH) &&
      fs.existsSync(KHMER_OPEN_META_PATH) &&
      fs.statSync(KHMER_OPEN_ONNX_PATH).size > 1_000_000
    );
  } catch {
    return false;
  }
}

async function downloadFileIfMissing(url: string, destPath: string): Promise<void> {
  if (fs.existsSync(destPath) && fs.statSync(destPath).size > 0) {
    return;
  }
  await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to download ${path.basename(destPath)} (HTTP ${resp.status})`);
  }
  const arrayBuf = await resp.arrayBuffer();
  const tmpPath = `${destPath}.tmp_${crypto.randomUUID()}`;
  await fs.promises.writeFile(tmpPath, Buffer.from(arrayBuf));
  await fs.promises.rename(tmpPath, destPath);
}

async function getKhmerOpenRuntime() {
  if (!khmerOpenSessionPromise) {
    khmerOpenLoading = true;
    khmerOpenLastError = null;
    khmerOpenSessionPromise = (async () => {
      await downloadFileIfMissing(KHMER_OPEN_META_URL, KHMER_OPEN_META_PATH);
      await downloadFileIfMissing(KHMER_OPEN_ONNX_URL, KHMER_OPEN_ONNX_PATH);
      const rawMeta = await fs.promises.readFile(KHMER_OPEN_META_PATH, "utf-8");
      const meta = JSON.parse(rawMeta) as KhmerOpenMeta;
      const idOf = new Map<string, number>();
      meta.vocab.forEach((ch, idx) => idOf.set(ch, idx));
      const blankId = idOf.get(meta.blank) ?? 0;
      const session = await ort.InferenceSession.create(KHMER_OPEN_ONNX_PATH);
      khmerOpenLoaded = true;
      khmerOpenLoading = false;
      return { session, meta, idOf, blankId };
    })().catch((err) => {
      khmerOpenLoading = false;
      khmerOpenLoaded = false;
      khmerOpenLastError = err instanceof Error ? err.message : String(err);
      khmerOpenSessionPromise = null;
      throw err;
    });
  }
  return khmerOpenSessionPromise;
}

function encodeKhmerOpenTokenIds(
  text: string,
  idOf: Map<string, number>,
  addBlank: boolean,
  blankId: number
): number[] {
  const raw: number[] = [];
  for (const ch of text) {
    const id = idOf.get(ch);
    if (id !== undefined) raw.push(id);
  }
  if (raw.length === 0) return [];
  if (!addBlank) return raw;
  const out: number[] = [blankId];
  for (const id of raw) {
    out.push(id, blankId);
  }
  return out;
}

async function synthesizeKhmerOpen48kWav(params: {
  text: string;
  gender?: string;
  rate?: number;
  pitchSemitones?: number;
}): Promise<{ wav: Buffer; durationSec: number; sampleRateHz: number; rate: number; pitchSemitones: number }> {
  const prosody = parseSsmlOrProsody(params.text, params.rate, params.pitchSemitones);
  const trimmed = prosody.text;
  if (!trimmed) {
    throw new Error("No speakable text provided.");
  }
  const genderKey = params.gender === "male" ? "male" : "female";
  const cacheKey = JSON.stringify([trimmed, genderKey, prosody.rate, prosody.pitchSemitones]);
  const cached = khmerOpenWavCache.get(cacheKey);
  if (cached && Date.now() - cached.createdAt < 60 * 60 * 1000) {
    return {
      wav: cached.wav,
      durationSec: cached.durationSec,
      sampleRateHz: 48000,
      rate: prosody.rate,
      pitchSemitones: prosody.pitchSemitones,
    };
  }

  const { session, meta, idOf, blankId } = await getKhmerOpenRuntime();
  const nativeSr = Number(meta.sample_rate) || 22050;
  const chunks = splitTextForFallbackTts(trimmed, 160);
  if (chunks.length === 0) {
    throw new Error("No speakable text provided.");
  }

  const pcmParts: Float32Array[] = [];
  const outName = session.outputNames[0] || "y";

  for (let i = 0; i < chunks.length; i++) {
    const ids = encodeKhmerOpenTokenIds(
      chunks[i],
      idOf,
      Boolean(meta.add_blank),
      blankId
    );
    if (ids.length === 0) continue;
    const x = new ort.Tensor(
      "int64",
      BigInt64Array.from(ids.map((n) => BigInt(n))),
      [1, ids.length]
    );
    const xLengths = new ort.Tensor(
      "int64",
      BigInt64Array.from([BigInt(ids.length)]),
      [1]
    );
    const results = await session.run({ x, x_lengths: xLengths });
    const tensor = results[outName];
    if (!tensor || !tensor.data) continue;
    const arr =
      tensor.data instanceof Float32Array
        ? tensor.data
        : Float32Array.from(tensor.data as ArrayLike<number>);
    if (arr.length > 0) {
      pcmParts.push(arr);
      if (i < chunks.length - 1) {
        pcmParts.push(new Float32Array(Math.floor(nativeSr * 0.2)));
      }
    }
  }

  const totalSamples = pcmParts.reduce((sum, p) => sum + p.length, 0);
  if (totalSamples === 0) {
    throw new Error("Khmer-TTS Open returned empty audio.");
  }

  const merged = new Float32Array(totalSamples);
  let offset = 0;
  for (const part of pcmParts) {
    merged.set(part, offset);
    offset += part.length;
  }

  const durationSec = Number((totalSamples / nativeSr).toFixed(2));
  const rawWav = encodeFloat32MonoWav(merged, nativeSr);

  const uid = crypto.randomUUID();
  const inPath = path.join(os.tmpdir(), `apsara_kopen_in_${uid}.wav`);
  const outPath = path.join(os.tmpdir(), `apsara_kopen_out_${uid}.wav`);
  await fs.promises.writeFile(inPath, rawWav);

  try {
    const baseSt = genderKey === "male" ? -2.6 : 0;
    const audioFilter = buildFfmpegProsodyFilter(
      nativeSr,
      baseSt,
      prosody.rate,
      prosody.pitchSemitones
    );
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-i",
        inPath,
        "-af",
        audioFilter,
        "-ac",
        "1",
        "-ar",
        "48000",
        "-c:a",
        "pcm_s16le",
        outPath,
      ],
      { timeout: 30000 }
    );
    const wav48 = await fs.promises.readFile(outPath);
    if (khmerOpenWavCache.size >= 40) {
      const oldestKey = khmerOpenWavCache.keys().next().value;
      if (oldestKey) khmerOpenWavCache.delete(oldestKey);
    }
    const adjDur = Number((durationSec / prosody.rate).toFixed(2));
    khmerOpenWavCache.set(cacheKey, {
      wav: wav48,
      durationSec: adjDur,
      createdAt: Date.now(),
    });
    return {
      wav: wav48,
      durationSec: adjDur,
      sampleRateHz: 48000,
      rate: prosody.rate,
      pitchSemitones: prosody.pitchSemitones,
    };
  } finally {
    await Promise.all([
      fs.promises.unlink(inPath).catch(() => {}),
      fs.promises.unlink(outPath).catch(() => {}),
    ]);
  }
}

const KHMER_VITS_MODEL_ID = "khmerttsopensource/khmer-tts";
const KHMER_VITS_BENCHMARK = {
  baseModel: "facebook/mms-tts-khm",
  modelSizeMb: 317,
  meanRtf: 0.136,
  meanGenSec: 0.435,
  benchmarkSamples: 50,
  license: "CC-BY-NC-4.0",
};

function getKhmerVitsCandidateUrls(): string[] {
  const custom = process.env.KHMER_VITS_SERVER_URL?.trim();
  const list = [
    ...(custom ? [custom] : []),
    "http://127.0.0.1:8766",
    "http://localhost:8766",
    "http://127.0.0.1:8765",
  ];
  return Array.from(
    new Set(list.map((u) => u.replace(/\/+$/, "")).filter(Boolean))
  );
}

async function probeKhmerVitsPythonServer(): Promise<{
  online: boolean;
  baseUrl: string | null;
  model: string;
}> {
  for (const baseUrl of getKhmerVitsCandidateUrls()) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 700);
    try {
      const resp = await fetch(`${baseUrl}/health`, {
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
      if (!resp.ok) continue;
      const data = (await resp.json()) as Record<string, unknown>;
      const engine = String(data.engine || "");
      const model = String(data.model || "");
      if (
        engine.includes("khmertts-vits") ||
        model.includes("khmerttsopensource/khmer-tts") ||
        data.ok === true
      ) {
        if (
          engine.includes("khmertts-vits") ||
          model.includes("khmerttsopensource/khmer-tts")
        ) {
          return { online: true, baseUrl, model: model || KHMER_VITS_MODEL_ID };
        }
      }
    } catch {
      // try next candidate
    } finally {
      clearTimeout(timer);
    }
  }
  return { online: false, baseUrl: null, model: KHMER_VITS_MODEL_ID };
}

function extractRetryDelayMs(err: unknown): number {
  const raw = err instanceof Error ? err.message : String(err);
  const secMatch = raw.match(/retry in\s+([0-9]+(?:\.[0-9]+)?)s/i);
  if (secMatch) {
    const parsedMs = Math.ceil(Number(secMatch[1]) * 1000) + 500;
    return Math.max(5000, Math.min(90_000, parsedMs));
  }
  return 62_000;
}

function splitTextForFallbackTts(text: string, maxLen = 175): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  if (normalized.length <= maxLen) return [normalized];

  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < normalized.length) {
    if (normalized.length - cursor <= maxLen) {
      chunks.push(normalized.slice(cursor).trim());
      break;
    }
    let splitAt = -1;
    const windowStr = normalized.slice(cursor, cursor + maxLen);
    const punctIdx = Math.max(
      windowStr.lastIndexOf("។"),
      windowStr.lastIndexOf("."),
      windowStr.lastIndexOf("?"),
      windowStr.lastIndexOf("!"),
      windowStr.lastIndexOf(","),
      windowStr.lastIndexOf(" ")
    );
    if (punctIdx >= Math.floor(maxLen * 0.35)) {
      splitAt = cursor + punctIdx + 1;
    } else {
      splitAt = cursor + maxLen;
    }
    const piece = normalized.slice(cursor, splitAt).trim();
    if (piece) chunks.push(piece);
    cursor = splitAt;
  }
  return chunks.filter(Boolean);
}

async function applyFfmpegProsodyToWavBuffer(
  wavBuffer: Buffer,
  gender: string | undefined,
  rate: number,
  pitchSemitones: number,
  inputSampleRate = 24000,
  applyMaleShift = false
): Promise<Buffer> {
  const needsFilter =
    Math.abs(rate - 1.0) >= 0.01 ||
    Math.abs(pitchSemitones) >= 0.05 ||
    applyMaleShift;
  if (!needsFilter) {
    return wavBuffer;
  }
  const uid = crypto.randomUUID();
  const inPath = path.join(os.tmpdir(), `apsara_pros_in_${uid}.wav`);
  const outPath = path.join(os.tmpdir(), `apsara_pros_out_${uid}.wav`);
  await fs.promises.writeFile(inPath, wavBuffer);
  try {
    const baseSt = applyMaleShift && gender === "male" ? -2.2 : 0;
    const audioFilter = buildFfmpegProsodyFilter(
      inputSampleRate,
      baseSt,
      rate,
      pitchSemitones
    );
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-i",
        inPath,
        "-af",
        audioFilter,
        "-ac",
        "1",
        "-ar",
        "48000",
        "-c:a",
        "pcm_s16le",
        outPath,
      ],
      { timeout: 30000 }
    );
    return await fs.promises.readFile(outPath);
  } finally {
    await Promise.all([
      fs.promises.unlink(inPath).catch(() => {}),
      fs.promises.unlink(outPath).catch(() => {}),
    ]);
  }
}

async function synthesizeFallbackKeylessTtsWav(
  text: string,
  gender?: string,
  languageCode?: string,
  rate = 1.0,
  pitchSemitones = 0
): Promise<Buffer> {
  const chunks = splitTextForFallbackTts(text, 175);
  if (chunks.length === 0) {
    throw new Error("Text is empty for fallback TTS.");
  }

  const uid = crypto.randomUUID();
  const tempFiles: string[] = [];
  const concatListPath = path.join(os.tmpdir(), `apsara_concat_${uid}.txt`);
  const outWavPath = path.join(os.tmpdir(), `apsara_tts_fb_${uid}.wav`);

  try {
    const chunkPaths: string[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const piece = chunks[i];
      const resolvedLang = resolveTtsLanguageCode(piece, languageCode);
      const tl = toFallbackLangCode(resolvedLang);
      const url = `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${tl}&q=${encodeURIComponent(
        piece
      )}`;
      const resp = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0" },
      });
      if (!resp.ok) {
        throw new Error(`Fallback TTS HTTP ${resp.status}`);
      }
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.length === 0) continue;
      const chunkPath = path.join(os.tmpdir(), `apsara_tts_part_${uid}_${i}.mp3`);
      await fs.promises.writeFile(chunkPath, buf);
      tempFiles.push(chunkPath);
      chunkPaths.push(chunkPath);
    }

    if (chunkPaths.length === 0) {
      throw new Error("Fallback TTS returned empty audio.");
    }

    const baseSt = gender === "male" ? -2.2 : 0;
    const audioFilter = buildFfmpegProsodyFilter(24000, baseSt, rate, pitchSemitones);

    if (chunkPaths.length === 1) {
      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-i",
          chunkPaths[0],
          "-af",
          audioFilter,
          "-ac",
          "1",
          "-ar",
          "48000",
          "-c:a",
          "pcm_s16le",
          outWavPath,
        ],
        { timeout: 30000 }
      );
    } else {
      const listContent = chunkPaths
        .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
        .join("\n");
      await fs.promises.writeFile(concatListPath, listContent, "utf8");
      tempFiles.push(concatListPath);
      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          concatListPath,
          "-af",
          audioFilter,
          "-ac",
          "1",
          "-ar",
          "48000",
          "-c:a",
          "pcm_s16le",
          outWavPath,
        ],
        { timeout: 45000 }
      );
    }

    tempFiles.push(outWavPath);
    return await fs.promises.readFile(outWavPath);
  } finally {
    await Promise.all(
      tempFiles.map((f) => fs.promises.unlink(f).catch(() => {}))
    );
  }
}

async function synthesizeGeminiAudio(params: {
  text: string;
  gender?: string;
  preset?: string;
  style?: string;
  language?: string;
  voiceName?: string;
  voiceDesignPrompt?: string;
  rate?: number;
  pitchSemitones?: number;
}): Promise<{ wav: Buffer; provider: string; rate: number; pitchSemitones: number; languageCode: string; voiceName: string }> {
  const prosody = parseSsmlOrProsody(params.text, params.rate, params.pitchSemitones);
  const trimmedText = prosody.text.trim().slice(0, 1500);
  if (!trimmedText) {
    throw new Error("Text is empty after parsing SSML.");
  }
  const voiceName = pickPrebuiltVoice(params.gender, params.preset, params.voiceName);
  const baseStyle =
    params.style && params.style.trim()
      ? params.style.trim()
      : "Clear, natural pronunciation, steady pace";
  const personaDesign = (params.voiceDesignPrompt || "").trim();
  const cleanStyle = personaDesign ? `${personaDesign}. ${baseStyle}` : baseStyle;
  const languageCode = resolveTtsLanguageCode(trimmedText, params.language);

  const cacheKey = JSON.stringify([
    trimmedText,
    params.gender ?? "",
    params.preset ?? "",
    voiceName,
    cleanStyle,
    languageCode,
    prosody.rate,
    prosody.pitchSemitones,
  ]);
  const cached = ttsWavCache.get(cacheKey);
  if (cached && Date.now() - cached.createdAt < 30 * 60 * 1000) {
    return {
      wav: cached.wav,
      provider: cached.provider,
      rate: prosody.rate,
      pitchSemitones: prosody.pitchSemitones,
      languageCode,
      voiceName,
    };
  }

  // Prefer flagship gemini-3.8-flash-tts when a Custom Neural Voice persona design is provided
  const candidateModels = personaDesign
    ? ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"]
    : ["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"];

  let lastError: unknown = null;
  const now = Date.now();

  if (hasGeminiKey()) {
    for (const model of candidateModels) {
      const cooldownUntil = ttsModelCooldownUntil.get(model) ?? 0;
      if (now < cooldownUntil) {
        continue;
      }

      try {
        const interaction = await ttsAi.interactions.create({
          model,
          input: [
            {
              type: "text",
              text: trimmedText,
              annotations: [
                {
                  type: "speech_metadata",
                  style: cleanStyle,
                },
              ],
            },
          ],
          response_format: { type: "audio" },
          generation_config: {
            speech_config: [
              {
                language: languageCode,
                voice: voiceName,
              },
            ],
          },
          store: false,
        });

        const base64Audio = interaction.output_audio?.data;
        if (!base64Audio) {
          lastError = new Error("No audio payload returned from speech synthesizer.");
          continue;
        }

        const rawWavBuffer = Buffer.from(base64Audio, "base64");
        if (rawWavBuffer.length === 0) {
          lastError = new Error("Empty WAV buffer returned from speech synthesizer.");
          continue;
        }

        const wavBuffer = await applyFfmpegProsodyToWavBuffer(
          rawWavBuffer,
          params.gender,
          prosody.rate,
          prosody.pitchSemitones,
          24000,
          false
        );

        if (ttsWavCache.size >= 60) {
          const oldestKey = ttsWavCache.keys().next().value;
          if (oldestKey) ttsWavCache.delete(oldestKey);
        }
        ttsWavCache.set(cacheKey, {
          wav: wavBuffer,
          provider: model,
          createdAt: Date.now(),
        });
        return {
          wav: wavBuffer,
          provider: model,
          rate: prosody.rate,
          pitchSemitones: prosody.pitchSemitones,
          languageCode,
          voiceName,
        };
      } catch (error) {
        lastError = error;
        const msg = error instanceof Error ? error.message : String(error);
        const isBillingOrPermission =
          msg.includes("403") ||
          msg.includes("PERMISSION_DENIED") ||
          msg.toLowerCase().includes("free tier is not available") ||
          msg.toLowerCase().includes("set up billing");
        if (isBillingOrPermission) {
          ttsModelCooldownUntil.set(model, Date.now() + 10 * 60 * 1000);
          continue;
        }
        const isQuotaOrRate =
          msg.includes("429") ||
          msg.includes("RESOURCE_EXHAUSTED") ||
          msg.toLowerCase().includes("quota") ||
          msg.toLowerCase().includes("rate limit");
        if (isQuotaOrRate) {
          ttsModelCooldownUntil.set(
            model,
            Date.now() + extractRetryDelayMs(error)
          );
          continue;
        }
        const isTransient =
          msg.includes("503") ||
          msg.includes("UNAVAILABLE") ||
          msg.includes("high demand");
        if (!isTransient) break;
      }
    }
  }

  // Automatic zero-quota fallback when Gemini TTS Free Tier is unavailable or exhausted
  try {
    const fallbackWav = await synthesizeFallbackKeylessTtsWav(
      trimmedText,
      params.gender,
      languageCode,
      prosody.rate,
      prosody.pitchSemitones
    );
    if (ttsWavCache.size >= 60) {
      const oldestKey = ttsWavCache.keys().next().value;
      if (oldestKey) ttsWavCache.delete(oldestKey);
    }
    ttsWavCache.set(cacheKey, {
      wav: fallbackWav,
      provider: "keyless-fallback",
      createdAt: Date.now(),
    });
    return {
      wav: fallbackWav,
      provider: "keyless-fallback",
      rate: prosody.rate,
      pitchSemitones: prosody.pitchSemitones,
      languageCode,
      voiceName,
    };
  } catch {
    throw lastError instanceof Error
      ? lastError
      : new Error("Failed to synthesize Khmer audio preview.");
  }
}

interface DialogueLineInput {
  speaker: string;
  gender?: string;
  voice?: string;
  text: string;
  style?: string;
  language?: string;
}

async function synthesizeMultiSpeakerDialogueWav(params: {
  lines: DialogueLineInput[];
  rate?: number;
  pitchSemitones?: number;
}): Promise<{ wav: Buffer; provider: string; speakerCount: number }> {
  const validLines = params.lines
    .map((l) => ({
      speaker: (l.speaker || "Speaker 1").trim().slice(0, 40),
      gender: l.gender === "male" ? "male" : "female",
      voice: l.voice,
      style: (l.style || "Natural conversational tone").trim(),
      language: l.language,
      text: parseSsmlOrProsody(l.text || "").text.trim().slice(0, 400),
    }))
    .filter((l) => l.text.length > 0)
    .slice(0, 16);

  if (validLines.length === 0) {
    throw new Error("No valid dialogue lines provided.");
  }

  const malePool = ["Charon", "Puck", "Fenrir"];
  const femalePool = ["Kore", "Zephyr"];
  let maleIdx = 0;
  let femaleIdx = 0;
  const speakerVoiceMap = new Map<string, string>();
  const speakerGenderMap = new Map<string, string>();

  for (const line of validLines) {
    if (!speakerVoiceMap.has(line.speaker)) {
      let chosen = line.voice && ALLOWED_NEURAL_VOICES.has(line.voice) ? line.voice : "";
      if (!chosen) {
        if (line.gender === "male") {
          chosen = malePool[maleIdx % malePool.length];
          maleIdx += 1;
        } else {
          chosen = femalePool[femaleIdx % femalePool.length];
          femaleIdx += 1;
        }
      }
      speakerVoiceMap.set(line.speaker, chosen);
      speakerGenderMap.set(line.speaker, line.gender);
    }
  }

  const rate = Math.max(0.5, Math.min(2.0, Number(params.rate ?? 1.0) || 1.0));
  const pitchSt = Math.max(-8, Math.min(8, Number(params.pitchSemitones ?? 0) || 0));

  // Prefer flagship gemini-3.8-flash-tts multi-speaker synthesis for natural turn-taking
  const cooldownUntil = ttsModelCooldownUntil.get("gemini-3.8-flash-tts") ?? 0;
  if (hasGeminiKey() && Date.now() >= cooldownUntil && speakerVoiceMap.size <= 6) {
    try {
      const speakersConfig = Array.from(speakerVoiceMap.entries()).map(
        ([speaker, voice]) => ({ speaker, voice })
      );
      const inputBlocks = validLines.map((line) => ({
        type: "text" as const,
        text: `${line.speaker}: ${line.text}`,
        annotations: [
          {
            type: "speech_metadata" as const,
            speaker: line.speaker,
            style: line.style,
          },
        ],
      }));
      const interaction = await ttsAi.interactions.create({
        model: "gemini-3.8-flash-tts",
        input: inputBlocks,
        response_format: { type: "audio" },
        generation_config: {
          speech_config: {
            speakers: speakersConfig,
          },
        },
        store: false,
      });
      const base64Audio = interaction.output_audio?.data;
      if (base64Audio) {
        const rawWav = Buffer.from(base64Audio, "base64");
        if (rawWav.length > 0) {
          const finalWav = await applyFfmpegProsodyToWavBuffer(
            rawWav,
            undefined,
            rate,
            pitchSt,
            24000,
            false
          );
          return {
            wav: finalWav,
            provider: "gemini-3.8-flash-tts",
            speakerCount: speakerVoiceMap.size,
          };
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("403") || msg.includes("429") || msg.includes("PERMISSION_DENIED") || msg.includes("RESOURCE_EXHAUSTED")) {
        ttsModelCooldownUntil.set("gemini-3.8-flash-tts", Date.now() + 10 * 60 * 1000);
      }
    }
  }

  // Seamless turn-by-turn concatenation fallback using per-speaker voice + gender
  const uid = crypto.randomUUID();
  const tempFiles: string[] = [];
  const concatListPath = path.join(os.tmpdir(), `apsara_dlg_list_${uid}.txt`);
  const outWavPath = path.join(os.tmpdir(), `apsara_dlg_out_${uid}.wav`);
  try {
    const partPaths: string[] = [];
    for (let i = 0; i < validLines.length; i++) {
      const line = validLines[i];
      const assignedVoice = speakerVoiceMap.get(line.speaker);
      const assignedGender = speakerGenderMap.get(line.speaker);
      const { wav } = await synthesizeGeminiAudio({
        text: line.text,
        gender: assignedGender,
        voiceName: assignedVoice,
        language: line.language,
        style: line.style,
        rate,
        pitchSemitones: pitchSt,
      });
      const p = path.join(os.tmpdir(), `apsara_dlg_part_${uid}_${i}.wav`);
      await fs.promises.writeFile(p, wav);
      tempFiles.push(p);
      partPaths.push(p);
    }

    const silencePath = path.join(os.tmpdir(), `apsara_dlg_sil_${uid}.wav`);
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=48000:cl=mono",
        "-t",
        "0.25",
        "-c:a",
        "pcm_s16le",
        silencePath,
      ],
      { timeout: 15000 }
    );
    tempFiles.push(silencePath);

    const normParts: string[] = [];
    for (let i = 0; i < partPaths.length; i++) {
      const normPath = path.join(os.tmpdir(), `apsara_dlg_norm_${uid}_${i}.wav`);
      await execFileAsync(
        "ffmpeg",
        ["-y", "-i", partPaths[i], "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", normPath],
        { timeout: 20000 }
      );
      tempFiles.push(normPath);
      normParts.push(normPath);
      if (i < partPaths.length - 1) {
        normParts.push(silencePath);
      }
    }

    const listText = normParts
      .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
      .join("\n");
    await fs.promises.writeFile(concatListPath, listText, "utf8");
    tempFiles.push(concatListPath);

    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        concatListPath,
        "-ac",
        "1",
        "-ar",
        "48000",
        "-c:a",
        "pcm_s16le",
        outWavPath,
      ],
      { timeout: 45000 }
    );
    tempFiles.push(outWavPath);
    const merged = await fs.promises.readFile(outWavPath);
    return {
      wav: merged,
      provider: "multi-speaker-stitch",
      speakerCount: speakerVoiceMap.size,
    };
  } finally {
    await Promise.all(tempFiles.map((f) => fs.promises.unlink(f).catch(() => {})));
  }
}

async function transcribeWithGemini(params: {
  audioBase64: string;
  mimeType: string;
  language?: string;
  outputFormat?: "text" | "srt";
}): Promise<{ text: string; model: string }> {
  const langLabel =
    params.language === "en"
      ? "English"
      : params.language === "zh"
      ? "Chinese"
      : params.language === "th"
      ? "Thai"
      : params.language === "vi"
      ? "Vietnamese"
      : params.language === "ko"
      ? "Korean"
      : params.language === "ja"
      ? "Japanese"
      : params.language === "fr"
      ? "French"
      : params.language === "es"
      ? "Spanish"
      : params.language === "auto"
      ? "the spoken language accurately (preserve Khmer script if Khmer is spoken)"
      : "Khmer (ភាសាខ្មែរ, preserving exact Khmer script, spelling, and punctuation ។ ៕)";

  const prompt =
    params.outputFormat === "srt"
      ? `Transcribe this audio accurately in ${langLabel}. Output valid SRT subtitle blocks with accurate timestamps (HH:MM:SS,mmm --> HH:MM:SS,mmm). Return only the SRT content with no markdown fences.`
      : `Transcribe this audio verbatim in ${langLabel}. Preserve natural spacing and Khmer punctuation where appropriate. Return only the transcription text without commentary.`;

  const resolvedMime = inferAudioMime(undefined, params.mimeType);
  let lastError: unknown = null;

  // 1. Primary: gemini-3.5-transcribe via v1beta Interactions API
  try {
    const interaction = await ttsAi.interactions.create({
      model: "gemini-3.5-transcribe",
      input: [
        {
          type: "audio",
          data: params.audioBase64,
          mime_type: resolvedMime,
        },
        {
          type: "text",
          text: prompt,
        },
      ],
      store: false,
    });
    const out = (interaction.output_text ?? "").trim();
    if (out) {
      return { text: out, model: "gemini-3.5-transcribe" };
    }
    lastError = new Error("Empty transcription returned by gemini-3.5-transcribe.");
  } catch (error) {
    lastError = error;
  }

  // 2. Secondary fallback: gemini-4-hydrogen via Interactions API
  try {
    const interaction = await ai.interactions.create({
      model: "gemini-4-hydrogen",
      input: [
        {
          type: "audio",
          data: params.audioBase64,
          mime_type: resolvedMime,
        },
        {
          type: "text",
          text: prompt,
        },
      ],
      store: false,
    });
    const out = (interaction.output_text ?? "").trim();
    if (out) {
      return { text: out, model: "gemini-4-hydrogen" };
    }
    lastError = new Error("Empty transcription returned by gemini-4-hydrogen.");
  } catch (error) {
    lastError = error;
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Audio transcription failed.");
}

async function convertAudioBuffer(
  inputBuffer: Buffer,
  targetFormat: "mp3" | "wav",
  inputExt = ".bin"
): Promise<Buffer> {
  const uid = crypto.randomUUID();
  const safeExt = inputExt.startsWith(".") ? inputExt : `.${inputExt}`;
  const inPath = path.join(os.tmpdir(), `apsara_in_${uid}${safeExt}`);
  const outPath = path.join(os.tmpdir(), `apsara_out_${uid}.${targetFormat}`);
  await fs.promises.writeFile(inPath, inputBuffer);

  try {
    const args =
      targetFormat === "mp3"
        ? ["-y", "-i", inPath, "-vn", "-c:a", "libmp3lame", "-b:a", "192k", "-ar", "48000", outPath]
        : ["-y", "-i", inPath, "-vn", "-c:a", "pcm_s16le", "-ar", "48000", outPath];
    await execFileAsync("ffmpeg", args, { timeout: 30000 });
    return await fs.promises.readFile(outPath);
  } finally {
    await Promise.all([
      fs.promises.unlink(inPath).catch(() => {}),
      fs.promises.unlink(outPath).catch(() => {}),
    ]);
  }
}

function formatUpstreamError(err: unknown, fallback: string): { status: number; message: string } {
  let message = fallback;
  let status = 502;
  if (err instanceof Error) {
    message = err.message;
    try {
      const parsed = JSON.parse(err.message);
      if (parsed?.error?.message) message = parsed.error.message;
      if (parsed?.error?.code === 429) status = 429;
      else if (parsed?.error?.code === 503) status = 503;
    } catch {
      if (
        err.message.includes("429") ||
        err.message.includes("RESOURCE_EXHAUSTED") ||
        err.message.toLowerCase().includes("quota")
      ) {
        status = 429;
      } else if (err.message.includes("503") || err.message.includes("UNAVAILABLE")) {
        status = 503;
      }
    }
  }
  return { status, message };
}

async function createApp() {
  const app = express();
  app.set("trust proxy", true);

  app.use((req, res, next) => {
    if (
      req.path.startsWith("/.well-known/") ||
      req.path.startsWith("/api/") ||
      req.path.startsWith("/v1/")
    ) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
      res.setHeader(
        "Access-Control-Expose-Headers",
        "X-Apsara-Engine, X-Apsara-Model, X-Apsara-Sample-Rate, X-Apsara-Duration-Sec, X-Apsara-Fallback-Reason, X-Apsara-Rate, X-Apsara-Pitch-St"
      );
      if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  app.use(express.json({ limit: "50mb" }));

  const buildDiscoveryPayload = (req: express.Request) => {
    const origin = getRequestOrigin(req);
    const geminiReady = hasGeminiKey();
    const azureCfg = getAzureSpeechConfig();
    const azureReady = Boolean(azureCfg);
    return {
      service: "ApsaraVox Studio",
      protocolVersion: "1.0.0",
      mode: "web-bridge",
      baseUrl: origin,
      openaiBaseUrl: `${origin}/v1`,
      localDefaultUrl: "http://127.0.0.1:8765",
      mdnsServiceType: "_apsaravox._tcp.local.",
      capabilities: {
        tts: true,
        stt: true,
        azureSpeech: azureReady,
        liveVoiceTyping: true,
        liveTranscribeWs: true,
        ssmlProsody: true,
        customNeuralVoice: true,
        multiSpeakerDialogue: true,
        speakerDiarization: true,
        khmerPolish: true,
        voiceCloning: "local-voxcpm2",
        streaming: true,
      },
      endpoints: {
        discover: `${origin}/.well-known/apsaravox.json`,
        health: `${origin}/api/health`,
        voices: `${origin}/api/catalog`,
        azureStatus: `${origin}/api/azure-speech/status`,
        azureVoices: `${origin}/api/azure-speech/voices`,
        ttsAzure: `${origin}/api/tts/azure`,
        sttAzure: `${origin}/api/stt/azure`,
        ttsPreview: `${origin}/api/tts/listen`,
        ttsDialogue: `${origin}/api/tts/dialogue`,
        ttsKhmerOpen: `${origin}/api/tts/khmer-open`,
        ttsKhmerOpenStatus: `${origin}/api/tts/khmer-open/status`,
        ttsMms: `${origin}/api/tts/mms`,
        ttsMmsStatus: `${origin}/api/tts/mms/status`,
        ttsVitsKhmer: `${origin}/api/tts/vits-khmer`,
        ttsVitsKhmerStatus: `${origin}/api/tts/vits-khmer/status`,
        audioConvert: `${origin}/api/audio/convert`,
        sttTranscribe: `${origin}/api/stt/transcribe`,
        liveTranscribeWs: `/api/live-transcribe`,
        analyzeSpeakers: `${origin}/api/analyze-speakers`,
        openaiSpeech: `${origin}/v1/audio/speech`,
        openaiTranscriptions: `${origin}/v1/audio/transcriptions`,
        openaiModels: `${origin}/v1/models`,
      },
      engines: {
        tts: [
          {
            id: "azure-speech",
            name: "Azure AI Speech (Microsoft Foundry · SSML · km-KH Neural)",
            available: azureReady,
            local: false,
          },
          {
            id: "khmer-tts-open",
            name: "Khmer-TTS Open (Offline · sengtha/khmer-tts-female-v2 ONNX · 48kHz)",
            available: true,
            local: true,
          },
          {
            id: "khmertts-vits-cpu",
            name: "Khmer VITS CPU (khmerttsopensource/khmer-tts · auto bridge + local VITS ONNX)",
            available: true,
            local: true,
          },
          {
            id: "mms-tts-khm",
            name: "Meta MMS Khmer · 48kHz Local · Free",
            available: true,
            local: true,
          },
          { id: "gemini-preview", name: "Gemini Neural TTS (3.8 Flash / Lite)", available: geminiReady, local: false },
          { id: "voxcpm2", name: "VoxCPM2 23 Apsara Cloner (via Local Server)", available: false, local: true },
        ],
        stt: [
          { id: "azure", name: "Azure AI Speech STT (Fast Transcription + Diarization)", available: azureReady, local: false },
          { id: "gemini", name: "Gemini Audio Transcription (3.5 Transcribe + Live)", available: geminiReady, local: false },
          { id: "whisper", name: "Faster-Whisper (via Local Server / Offline)", available: false, local: true },
          { id: "mms", name: "Meta MMS-1B-All Khmer (via Local Server / Offline)", available: false, local: true },
        ],
      },
    };
  };

  app.get("/.well-known/apsaravox.json", (req, res) => {
    res.json(buildDiscoveryPayload(req));
  });

  app.get("/api/discover", (req, res) => {
    res.json(buildDiscoveryPayload(req));
  });

  app.get("/api/health", (_req, res) => {
    const ready = hasGeminiKey();
    res.json({
      ok: true,
      mode: "local-zero-api-key",
      khmerOpenReady: true,
      khmerOpenCached: isKhmerOpenCachedOnDisk(),
      khmerOpenLoaded,
      mmsKhmerLocalReady: true,
      mmsKhmerCached: isMmsCachedOnDisk(),
      mmsKhmerLoaded: mmsLoaded,
      ttsPreviewReady: ready,
      sttGeminiReady: ready,
    });
  });

  app.get("/api/catalog", (_req, res) => {
    try {
      const assetsDir = path.resolve(__dirname, "public", "assets", "aistudio");
      const voicesManifest = JSON.parse(
        fs.readFileSync(path.join(assetsDir, "voices-manifest_0c1e0dff.json"), "utf-8")
      );
      const voicePresets = JSON.parse(
        fs.readFileSync(path.join(assetsDir, "voice_presets_d9d76a60.json"), "utf-8")
      );
      const sampleStoryboard = JSON.parse(
        fs.readFileSync(path.join(assetsDir, "sample_storyboard_e156eaf0.json"), "utf-8")
      );

      res.json({
        voicesManifest,
        voicePresets,
        sampleStoryboard,
      });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : "Failed to load unified catalog.",
      });
    }
  });

  app.get("/v1/models", (_req, res) => {
    res.json({
      object: "list",
      data: [
        { id: "khmer-tts-open", object: "model", owned_by: "apsaravox-offline-onnx" },
        { id: "khmertts-vits-cpu", object: "model", owned_by: "apsaravox-local" },
        { id: "mms-tts-khm", object: "model", owned_by: "apsaravox-local" },
        { id: "gemini-3.5-transcribe", object: "model", owned_by: "apsaravox-cloud" },
        { id: "gemini-3.8-flash-lite-tts", object: "model", owned_by: "apsaravox-cloud" },
        { id: "whisper-large-v3", object: "model", owned_by: "apsaravox-local-required" },
        { id: "mms-1b-all", object: "model", owned_by: "apsaravox-local-required" },
        { id: "voxcpm2", object: "model", owned_by: "apsaravox-local-required" },
      ],
    });
  });

  app.get("/api/tts/khmer-open/status", (_req, res) => {
    res.json({
      ok: true,
      available: true,
      loaded: khmerOpenLoaded,
      loading: khmerOpenLoading,
      cachedOnDisk: isKhmerOpenCachedOnDisk(),
      model: KHMER_OPEN_REPO_ID,
      onnxFile: KHMER_OPEN_ONNX_FILE,
      nativeSampleRateHz: 22050,
      sampleRateHz: 48000,
      local: true,
      offline: true,
      free: true,
      license: "CC-BY-SA-4.0",
      corpus: "DDD-Cambodia (~727h)",
      error: khmerOpenLastError,
    });
  });

  app.post("/api/tts/khmer-open", async (req, res) => {
    const { text, gender, format, rate, pitchSemitones } = req.body ?? {};
    if (typeof text !== "string" || !text.trim()) {
      res.status(400).json({ error: "Text is required for Khmer-TTS Open synthesis." });
      return;
    }

    try {
      const result = await synthesizeKhmerOpen48kWav({
        text,
        gender: typeof gender === "string" ? gender : undefined,
        rate: rate !== undefined ? Number(rate) : undefined,
        pitchSemitones: pitchSemitones !== undefined ? Number(pitchSemitones) : undefined,
      });
      res.setHeader("X-Apsara-Engine", "khmer-tts-open-offline");
      res.setHeader("X-Apsara-Model", KHMER_OPEN_REPO_ID);
      res.setHeader("X-Apsara-Sample-Rate", String(result.sampleRateHz));
      res.setHeader("X-Apsara-Duration-Sec", String(result.durationSec));
      res.setHeader("X-Apsara-Rate", String(result.rate));
      res.setHeader("X-Apsara-Pitch-St", String(result.pitchSemitones));
      res.setHeader("Cache-Control", "no-store");

      if (format === "mp3") {
        const mp3Buffer = await convertAudioBuffer(result.wav, "mp3", ".wav");
        res.setHeader("Content-Type", "audio/mpeg");
        res.send(mp3Buffer);
        return;
      }
      res.setHeader("Content-Type", "audio/wav");
      res.send(result.wav);
    } catch (error) {
      res.status(500).json({
        error:
          error instanceof Error
            ? error.message
            : "Khmer-TTS Open offline synthesis failed.",
      });
    }
  });

  app.get("/api/tts/mms/status", (_req, res) => {
    res.json({
      ok: true,
      available: true,
      loaded: mmsLoaded,
      loading: mmsLoading,
      cachedOnDisk: isMmsCachedOnDisk(),
      model: MMS_KHMER_ONNX_REPO,
      baseModel: MMS_KHMER_BASE_MODEL,
      sampleRateHz: 48000,
      local: true,
      free: true,
      error: mmsLastError,
    });
  });

  app.post("/api/tts/mms", async (req, res) => {
    const { text, gender, format, rate, pitchSemitones } = req.body ?? {};
    if (typeof text !== "string" || !text.trim()) {
      res.status(400).json({ error: "Text is required for Meta MMS Khmer synthesis." });
      return;
    }

    try {
      const result = await synthesizeMetaMmsKhmer48kWav({
        text,
        gender: typeof gender === "string" ? gender : undefined,
        rate: rate !== undefined ? Number(rate) : undefined,
        pitchSemitones: pitchSemitones !== undefined ? Number(pitchSemitones) : undefined,
      });
      res.setHeader("X-Apsara-Engine", "meta-mms-khmer-local");
      res.setHeader("X-Apsara-Model", MMS_KHMER_BASE_MODEL);
      res.setHeader("X-Apsara-Sample-Rate", String(result.sampleRateHz));
      res.setHeader("X-Apsara-Duration-Sec", String(result.durationSec));
      res.setHeader("X-Apsara-Rate", String(result.rate));
      res.setHeader("X-Apsara-Pitch-St", String(result.pitchSemitones));
      res.setHeader("Cache-Control", "no-store");

      if (format === "mp3") {
        const mp3Buffer = await convertAudioBuffer(result.wav, "mp3", ".wav");
        res.setHeader("Content-Type", "audio/mpeg");
        res.send(mp3Buffer);
        return;
      }
      res.setHeader("Content-Type", "audio/wav");
      res.send(result.wav);
    } catch (error) {
      res.status(500).json({
        error:
          error instanceof Error
            ? error.message
            : "Meta MMS Khmer local synthesis failed.",
      });
    }
  });

  app.get("/api/tts/vits-khmer/status", async (_req, res) => {
    const probed = await probeKhmerVitsPythonServer();
    res.json({
      ok: true,
      available: true,
      pythonServerOnline: probed.online,
      pythonServerUrl: probed.baseUrl,
      model: probed.model,
      fallbackAvailable: true,
      fallbackModel: MMS_KHMER_ONNX_REPO,
      sampleRateHz: 48000,
      local: true,
      free: true,
      benchmark: KHMER_VITS_BENCHMARK,
      runCommand: "python scripts/khmer_vits_tts.py --serve --port 8766",
    });
  });

  app.post("/api/tts/vits-khmer", async (req, res) => {
    const { text, gender, format } = req.body ?? {};
    if (typeof text !== "string" || !text.trim()) {
      res.status(400).json({ error: "Text is required for Khmer VITS synthesis." });
      return;
    }

    // 1. Auto-forward to local Python khmerttsopensource/khmer-tts runner if online
    const probed = await probeKhmerVitsPythonServer();
    if (probed.online && probed.baseUrl) {
      try {
        const pyRes = await fetch(`${probed.baseUrl}/tts`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text,
            gender: typeof gender === "string" ? gender : undefined,
            engine: "khmertts-vits-cpu",
            model: KHMER_VITS_MODEL_ID,
            target_sr: 48000,
          }),
        });
        if (pyRes.ok) {
          const wavBuf = Buffer.from(await pyRes.arrayBuffer());
          if (wavBuf.length > 0) {
            res.setHeader("X-Apsara-Engine", "khmertts-vits-local");
            res.setHeader("X-Apsara-Model", KHMER_VITS_MODEL_ID);
            res.setHeader(
              "X-Apsara-Sample-Rate",
              pyRes.headers.get("x-apsara-sample-rate") || "48000"
            );
            const dur = pyRes.headers.get("x-apsara-duration-sec");
            if (dur) res.setHeader("X-Apsara-Duration-Sec", dur);
            res.setHeader("Cache-Control", "no-store");
            if (format === "mp3") {
              const mp3Buf = await convertAudioBuffer(wavBuf, "mp3", ".wav");
              res.setHeader("Content-Type", "audio/mpeg");
              res.send(mp3Buf);
              return;
            }
            res.setHeader("Content-Type", "audio/wav");
            res.send(wavBuf);
            return;
          }
        }
      } catch {
        // Fall through to local VITS ONNX base engine
      }
    }

    // 2. Honest fallback to built-in local VITS ONNX (facebook/mms-tts-khm quantized, 48kHz)
    try {
      const { rate, pitchSemitones } = req.body ?? {};
      const result = await synthesizeMetaMmsKhmer48kWav({
        text,
        gender: typeof gender === "string" ? gender : undefined,
        rate: rate !== undefined ? Number(rate) : undefined,
        pitchSemitones: pitchSemitones !== undefined ? Number(pitchSemitones) : undefined,
      });
      res.setHeader("X-Apsara-Engine", "meta-mms-vits-onnx-fallback");
      res.setHeader("X-Apsara-Model", MMS_KHMER_BASE_MODEL);
      res.setHeader("X-Apsara-Sample-Rate", String(result.sampleRateHz));
      res.setHeader("X-Apsara-Duration-Sec", String(result.durationSec));
      res.setHeader("X-Apsara-Rate", String(result.rate));
      res.setHeader("X-Apsara-Pitch-St", String(result.pitchSemitones));
      res.setHeader("X-Apsara-Fallback-Reason", "python-vits-server-offline");
      res.setHeader("Cache-Control", "no-store");

      if (format === "mp3") {
        const mp3Buffer = await convertAudioBuffer(result.wav, "mp3", ".wav");
        res.setHeader("Content-Type", "audio/mpeg");
        res.send(mp3Buffer);
        return;
      }
      res.setHeader("Content-Type", "audio/wav");
      res.send(result.wav);
    } catch (error) {
      res.status(500).json({
        error:
          error instanceof Error
            ? error.message
            : "Khmer VITS local synthesis failed.",
      });
    }
  });

  app.post("/api/tts/listen", async (req, res) => {
    const {
      text,
      gender,
      preset,
      style,
      format,
      language,
      voiceName,
      voiceDesignPrompt,
      rate,
      pitchSemitones,
    } = req.body ?? {};
    if (typeof text !== "string" || !text.trim()) {
      res.status(400).json({ error: "Text is required for audio synthesis." });
      return;
    }

    try {
      const result = await synthesizeGeminiAudio({
        text,
        gender: typeof gender === "string" ? gender : undefined,
        preset: typeof preset === "string" ? preset : undefined,
        style: typeof style === "string" ? style : undefined,
        language: typeof language === "string" ? language : undefined,
        voiceName: typeof voiceName === "string" ? voiceName : undefined,
        voiceDesignPrompt:
          typeof voiceDesignPrompt === "string" ? voiceDesignPrompt : undefined,
        rate: rate !== undefined ? Number(rate) : undefined,
        pitchSemitones:
          pitchSemitones !== undefined ? Number(pitchSemitones) : undefined,
      });
      res.setHeader(
        "X-Apsara-Engine",
        result.provider === "keyless-fallback"
          ? "standard-preview-fallback"
          : "gemini-tts-preview"
      );
      res.setHeader("X-Apsara-Model", result.provider);
      res.setHeader("X-Apsara-Rate", String(result.rate));
      res.setHeader("X-Apsara-Pitch-St", String(result.pitchSemitones));
      if (format === "mp3") {
        const mp3Buffer = await convertAudioBuffer(result.wav, "mp3", ".wav");
        res.setHeader("Content-Type", "audio/mpeg");
        res.setHeader("Cache-Control", "no-store");
        res.send(mp3Buffer);
        return;
      }
      res.setHeader("Content-Type", "audio/wav");
      res.setHeader("Cache-Control", "no-store");
      res.send(result.wav);
    } catch (error) {
      const { status, message } = formatUpstreamError(
        error,
        "Failed to synthesize Khmer audio preview."
      );
      res.status(status).json({ error: message });
    }
  });

  app.post("/api/tts/dialogue", async (req, res) => {
    const { lines, rate, pitchSemitones, format } = req.body ?? {};
    if (!Array.isArray(lines) || lines.length === 0) {
      res.status(400).json({ error: "lines array is required for multi-speaker synthesis." });
      return;
    }

    try {
      const result = await synthesizeMultiSpeakerDialogueWav({
        lines,
        rate: rate !== undefined ? Number(rate) : undefined,
        pitchSemitones:
          pitchSemitones !== undefined ? Number(pitchSemitones) : undefined,
      });
      res.setHeader("X-Apsara-Engine", "multi-speaker-dialogue");
      res.setHeader("X-Apsara-Model", result.provider);
      res.setHeader("X-Apsara-Sample-Rate", "48000");
      if (format === "mp3") {
        const mp3Buffer = await convertAudioBuffer(result.wav, "mp3", ".wav");
        res.setHeader("Content-Type", "audio/mpeg");
        res.setHeader("Cache-Control", "no-store");
        res.send(mp3Buffer);
        return;
      }
      res.setHeader("Content-Type", "audio/wav");
      res.setHeader("Cache-Control", "no-store");
      res.send(result.wav);
    } catch (error) {
      const { status, message } = formatUpstreamError(
        error,
        "Failed to synthesize multi-speaker dialogue."
      );
      res.status(status).json({ error: message });
    }
  });

  app.post("/api/audio/convert", async (req, res) => {
    const { audioBase64, targetFormat, sourceExt } = req.body ?? {};
    if (typeof audioBase64 !== "string" || !audioBase64.trim()) {
      res.status(400).json({ error: "audioBase64 payload is required." });
      return;
    }
    if (targetFormat !== "mp3" && targetFormat !== "wav") {
      res.status(400).json({ error: "targetFormat must be 'mp3' or 'wav'." });
      return;
    }
    try {
      const inBuf = Buffer.from(audioBase64.trim(), "base64");
      if (inBuf.length === 0) {
        res.status(400).json({ error: "Decoded audio buffer is empty." });
        return;
      }
      const cleanExt =
        typeof sourceExt === "string" && /^[a-z0-9.]{2,6}$/i.test(sourceExt)
          ? sourceExt
          : ".bin";
      const outBuf = await convertAudioBuffer(inBuf, targetFormat, cleanExt);
      res.setHeader(
        "Content-Type",
        targetFormat === "mp3" ? "audio/mpeg" : "audio/wav"
      );
      res.setHeader("Cache-Control", "no-store");
      res.send(outBuf);
    } catch (error) {
      res.status(500).json({
        error:
          error instanceof Error
            ? error.message
            : "FFmpeg audio conversion failed.",
      });
    }
  });

  app.post("/v1/audio/speech", async (req, res) => {
    if (!hasGeminiKey()) {
      res.status(503).json({ error: "Speech preview key is not configured on this server." });
      return;
    }
    const { input, response_format } = req.body ?? {};
    if (typeof input !== "string" || !input.trim()) {
      res.status(400).json({ error: "'input' text is required." });
      return;
    }
    try {
      const { wav: wavBuffer } = await synthesizeGeminiAudio({ text: input });
      if (response_format === "mp3") {
        const mp3Buffer = await convertAudioBuffer(wavBuffer, "mp3", ".wav");
        res.setHeader("Content-Type", "audio/mpeg");
        res.send(mp3Buffer);
        return;
      }
      res.setHeader("Content-Type", "audio/wav");
      res.send(wavBuffer);
    } catch (error) {
      const { status, message } = formatUpstreamError(error, "Speech generation failed.");
      res.status(status).json({ error: message });
    }
  });

  app.get("/api/azure-speech/status", (_req, res) => {
    const cfg = getAzureSpeechConfig();
    res.json({
      configured: Boolean(cfg),
      region: cfg?.region ?? null,
      hasCustomEndpoint: Boolean(cfg?.customEndpoint),
      defaultVoices: DEFAULT_AZURE_VOICES,
    });
  });

  app.get("/api/azure-speech/voices", async (_req, res) => {
    const cfg = getAzureSpeechConfig();
    if (!cfg) {
      res.json({ configured: false, voices: DEFAULT_AZURE_VOICES });
      return;
    }
    try {
      const voices = await fetchAzureVoicesList(cfg);
      res.json({ configured: true, region: cfg.region, voices });
    } catch {
      res.json({ configured: true, region: cfg.region, voices: DEFAULT_AZURE_VOICES });
    }
  });

  app.post("/api/tts/azure", async (req, res) => {
    const { text, language, voiceName, gender, rate, pitchSemitones, format } =
      req.body ?? {};
    if (typeof text !== "string" || !text.trim()) {
      res.status(400).json({ error: "Text is required for Azure AI Speech TTS." });
      return;
    }
    try {
      const result = await synthesizeAzureSpeech({
        text,
        language: typeof language === "string" ? language : undefined,
        voiceName: typeof voiceName === "string" ? voiceName : undefined,
        gender: typeof gender === "string" ? gender : undefined,
        rate: rate !== undefined ? Number(rate) : undefined,
        pitchSemitones:
          pitchSemitones !== undefined ? Number(pitchSemitones) : undefined,
        format: format === "mp3" ? "mp3" : "wav",
      });
      res.setHeader("X-Apsara-Engine", "azure-ai-speech");
      res.setHeader("X-Apsara-Model", result.voiceName);
      res.setHeader("X-Apsara-Sample-Rate", "24000");
      res.setHeader("Content-Type", result.contentType);
      res.setHeader("Cache-Control", "no-store");
      res.send(result.audio);
    } catch (error) {
      const cfg = getAzureSpeechConfig();
      const status = cfg ? 502 : 503;
      res.status(status).json({
        error:
          error instanceof Error
            ? error.message
            : "Azure AI Speech synthesis failed.",
      });
    }
  });

  app.post("/api/stt/azure", async (req, res) => {
    const { audioBase64, mimeType, language, outputFormat } = req.body ?? {};
    if (typeof audioBase64 !== "string" || !audioBase64.trim()) {
      res.status(400).json({ error: "audioBase64 payload is required." });
      return;
    }
    const t0 = Date.now();
    try {
      const fmt =
        outputFormat === "srt"
          ? "srt"
          : outputFormat === "diarization"
          ? "diarization"
          : "text";
      const result = await transcribeWithAzureSpeech({
        audioBase64: audioBase64.trim(),
        mimeType: typeof mimeType === "string" ? mimeType : "audio/wav",
        language: typeof language === "string" ? language : "km",
        outputFormat: fmt,
      });
      res.json({
        text: result.text,
        segments: result.segments ?? [],
        engine: "azure",
        model: result.model,
        language: language || "km",
        format: fmt,
        latencyMs: Date.now() - t0,
      });
    } catch (error) {
      const cfg = getAzureSpeechConfig();
      const status = cfg ? 502 : 503;
      res.status(status).json({
        error:
          error instanceof Error
            ? error.message
            : "Azure AI Speech transcription failed.",
      });
    }
  });

  app.post("/api/stt/transcribe", async (req, res) => {
    if (!hasGeminiKey()) {
      res.status(503).json({
        error: "Gemini transcription key is not configured on this server. Connect a local ApsaraVox server for offline Whisper/MMS.",
      });
      return;
    }

    const { audioBase64, mimeType, language, outputFormat } = req.body ?? {};
    if (typeof audioBase64 !== "string" || !audioBase64.trim()) {
      res.status(400).json({ error: "audioBase64 payload is required." });
      return;
    }

    const t0 = Date.now();
    try {
      const result = await transcribeWithGemini({
        audioBase64: audioBase64.trim(),
        mimeType: typeof mimeType === "string" ? mimeType : "audio/wav",
        language: typeof language === "string" ? language : "km",
        outputFormat: outputFormat === "srt" ? "srt" : "text",
      });
      res.json({
        text: result.text,
        engine: "gemini",
        model: result.model,
        language: language || "km",
        format: outputFormat === "srt" ? "srt" : "text",
        latencyMs: Date.now() - t0,
      });
    } catch (error) {
      const { status, message } = formatUpstreamError(
        error,
        "Failed to transcribe audio with Gemini."
      );
      res.status(status).json({ error: message });
    }
  });

  app.post(
    "/v1/audio/transcriptions",
    express.raw({ type: "multipart/form-data", limit: "25mb" }),
    async (req, res) => {
      if (!hasGeminiKey()) {
        res.status(503).json({
          error: "Cloud Gemini transcription key unavailable. Point OPENAI_BASE_URL to your local http://127.0.0.1:8765/v1 for offline Whisper/MMS.",
        });
        return;
      }

      try {
        const contentType = String(req.headers["content-type"] || "");
        let audioBase64 = "";
        let mimeType = "audio/wav";
        let language = "km";
        let responseFormat = "json";

        if (contentType.includes("multipart/form-data") && Buffer.isBuffer(req.body)) {
          const parsed = parseMultipartForm(req.body, contentType);
          if (!parsed.file || parsed.file.data.length === 0) {
            res.status(400).json({ error: "Multipart 'file' audio field is required." });
            return;
          }
          audioBase64 = parsed.file.data.toString("base64");
          mimeType = parsed.file.mimeType;
          language = parsed.fields.language || "km";
          responseFormat = parsed.fields.response_format || "json";
        } else if (req.body && typeof req.body === "object" && typeof req.body.audioBase64 === "string") {
          audioBase64 = req.body.audioBase64;
          mimeType = req.body.mimeType || "audio/wav";
          language = req.body.language || "km";
          responseFormat = req.body.response_format || "json";
        } else {
          res.status(400).json({ error: "Send multipart/form-data with 'file' or JSON with 'audioBase64'." });
          return;
        }

        const outFormat = responseFormat === "srt" ? "srt" : "text";
        const result = await transcribeWithGemini({
          audioBase64,
          mimeType,
          language,
          outputFormat: outFormat,
        });

        if (responseFormat === "text" || responseFormat === "srt") {
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.send(result.text);
          return;
        }
        res.json({
          text: result.text,
          engine: "gemini",
          model: result.model,
        });
      } catch (error) {
        const { status, message } = formatUpstreamError(error, "Transcription request failed.");
        res.status(status).json({ error: message });
      }
    }
  );

  // Multilingual batch translation for OpenAI Whisper segments (no user API key required)
  app.post("/api/translate-segments", async (req, res) => {
    try {
      const { texts, targetLang, sourceLang } = req.body ?? {};
      if (!Array.isArray(texts) || texts.length === 0) {
        return res.status(400).json({ error: "texts array is required." });
      }

      const targetInfoMap: Record<
        string,
        { gtx: string; myMemory: string; name: string; rule: string }
      > = {
        km: {
          gtx: "km",
          myMemory: "km",
          name: "Khmer",
          rule: "pure standard Khmer Unicode script (អក្សរខ្មែរ U+1780–U+17FF) with zero Thai characters.",
        },
        en: {
          gtx: "en",
          myMemory: "en",
          name: "English",
          rule: "natural, fluent English.",
        },
        zh: {
          gtx: "zh-CN",
          myMemory: "zh-CN",
          name: "Simplified Chinese",
          rule: "natural Simplified Chinese (简体中文).",
        },
        th: {
          gtx: "th",
          myMemory: "th",
          name: "Thai",
          rule: "natural standard Thai (ภาษาไทย).",
        },
        vi: {
          gtx: "vi",
          myMemory: "vi",
          name: "Vietnamese",
          rule: "natural standard Vietnamese (Tiếng Việt).",
        },
        ko: {
          gtx: "ko",
          myMemory: "ko",
          name: "Korean",
          rule: "natural standard Korean (한국어).",
        },
        fil: {
          gtx: "tl",
          myMemory: "tl",
          name: "Filipino",
          rule: "natural standard Filipino (Tagalog).",
        },
      };

      const rawLang =
        typeof targetLang === "string" ? targetLang.trim().toLowerCase() : "km";
      const targetMeta = targetInfoMap[rawLang] || targetInfoMap.km;

      const rawSrc =
        typeof sourceLang === "string" ? sourceLang.trim().toLowerCase() : "en";
      const srcPairMap: Record<string, string> = {
        en: "en",
        km: "km",
        zh: "zh-CN",
        th: "th",
        vi: "vi",
        ko: "ko",
        ja: "ja",
        tl: "tl",
        fil: "tl",
      };
      const srcCode = srcPairMap[rawSrc] || "en";

      const cleanTexts = texts
        .slice(0, 120)
        .map((t) => (typeof t === "string" ? t.trim() : ""));

      // 1. Primary: Batch JSON translation via built-in server Gemini (no user API key needed, zero CAPTCHA)
      if (hasGeminiKey()) {
        try {
          const response = await withRetry(() =>
            ai.models.generateContent({
              model: "gemini-3.5-flash-lite",
              contents: JSON.stringify({ texts: cleanTexts }),
              config: {
                systemInstruction: `You are an accurate translator. Translate each string in the input "texts" array into ${targetMeta.name} (${targetMeta.rule}). Preserve exact array length and order. If an item is empty, return an empty string. Return JSON with a "translations" string array.`,
                responseMimeType: "application/json",
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    translations: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                  },
                  required: ["translations"],
                },
              },
            })
          );
          const parsed = JSON.parse((response.text ?? "{}").trim()) as {
            translations?: unknown;
          };
          if (
            Array.isArray(parsed.translations) &&
            parsed.translations.length === cleanTexts.length
          ) {
            const out = parsed.translations.map((item, idx) => {
              const str = typeof item === "string" ? item.trim() : "";
              const cleaned =
                rawLang === "km" && str ? stripThaiChars(str) : str;
              return cleaned || cleanTexts[idx];
            });
            return res.json({
              translations: out,
              targetLang: rawLang,
              provider: "gemini",
            });
          }
        } catch {
          // Fall through to keyless web translation fallbacks
        }
      }

      // 2. Fallback: Keyless MyMemory + GTX translation
      const translateWithMyMemory = async (text: string): Promise<string | null> => {
        if (!text || srcCode === targetMeta.myMemory) return text;
        const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
          text
        )}&langpair=${encodeURIComponent(`${srcCode}|${targetMeta.myMemory}`)}`;
        const resp = await fetch(url);
        if (!resp.ok) return null;
        const data = (await resp.json()) as {
          responseData?: { translatedText?: string };
        };
        const out = data?.responseData?.translatedText?.trim();
        if (!out || /MYMEMORY WARNING/i.test(out)) return null;
        return rawLang === "km" ? stripThaiChars(out) || out : out;
      };

      const translateWithGtx = async (text: string): Promise<string | null> => {
        if (!text) return "";
        const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(
          targetMeta.gtx
        )}&dt=t&q=${encodeURIComponent(text)}`;
        const resp = await fetch(url, {
          headers: { "User-Agent": "Mozilla/5.0" },
        });
        if (!resp.ok) return null;
        const data = (await resp.json()) as unknown[];
        const sentences = Array.isArray(data?.[0]) ? (data[0] as unknown[]) : [];
        const joined = sentences
          .map((part) => (Array.isArray(part) && typeof part[0] === "string" ? part[0] : ""))
          .join("")
          .trim();
        return joined || null;
      };

      const translated: string[] = new Array(cleanTexts.length).fill("");
      const batchSize = 4;
      for (let i = 0; i < cleanTexts.length; i += batchSize) {
        const batch = cleanTexts.slice(i, i + batchSize);
        const results = await Promise.all(
          batch.map(async (line) => {
            if (!line) return "";
            try {
              const mm = await translateWithMyMemory(line);
              if (mm) return mm;
            } catch {
              // ignore
            }
            try {
              const gtx = await translateWithGtx(line);
              if (gtx) return gtx;
            } catch {
              // ignore
            }
            return line;
          })
        );
        for (let j = 0; j < results.length; j++) {
          translated[i + j] = results[j];
        }
      }

      return res.json({
        translations: translated,
        targetLang: rawLang,
        provider: "keyless-fallback",
      });
    } catch (error) {
      return res.status(500).json({
        error:
          error instanceof Error ? error.message : "Translation failed.",
      });
    }
  });

  // Analyze speakers (Male / Female), split by phrase, with second-level timestamps
  app.post("/api/analyze-speakers", async (req, res) => {
    try {
      const {
        audioBase64,
        mimeType,
        languageHint,
        offsetSeconds,
        translateToKhmer,
        targetLang,
      } = req.body ?? {};
      if (!audioBase64 || typeof audioBase64 !== "string") {
        return res
          .status(400)
          .json({ error: "សូមផ្ញើទិន្នន័យសំឡេងជាមុនសិន។" });
      }
      if (!hasGeminiKey()) {
        return res
          .status(503)
          .json({ error: "GEMINI_API_KEY មិនទាន់ត្រូវបានកំណត់នៅលើ Server ទេ។" });
      }

      const cleanBase64 = audioBase64
        .replace(/^data:[^;]+;base64,/, "")
        .replace(/\s+/g, "");
      const decodedBytes = Buffer.from(cleanBase64, "base64");
      if (!cleanBase64 || decodedBytes.length < 128) {
        return res.status(400).json({
          error:
            "ទិន្នន័យសំឡេងទទេ ឬខ្លីពេក។ សូមថត ឬជ្រើសរើសឯកសារសំឡេងត្រឹមត្រូវ។",
        });
      }

      const rawMime =
        typeof mimeType === "string"
          ? mimeType.split(";")[0].trim().toLowerCase()
          : "";
      const mimeMap: Record<string, string> = {
        "audio/x-wav": "audio/wav",
        "audio/wave": "audio/wav",
        "audio/x-m4a": "audio/mp4",
        "audio/m4a": "audio/mp4",
        "audio/mpeg": "audio/mp3",
        "video/mp4": "video/mp4",
        "video/quicktime": "video/quicktime",
        "video/webm": "video/webm",
      };
      const normalizedMime =
        mimeMap[rawMime] ||
        (rawMime.startsWith("audio/") || rawMime.startsWith("video/")
          ? rawMime
          : "audio/wav");

      const baseOffset = Number.isFinite(Number(offsetSeconds))
        ? Math.max(0, Number(offsetSeconds))
        : 0;

      const TARGET_LANG_RULES: Record<
        string,
        { name: string; instruction: string }
      > = {
        km: {
          name: "Khmer",
          instruction:
            "pure standard Khmer Unicode script (អក្សរខ្មែរ U+1780–U+17FF) with natural Khmer punctuation (។, ?). CRITICAL STRICT RULE: NEVER output Thai script (U+0E00–U+0E7F) inside `translatedText` or `speakerLabel`.",
        },
        en: {
          name: "English",
          instruction:
            "natural, fluent English with standard English punctuation.",
        },
        zh: {
          name: "Chinese",
          instruction:
            "natural Simplified Chinese (简体中文) with standard Chinese punctuation.",
        },
        th: {
          name: "Thai",
          instruction:
            "natural standard Thai (ภาษาไทย) using proper Thai script and natural spacing.",
        },
        vi: {
          name: "Vietnamese",
          instruction:
            "natural standard Vietnamese (Tiếng Việt) with accurate diacritics and punctuation.",
        },
        ko: {
          name: "Korean",
          instruction:
            "natural standard Korean (한국어) with appropriate phrasing and punctuation.",
        },
        fil: {
          name: "Filipino",
          instruction:
            "natural standard Filipino (Tagalog) with clear phrasing and punctuation.",
        },
      };

      const rawTargetLang =
        typeof targetLang === "string" ? targetLang.trim().toLowerCase() : "km";
      const resolvedTargetLang = TARGET_LANG_RULES[rawTargetLang]
        ? rawTargetLang
        : "km";
      const targetSpec = TARGET_LANG_RULES[resolvedTargetLang];

      const shouldTranslate =
        Boolean(translateToKhmer) || languageHint === "translate-km";

      const langDesc = shouldTranslate
        ? `The spoken audio may be in ANY original language (Khmer, English, Chinese, Thai, Vietnamese, Korean, Filipino, Japanese, French, or mixed). Transcribe \`text\` accurately in the ORIGINAL spoken language/script AND provide \`translatedText\` translated naturally into ${targetSpec.name}: ${targetSpec.instruction}`
        : languageHint === "km-en"
        ? "The primary spoken language is Khmer (អក្សរខ្មែរ) with occasional English terms (keep English words in English)."
        : "The spoken language is Khmer (អក្សរខ្មែរ Unicode U+1780–U+17FF).";

      const sysInst = [
        "You are an expert audio diarization, voice analyst, and multilingual translator.",
        langDesc,
        "Analyze the audio/video carefully and split every spoken utterance into chronological phrases.",
        "For each phrase:",
        '1) Identify the distinct speaker consistently using speakerId (e.g. "S1", "S2", "S3"). Keep the same speakerId whenever the same voice speaks again.',
        '2) Classify the speaker vocal gender strictly as "male", "female", or "unknown".',
        '3) Provide a natural Khmer speakerLabel including gender and character number, e.g. "តួអង្គប្រុស ១", "តួអង្គស្រី ១", "តួអង្គប្រុស ២", or "តួអង្គ ១" if gender is truly unclear. Keep `speakerLabel` in pure Khmer without Thai script.',
        "4) Provide accurate timestamps in seconds from the start of THIS audio clip: startSec and endSec (numbers in seconds, e.g., 0.4, 4.8). Ensure startSec >= 0 and endSec >= startSec.",
        shouldTranslate
          ? `5) Transcribe the exact spoken phrase in \`text\` using its original spoken language/script, and set \`translatedText\` to the natural ${targetSpec.name} translation (${targetSpec.instruction}).`
          : "5) Transcribe the exact spoken phrase cleanly in standard Khmer Unicode script with natural Khmer punctuation (។, ?). CRITICAL STRICT RULE: NEVER output Thai script or Thai words (អក្សរថៃ U+0E00–U+0E7F) and NEVER mix Thai with Khmer under any circumstances.",
      ].join(" ");

      const segmentProperties: Record<string, { type: Type }> = {
        speakerId: { type: Type.STRING },
        speakerLabel: { type: Type.STRING },
        gender: { type: Type.STRING },
        startSec: { type: Type.NUMBER },
        endSec: { type: Type.NUMBER },
        text: { type: Type.STRING },
      };
      const segmentRequired = [
        "speakerId",
        "speakerLabel",
        "gender",
        "startSec",
        "endSec",
        "text",
      ];
      if (shouldTranslate) {
        segmentProperties.translatedText = { type: Type.STRING };
        segmentRequired.push("translatedText");
      }

      const schema = {
        type: Type.OBJECT,
        properties: {
          segments: {
            type: Type.ARRAY,
            description:
              "Chronological list of spoken phrases with speaker gender and timestamps in seconds.",
            items: {
              type: Type.OBJECT,
              properties: segmentProperties,
              required: segmentRequired,
            },
          },
        },
        required: ["segments"],
      };

      const contentsPayload = {
        parts: [
          {
            inlineData: {
              mimeType: normalizedMime,
              data: cleanBase64,
            },
          },
          {
            text: shouldTranslate
              ? `Analyze all speakers (Male/Female) in this media, split by spoken phrase, and return startSec, endSec, speakerLabel, gender, original spoken text, and ${targetSpec.name} translation (translatedText) as JSON.`
              : "Analyze all speakers (Male/Female) in this media, split by spoken phrase, and return startSec, endSec, speakerLabel, gender, and Khmer text as JSON.",
          },
        ],
      };

      let response;
      if (!shouldSkipHydrogen()) {
        try {
          response = await withRetry(() =>
            ai.models.generateContent({
              model: "gemini-4-hydrogen",
              contents: contentsPayload,
              config: {
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                systemInstruction: sysInst,
                responseMimeType: "application/json",
                responseSchema: schema,
              },
            })
          );
        } catch (err) {
          markHydrogenQuotaHit(err);
          if (!isTransientUnavailable(err) && !isQuotaExhausted(err)) throw err;
          response = await withRetry(() =>
            ai.models.generateContent({
              model: "gemini-3.5-flash-lite",
              contents: contentsPayload,
              config: {
                systemInstruction: sysInst,
                responseMimeType: "application/json",
                responseSchema: schema,
              },
            })
          );
        }
      } else {
        response = await withRetry(() =>
          ai.models.generateContent({
            model: "gemini-3.5-flash-lite",
            contents: contentsPayload,
            config: {
              systemInstruction: sysInst,
              responseMimeType: "application/json",
              responseSchema: schema,
            },
          })
        );
      }

      const rawJson = (response.text ?? "{}").trim();
      const parsed = JSON.parse(rawJson);
      const rawSegments = Array.isArray(parsed?.segments)
        ? parsed.segments
        : [];

      const cleanedSegments = await Promise.all(
        rawSegments.map(
          async (
            seg: {
              speakerId?: string;
              speakerLabel?: string;
              gender?: string;
              startSec?: number;
              endSec?: number;
              text?: string;
              translatedText?: string;
            },
            index: number
          ) => {
            const rawGender = String(seg.gender ?? "").trim().toLowerCase();
            const gender: "male" | "female" | "unknown" =
              rawGender === "male" ||
              rawGender === "m" ||
              rawGender.includes("ប្រុស")
                ? "male"
                : rawGender === "female" ||
                  rawGender === "f" ||
                  rawGender.includes("ស្រី")
                ? "female"
                : "unknown";

            let txt = String(seg.text ?? "").trim();
            if (!shouldTranslate) {
              if (THAI_SCRIPT_REGEX.test(txt)) {
                txt = await enforcePureKhmerNoThai(txt);
              }
              txt = stripThaiChars(txt);
            }

            let trText = String(seg.translatedText ?? "").trim();
            if (shouldTranslate && resolvedTargetLang === "km" && trText) {
              if (THAI_SCRIPT_REGEX.test(trText)) {
                trText = await enforcePureKhmerNoThai(trText);
              }
              trText = stripThaiChars(trText);
            }

            let label = stripThaiChars(String(seg.speakerLabel ?? "").trim());
            if (!label) {
              label =
                gender === "male"
                  ? "តួអង្គប្រុស"
                  : gender === "female"
                  ? "តួអង្គស្រី"
                  : "តួអង្គមិនច្បាស់";
            }

            const startVal = Number.isFinite(Number(seg.startSec))
              ? Math.max(0, Number(seg.startSec))
              : 0;
            const endVal = Number.isFinite(Number(seg.endSec))
              ? Math.max(startVal, Number(seg.endSec))
              : startVal;

            return {
              id: `seg-${Math.round(baseOffset)}-${index}-${Date.now()}`,
              speakerId:
                String(seg.speakerId ?? `S${index + 1}`).trim() ||
                `S${index + 1}`,
              speakerLabel: label,
              gender,
              startSec: Math.round((baseOffset + startVal) * 10) / 10,
              endSec: Math.round((baseOffset + endVal) * 10) / 10,
              text: txt,
              ...(trText
                ? { translations: { [resolvedTargetLang]: trText } }
                : {}),
            };
          }
        )
      );

      const validSegments = cleanedSegments.filter((s) => s.text.length > 0);
      return res.json({ segments: validSegments });
    } catch (error: unknown) {
      const errMsg =
        error instanceof Error ? error.message : "Speaker analysis failed";
      if (
        errMsg.includes("INVALID_ARGUMENT") ||
        errMsg.includes("empty, corrupted, or malformed")
      ) {
        return res.status(400).json({
          error:
            "ឯកសារសំឡេងទទេ ឬខូចទ្រង់ទ្រាយ។ សូមសាកល្បងថតម្តងទៀត ឬប្រើឯកសារ MP4 / WAV / MP3 ត្រឹមត្រូវ។",
        });
      }
      if (isQuotaExhausted(error)) {
        return res.status(429).json({
          error:
            "កូតាប្រើប្រាស់ AI ឥតគិតថ្លៃប្រចាំថ្ងៃសម្រាប់មុខងារវិភាគសំឡេងតួអង្គត្រូវបានប្រើអស់ហើយ។",
        });
      }
      if (isTransientUnavailable(error)) {
        return res.status(503).json({
          error:
            "សេវាកម្មវិភាគសំឡេងកំពុងមានអ្នកប្រើប្រាស់ច្រើនបណ្តោះអាសន្ន។ សូមរង់ចាំបន្តិច រួចសាកល្បងម្តងទៀត។",
        });
      }
      return res.status(500).json({ error: errMsg });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("/{*path}", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  const server = http.createServer(app);

  // Real-time streaming STT via Gemini Live API (gemini-3.5-transcribe-live)
  const wss = new WebSocketServer({ server, path: "/api/live-transcribe" });
  wss.on("connection", async (clientWs: WebSocket, req) => {
    if (!hasGeminiKey()) {
      clientWs.send(
        JSON.stringify({
          error:
            "GEMINI_API_KEY មិនទាន់បានកំណត់នៅលើ Server ទេ — សូមប្រើ Google Voice Typing ឬ Whisper Browser (គ្មាន Key)។",
        })
      );
      clientWs.close();
      return;
    }

    const reqUrl = new URL(req.url || "/api/live-transcribe", `http://localhost:${PORT}`);
    const langParam = (reqUrl.searchParams.get("lang") || "km").trim();
    const languageCodes =
      langParam === "auto" || !langParam
        ? []
        : [
            langParam === "km"
              ? "km-KH"
              : langParam === "en"
              ? "en-US"
              : langParam === "zh"
              ? "zh-CN"
              : langParam === "th"
              ? "th-TH"
              : langParam === "vi"
              ? "vi-VN"
              : langParam === "ko"
              ? "ko-KR"
              : langParam === "ja"
              ? "ja-JP"
              : langParam === "fr"
              ? "fr-FR"
              : langParam === "es"
              ? "es-ES"
              : langParam,
          ];

    let sessionClosed = false;
    let liveSession: Awaited<ReturnType<typeof ttsAi.live.connect>> | null = null;

    const sendSafe = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    try {
      liveSession = await ttsAi.live.connect({
        model: "gemini-3.5-transcribe-live",
        config: {
          responseModalities: [Modality.TEXT],
          inputAudioTranscription: {
            languageCodes,
          },
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            if (content?.interimInputTranscription?.text) {
              sendSafe({
                interimTranscript: content.interimInputTranscription.text,
              });
            }
            if (content?.inputTranscription?.text) {
              sendSafe({
                transcript: content.inputTranscription.text,
              });
            }
          },
          onerror: (err: unknown) => {
            const msg = err instanceof Error ? err.message : "Live STT error";
            sendSafe({ error: msg });
          },
          onclose: () => {
            sessionClosed = true;
            sendSafe({ closed: true });
          },
        },
      });
      sendSafe({ ready: true, model: "gemini-3.5-transcribe-live", languageCodes });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to connect to live transcription.";
      sendSafe({ error: msg });
      clientWs.close();
      return;
    }

    clientWs.on("message", (raw) => {
      if (sessionClosed || !liveSession) return;
      try {
        const msg = JSON.parse(raw.toString()) as { audio?: string; stop?: boolean };
        if (msg.stop) {
          sessionClosed = true;
          liveSession.close();
          return;
        }
        if (msg.audio) {
          liveSession.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: "audio/pcm;rate=16000" },
          });
        }
      } catch {
        // ignore malformed frame
      }
    });

    clientWs.on("close", () => {
      sessionClosed = true;
      try {
        liveSession?.close();
      } catch {
        // ignore close error
      }
    });
  });

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`ApsaraVox Studio running on http://0.0.0.0:${PORT}`);
  });
}

createApp();
