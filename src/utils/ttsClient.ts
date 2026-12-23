import { VOICE_PRESETS, type ApsaraVoice, type PresetKey } from "../data/unifiedCatalog";

export type SttEngine = "auto" | "whisper" | "mms" | "gemini" | "azure";

export type NeuralLanguageCode =
  | "auto"
  | "km"
  | "en"
  | "zh"
  | "th"
  | "vi"
  | "ko"
  | "ja"
  | "fr"
  | "es";

export const MULTILINGUAL_NEURAL_LANGUAGES: {
  code: NeuralLanguageCode;
  bcp47: string;
  label: string;
}[] = [
  { code: "auto", bcp47: "auto", label: "Auto Detect (ស្វ័យប្រវត្តិ)" },
  { code: "km", bcp47: "km-KH", label: "ភាសាខ្មែរ (km-KH)" },
  { code: "en", bcp47: "en-US", label: "English (en-US)" },
  { code: "zh", bcp47: "zh-CN", label: "中文 (zh-CN)" },
  { code: "th", bcp47: "th-TH", label: "ไทย (th-TH)" },
  { code: "vi", bcp47: "vi-VN", label: "Tiếng Việt (vi-VN)" },
  { code: "ko", bcp47: "ko-KR", label: "한국어 (ko-KR)" },
  { code: "ja", bcp47: "ja-JP", label: "日本語 (ja-JP)" },
  { code: "fr", bcp47: "fr-FR", label: "Français (fr-FR)" },
  { code: "es", bcp47: "es-ES", label: "Español (es-ES)" },
];

export const GEMINI_NEURAL_VOICES: {
  id: string;
  label: string;
  gender: "female" | "male";
}[] = [
  { id: "auto", label: "Auto (តាមតួអង្គ)", gender: "female" },
  { id: "Kore", label: "Kore (ស្រី · ធម្មជាតិ & ច្បាស់)", gender: "female" },
  { id: "Zephyr", label: "Zephyr (ស្រី · ស្រទន់ & និទានរឿង)", gender: "female" },
  { id: "Charon", label: "Charon (ប្រុស · ស្ងប់ & គ្រូបង្រៀន)", gender: "male" },
  { id: "Puck", label: "Puck (ប្រុស · រហ័សរហួន & រស់រវើក)", gender: "male" },
  { id: "Fenrir", label: "Fenrir (ប្រុស · ធ្ងន់ & អានព័ត៌មាន)", gender: "male" },
];

export interface DiscoveryEngineInfo {
  id: string;
  name: string;
  available: boolean;
  local: boolean;
}

export interface DiscoveryManifest {
  service: string;
  protocolVersion: string;
  mode: string;
  baseUrl: string;
  openaiBaseUrl: string;
  mdnsServiceType?: string;
  mdnsActive?: boolean;
  endpoints: Record<string, string>;
  engines: {
    tts: DiscoveryEngineInfo[];
    stt: DiscoveryEngineInfo[];
  };
}

export interface DiscoveryState {
  localServer: DiscoveryManifest | null;
  webServer: DiscoveryManifest | null;
}

export async function probeApsaraManifest(
  baseUrl: string,
  timeoutMs = 900
): Promise<DiscoveryManifest | null> {
  const clean = baseUrl.trim().replace(/\/+$/, "");
  if (!clean) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${clean}/.well-known/apsaravox.json`, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as DiscoveryManifest;
    return { ...data, baseUrl: clean };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverApsaraEndpoints(
  customLocalUrl?: string
): Promise<DiscoveryState> {
  const localCandidates = [
    ...(customLocalUrl ? [customLocalUrl] : []),
    "http://127.0.0.1:8765",
    "http://localhost:8765",
  ];

  const uniqueLocal = Array.from(
    new Set(localCandidates.map((u) => u.trim().replace(/\/+$/, "")).filter(Boolean))
  );

  const [webServer, ...localResults] = await Promise.all([
    probeApsaraManifest(window.location.origin, 2000),
    ...uniqueLocal.map((url) => probeApsaraManifest(url, 800)),
  ]);

  const localServer = localResults.find((r) => r !== null) ?? null;
  return { localServer, webServer };
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export type TtsEngineSource =
  | "local-voxcpm2"
  | "khmer-tts-open-offline"
  | "khmertts-vits-local"
  | "meta-mms-local"
  | "azure-ai-speech"
  | "cloud-preview";
export type TtsEngineMode =
  | "auto"
  | "khmer-open"
  | "vits-khmer"
  | "mms"
  | "azure"
  | "preview";

export interface AzureSpeechVoice {
  shortName: string;
  displayName: string;
  locale: string;
  gender: string;
}

export interface AzureSpeechStatus {
  configured: boolean;
  region: string | null;
  hasCustomEndpoint: boolean;
  defaultVoices: AzureSpeechVoice[];
}

export const AZURE_FALLBACK_VOICES: AzureSpeechVoice[] = [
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

let cachedAzureConfigured: { configured: boolean; checkedAt: number } | null = null;

export function clearAzureSpeechStatusCache(): void {
  cachedAzureConfigured = null;
}

export async function checkAzureSpeechStatus(): Promise<AzureSpeechStatus | null> {
  try {
    const res = await fetch("/api/azure-speech/status", {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as AzureSpeechStatus;
    cachedAzureConfigured = {
      configured: Boolean(data.configured),
      checkedAt: Date.now(),
    };
    return data;
  } catch {
    return null;
  }
}

export async function isAzureSpeechConfigured(): Promise<boolean> {
  if (cachedAzureConfigured && Date.now() - cachedAzureConfigured.checkedAt < 15000) {
    return cachedAzureConfigured.configured;
  }
  const status = await checkAzureSpeechStatus();
  return Boolean(status?.configured);
}

export async function fetchAzureSpeechVoices(): Promise<{
  configured: boolean;
  region?: string | null;
  voices: AzureSpeechVoice[];
}> {
  try {
    const res = await fetch("/api/azure-speech/voices", {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      return { configured: false, voices: AZURE_FALLBACK_VOICES };
    }
    const data = await res.json();
    const list =
      Array.isArray(data?.voices) && data.voices.length > 0
        ? (data.voices as AzureSpeechVoice[])
        : AZURE_FALLBACK_VOICES;
    return {
      configured: Boolean(data?.configured),
      region: typeof data?.region === "string" ? data.region : null,
      voices: list,
    };
  } catch {
    return { configured: false, voices: AZURE_FALLBACK_VOICES };
  }
}

export async function synthesizeAzureSpeech(params: {
  text: string;
  language?: NeuralLanguageCode;
  voiceName?: string;
  gender?: string;
  rate?: number;
  pitchSemitones?: number;
  format?: "wav" | "mp3";
}): Promise<{
  url: string;
  blob: Blob;
  source: "azure-ai-speech";
  sampleRateHz: number;
  voiceName: string;
}> {
  const res = await fetch("/api/tts/azure", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: params.text,
      language: params.language && params.language !== "auto" ? params.language : undefined,
      voiceName: params.voiceName,
      gender: params.gender,
      rate: params.rate ?? 1,
      pitchSemitones: params.pitchSemitones ?? 0,
      format: params.format ?? "wav",
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(
      errBody.error || `Azure AI Speech synthesis failed (HTTP ${res.status})`
    );
  }

  const contentType = res.headers.get("content-type") || "";
  if (!contentType.startsWith("audio/")) {
    throw new Error("Unexpected response format from Azure AI Speech endpoint.");
  }

  const blob = await res.blob();
  if (blob.size === 0) {
    throw new Error("Received empty audio buffer from Azure AI Speech.");
  }

  const sampleRateHz = Number(res.headers.get("x-apsara-sample-rate") || 24000);
  const voiceName =
    res.headers.get("x-apsara-model") || params.voiceName || "Azure Neural";
  return {
    url: URL.createObjectURL(blob),
    blob,
    source: "azure-ai-speech",
    sampleRateHz: Number.isFinite(sampleRateHz) ? sampleRateHz : 24000,
    voiceName,
  };
}

export interface MetaMmsStatus {
  ok: boolean;
  available: boolean;
  loaded: boolean;
  loading: boolean;
  cachedOnDisk: boolean;
  model: string;
  baseModel: string;
  sampleRateHz: number;
  local: boolean;
  free: boolean;
  error?: string | null;
}

export interface KhmerVitsStatus {
  ok: boolean;
  available: boolean;
  pythonServerOnline: boolean;
  pythonServerUrl: string | null;
  model: string;
  fallbackAvailable: boolean;
  fallbackModel: string;
  sampleRateHz: number;
  local: boolean;
  free: boolean;
  benchmark?: {
    baseModel: string;
    modelSizeMb: number;
    meanRtf: number;
    meanGenSec: number;
    benchmarkSamples: number;
    license: string;
  };
  runCommand: string;
}

export interface KhmerOpenStatus {
  ok: boolean;
  available: boolean;
  loaded: boolean;
  loading: boolean;
  cachedOnDisk: boolean;
  model: string;
  onnxFile: string;
  nativeSampleRateHz: number;
  sampleRateHz: number;
  local: boolean;
  offline: boolean;
  free: boolean;
  license: string;
  corpus: string;
  error?: string | null;
}

export async function checkKhmerOpenStatus(): Promise<KhmerOpenStatus | null> {
  try {
    const res = await fetch("/api/tts/khmer-open/status", {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    return (await res.json()) as KhmerOpenStatus;
  } catch {
    return null;
  }
}

export async function checkMetaMmsStatus(): Promise<MetaMmsStatus | null> {
  try {
    const res = await fetch("/api/tts/mms/status", {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    return (await res.json()) as MetaMmsStatus;
  } catch {
    return null;
  }
}

export async function checkKhmerVitsStatus(): Promise<KhmerVitsStatus | null> {
  try {
    const res = await fetch("/api/tts/vits-khmer/status", {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    return (await res.json()) as KhmerVitsStatus;
  } catch {
    return null;
  }
}

export async function synthesizeKhmerOpen(params: {
  text: string;
  gender?: string;
  format?: "wav" | "mp3";
  rate?: number;
  pitchSemitones?: number;
}): Promise<{
  url: string;
  blob: Blob;
  source: "khmer-tts-open-offline";
  sampleRateHz: number;
  durationSec?: number;
}> {
  const res = await fetch("/api/tts/khmer-open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: params.text,
      gender: params.gender,
      format: params.format ?? "wav",
      rate: params.rate,
      pitchSemitones: params.pitchSemitones,
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(
      errBody.error || `Khmer-TTS Open synthesis failed (HTTP ${res.status})`
    );
  }

  const contentType = res.headers.get("content-type") || "";
  if (!contentType.startsWith("audio/")) {
    throw new Error("Unexpected response format from Khmer-TTS Open endpoint.");
  }

  const blob = await res.blob();
  if (blob.size === 0) {
    throw new Error("Received empty audio buffer from Khmer-TTS Open.");
  }

  const sampleRateHz = Number(res.headers.get("x-apsara-sample-rate") || 48000);
  const durRaw = Number(res.headers.get("x-apsara-duration-sec") || 0);
  return {
    url: URL.createObjectURL(blob),
    blob,
    source: "khmer-tts-open-offline",
    sampleRateHz: Number.isFinite(sampleRateHz) ? sampleRateHz : 48000,
    durationSec: Number.isFinite(durRaw) && durRaw > 0 ? durRaw : undefined,
  };
}

const ttsBlobCache = new Map<
  string,
  { blob: Blob; source: TtsEngineSource; sampleRateHz?: number; fallbackUsed?: boolean }
>();

export async function synthesizeKhmerVits(params: {
  text: string;
  gender?: string;
  format?: "wav" | "mp3";
  rate?: number;
  pitchSemitones?: number;
}): Promise<{
  url: string;
  blob: Blob;
  source: "khmertts-vits-local" | "meta-mms-local";
  sampleRateHz: number;
  durationSec?: number;
  fallbackUsed: boolean;
}> {
  const res = await fetch("/api/tts/vits-khmer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: params.text,
      gender: params.gender,
      format: params.format ?? "wav",
      rate: params.rate,
      pitchSemitones: params.pitchSemitones,
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(
      errBody.error || `Khmer VITS synthesis failed (HTTP ${res.status})`
    );
  }

  const contentType = res.headers.get("content-type") || "";
  if (!contentType.startsWith("audio/")) {
    throw new Error("Unexpected response format from Khmer VITS endpoint.");
  }

  const blob = await res.blob();
  if (blob.size === 0) {
    throw new Error("Received empty audio buffer from Khmer VITS.");
  }

  const engineHdr = res.headers.get("x-apsara-engine") || "";
  const isDirectPython = engineHdr === "khmertts-vits-local";
  const sampleRateHz = Number(res.headers.get("x-apsara-sample-rate") || 48000);
  const durRaw = Number(res.headers.get("x-apsara-duration-sec") || 0);
  return {
    url: URL.createObjectURL(blob),
    blob,
    source: isDirectPython ? "khmertts-vits-local" : "meta-mms-local",
    sampleRateHz: Number.isFinite(sampleRateHz) ? sampleRateHz : 48000,
    durationSec: Number.isFinite(durRaw) && durRaw > 0 ? durRaw : undefined,
    fallbackUsed: !isDirectPython,
  };
}

export async function synthesizeMetaMmsKhmer(params: {
  text: string;
  gender?: string;
  format?: "wav" | "mp3";
  rate?: number;
  pitchSemitones?: number;
}): Promise<{
  url: string;
  blob: Blob;
  source: "meta-mms-local";
  sampleRateHz: number;
  durationSec?: number;
}> {
  const res = await fetch("/api/tts/mms", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: params.text,
      gender: params.gender,
      format: params.format ?? "wav",
      rate: params.rate,
      pitchSemitones: params.pitchSemitones,
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(
      errBody.error || `Meta MMS Khmer synthesis failed (HTTP ${res.status})`
    );
  }

  const contentType = res.headers.get("content-type") || "";
  if (!contentType.startsWith("audio/")) {
    throw new Error("Unexpected response format from Meta MMS Khmer endpoint.");
  }

  const blob = await res.blob();
  if (blob.size === 0) {
    throw new Error("Received empty audio buffer from Meta MMS Khmer.");
  }

  const sampleRateHz = Number(res.headers.get("x-apsara-sample-rate") || 48000);
  const durRaw = Number(res.headers.get("x-apsara-duration-sec") || 0);
  return {
    url: URL.createObjectURL(blob),
    blob,
    source: "meta-mms-local",
    sampleRateHz: Number.isFinite(sampleRateHz) ? sampleRateHz : 48000,
    durationSec: Number.isFinite(durRaw) && durRaw > 0 ? durRaw : undefined,
  };
}

export async function synthesizeKhmerPreview(params: {
  text: string;
  voice?: ApsaraVoice;
  preset?: PresetKey;
  styleOverride?: string;
  localServerUrl?: string;
  engineMode?: TtsEngineMode;
  rate?: number;
  pitchSemitones?: number;
  language?: NeuralLanguageCode;
  neuralVoice?: string;
  azureVoiceName?: string;
  voiceDesignPrompt?: string;
}): Promise<{
  url: string;
  blob: Blob;
  source: TtsEngineSource;
  sampleRateHz?: number;
  fallbackUsed?: boolean;
  provider?: string;
}> {
  const mode: TtsEngineMode = params.engineMode ?? "preview";
  const presetObj = params.preset ? VOICE_PRESETS[params.preset] : undefined;
  const cacheKey = JSON.stringify([
    mode,
    params.text.trim(),
    params.voice?.name ?? "Sophon",
    params.voice?.gender ?? "female",
    params.preset ?? params.voice?.recommendedPreset ?? "teacher",
    params.styleOverride ?? presetObj?.style ?? "",
    params.localServerUrl ?? "",
    params.rate ?? 1,
    params.pitchSemitones ?? 0,
    params.language ?? "auto",
    params.neuralVoice ?? "auto",
    params.azureVoiceName ?? "",
    params.voiceDesignPrompt ?? "",
  ]);
  const cached = ttsBlobCache.get(cacheKey);
  if (cached) {
    return {
      url: URL.createObjectURL(cached.blob),
      blob: cached.blob,
      source: cached.source,
      sampleRateHz: cached.sampleRateHz,
      fallbackUsed: cached.fallbackUsed,
    };
  }

  // 0. Smart Auto-Connect: use real Azure AI Speech (Microsoft Foundry) first when secrets are configured
  if (mode === "auto") {
    const azureReady = await isAzureSpeechConfigured();
    if (azureReady) {
      try {
        const az = await synthesizeAzureSpeech({
          text: params.text,
          language: params.language,
          voiceName: params.azureVoiceName || undefined,
          gender: params.voice?.gender ?? "female",
          rate: params.rate,
          pitchSemitones: params.pitchSemitones,
          format: "wav",
        });
        if (ttsBlobCache.size >= 40) {
          const oldest = ttsBlobCache.keys().next().value;
          if (oldest) ttsBlobCache.delete(oldest);
        }
        ttsBlobCache.set(cacheKey, {
          blob: az.blob,
          source: "azure-ai-speech",
          sampleRateHz: az.sampleRateHz,
        });
        return {
          url: az.url,
          blob: az.blob,
          source: "azure-ai-speech",
          sampleRateHz: az.sampleRateHz,
          provider: az.voiceName,
        };
      } catch {
        // Fall through automatically to local VoxCPM2 / Khmer-TTS Open / Meta MMS / Gemini
      }
    }
  }

  // 1. Optional local VoxCPM2 desktop server when explicitly online and in auto mode
  if (mode === "auto" && params.localServerUrl) {
    try {
      const localClean = params.localServerUrl.replace(/\/+$/, "");
      const localRes = await fetch(`${localClean}/tts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: params.text,
          voice: params.voice?.name ?? "Sophon",
          preset: params.preset ?? params.voice?.recommendedPreset ?? "teacher",
          clone_mode: "continuation",
          style: params.styleOverride,
        }),
      });
      if (localRes.ok) {
        const blob = await localRes.blob();
        if (blob.size > 0) {
          if (ttsBlobCache.size >= 40) {
            const oldest = ttsBlobCache.keys().next().value;
            if (oldest) ttsBlobCache.delete(oldest);
          }
          ttsBlobCache.set(cacheKey, {
            blob,
            source: "local-voxcpm2",
            sampleRateHz: 48000,
          });
          return {
            url: URL.createObjectURL(blob),
            blob,
            source: "local-voxcpm2",
            sampleRateHz: 48000,
          };
        }
      }
    } catch {
      // Fall through automatically to VITS Khmer CPU / Meta MMS Khmer 48kHz
    }
  }

  // 2. Khmer-TTS Open (Offline ONNX · sengtha/khmer-tts-female-v2 · 48kHz)
  if (mode === "khmer-open" || mode === "auto") {
    try {
      const openRes = await synthesizeKhmerOpen({
        text: params.text,
        gender: params.voice?.gender ?? "female",
        format: "wav",
        rate: params.rate,
        pitchSemitones: params.pitchSemitones,
      });
      if (ttsBlobCache.size >= 40) {
        const oldest = ttsBlobCache.keys().next().value;
        if (oldest) ttsBlobCache.delete(oldest);
      }
      ttsBlobCache.set(cacheKey, {
        blob: openRes.blob,
        source: "khmer-tts-open-offline",
        sampleRateHz: openRes.sampleRateHz,
      });
      return {
        url: openRes.url,
        blob: openRes.blob,
        source: "khmer-tts-open-offline",
        sampleRateHz: openRes.sampleRateHz,
      };
    } catch (err) {
      if (mode === "khmer-open") {
        throw err instanceof Error
          ? err
          : new Error("Khmer-TTS Open offline synthesis failed.");
      }
    }
  }

  // 3. khmerttsopensource/khmer-tts VITS CPU bridge (auto-forwards if Python runner is online, honest local VITS ONNX fallback otherwise)
  if (mode === "vits-khmer") {
    const vits = await synthesizeKhmerVits({
      text: params.text,
      gender: params.voice?.gender ?? "female",
      format: "wav",
      rate: params.rate,
      pitchSemitones: params.pitchSemitones,
    });
    if (ttsBlobCache.size >= 40) {
      const oldest = ttsBlobCache.keys().next().value;
      if (oldest) ttsBlobCache.delete(oldest);
    }
    ttsBlobCache.set(cacheKey, {
      blob: vits.blob,
      source: vits.source,
      sampleRateHz: vits.sampleRateHz,
      fallbackUsed: vits.fallbackUsed,
    });
    return {
      url: vits.url,
      blob: vits.blob,
      source: vits.source,
      sampleRateHz: vits.sampleRateHz,
      fallbackUsed: vits.fallbackUsed,
    };
  }

  // 3. Built-in Meta MMS Khmer · 48kHz Local · Free (direct)
  if (mode === "mms" || mode === "auto") {
    try {
      const mms = await synthesizeMetaMmsKhmer({
        text: params.text,
        gender: params.voice?.gender ?? "female",
        format: "wav",
        rate: params.rate,
        pitchSemitones: params.pitchSemitones,
      });
      if (ttsBlobCache.size >= 40) {
        const oldest = ttsBlobCache.keys().next().value;
        if (oldest) ttsBlobCache.delete(oldest);
      }
      ttsBlobCache.set(cacheKey, {
        blob: mms.blob,
        source: "meta-mms-local",
        sampleRateHz: mms.sampleRateHz,
      });
      return {
        url: mms.url,
        blob: mms.blob,
        source: "meta-mms-local",
        sampleRateHz: mms.sampleRateHz,
      };
    } catch (err) {
      if (mode === "mms") {
        throw err instanceof Error
          ? err
          : new Error("Meta MMS Khmer 48kHz synthesis failed.");
      }
      // In auto mode, gracefully fall back to /api/tts/listen
    }
  }

  // 4. Azure AI Speech (Microsoft Foundry / Azure AI Services · SSML Neural Voices)
  if (mode === "azure") {
    const az = await synthesizeAzureSpeech({
      text: params.text,
      language: params.language,
      voiceName: params.azureVoiceName,
      gender: params.voice?.gender ?? "female",
      rate: params.rate,
      pitchSemitones: params.pitchSemitones,
      format: "wav",
    });
    if (ttsBlobCache.size >= 40) {
      const oldest = ttsBlobCache.keys().next().value;
      if (oldest) ttsBlobCache.delete(oldest);
    }
    ttsBlobCache.set(cacheKey, {
      blob: az.blob,
      source: "azure-ai-speech",
      sampleRateHz: az.sampleRateHz,
    });
    return {
      url: az.url,
      blob: az.blob,
      source: "azure-ai-speech",
      sampleRateHz: az.sampleRateHz,
      provider: az.voiceName,
    };
  }

  const res = await fetch("/api/tts/listen", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: params.text,
      gender: params.voice?.gender ?? "female",
      preset: params.preset ?? params.voice?.recommendedPreset ?? "teacher",
      style: params.styleOverride ?? presetObj?.style,
      language: params.language && params.language !== "auto" ? params.language : undefined,
      voiceName:
        params.neuralVoice && params.neuralVoice !== "auto"
          ? params.neuralVoice
          : undefined,
      voiceDesignPrompt: params.voiceDesignPrompt?.trim() || undefined,
      rate: params.rate ?? 1,
      pitchSemitones: params.pitchSemitones ?? 0,
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(errBody.error || `Speech preview failed (HTTP ${res.status})`);
  }

  const contentType = res.headers.get("content-type") || "";
  if (!contentType.startsWith("audio/")) {
    throw new Error("Unexpected response format from speech preview endpoint.");
  }

  const blob = await res.blob();
  if (blob.size === 0) {
    throw new Error("Received empty audio buffer.");
  }

  const provider = res.headers.get("x-apsara-model") || undefined;

  if (ttsBlobCache.size >= 40) {
    const oldest = ttsBlobCache.keys().next().value;
    if (oldest) ttsBlobCache.delete(oldest);
  }
  ttsBlobCache.set(cacheKey, { blob, source: "cloud-preview" });

  return {
    url: URL.createObjectURL(blob),
    blob,
    source: "cloud-preview",
    provider,
  };
}

export async function synthesizeMultiSpeakerDialogue(params: {
  lines: {
    speaker: string;
    gender?: "male" | "female" | "unknown";
    voice?: string;
    text: string;
    style?: string;
    language?: NeuralLanguageCode;
  }[];
  rate?: number;
  pitchSemitones?: number;
  format?: "wav" | "mp3";
}): Promise<{
  url: string;
  blob: Blob;
  provider: string;
}> {
  const res = await fetch("/api/tts/dialogue", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      lines: params.lines.map((l) => ({
        speaker: l.speaker,
        gender: l.gender === "male" ? "male" : "female",
        voice: l.voice,
        text: l.text,
        style: l.style,
        language: l.language && l.language !== "auto" ? l.language : undefined,
      })),
      rate: params.rate ?? 1,
      pitchSemitones: params.pitchSemitones ?? 0,
      format: params.format ?? "wav",
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(
      errBody.error || `Multi-speaker dialogue synthesis failed (HTTP ${res.status})`
    );
  }

  const blob = await res.blob();
  if (blob.size === 0) {
    throw new Error("Received empty audio buffer from multi-speaker synthesis.");
  }
  return {
    url: URL.createObjectURL(blob),
    blob,
    provider: res.headers.get("x-apsara-model") || "multi-speaker",
  };
}

const voxcpm2OnlyCache = new Map<string, Blob>();

export async function checkVoxCpm2KhmerServer(serverUrl: string): Promise<{
  online: boolean;
  baseUrl: string;
  modelLabel: string;
}> {
  const clean = serverUrl.trim().replace(/\/+$/, "") || "http://127.0.0.1:8765";
  const manifest = await probeApsaraManifest(clean, 1500);
  if (manifest) {
    const voxEngine = manifest.engines?.tts?.find((e) => e.id === "voxcpm2");
    return {
      online: Boolean(voxEngine?.available ?? true),
      baseUrl: clean,
      modelLabel: voxEngine?.name || "VoxCPM2 (ravuthz/VoxCPM2-khmer)",
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`${clean}/health`, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (res.ok) {
      return {
        online: true,
        baseUrl: clean,
        modelLabel: "VoxCPM2 (ravuthz/VoxCPM2-khmer)",
      };
    }
  } catch {
    // offline
  } finally {
    clearTimeout(timer);
  }

  return {
    online: false,
    baseUrl: clean,
    modelLabel: "ravuthz/VoxCPM2-khmer",
  };
}

export async function synthesizeVoxCpm2KhmerOnly(params: {
  text: string;
  voice?: ApsaraVoice;
  preset?: PresetKey;
  cloneMode?: "continuation" | "zeroshot" | "style_only";
  styleOverride?: string;
  normalize?: boolean;
  voxcpmServerUrl?: string;
}): Promise<{
  url: string;
  blob: Blob;
  source: "local-voxcpm2";
  model: "ravuthz/VoxCPM2-khmer";
}> {
  const cleanUrl =
    params.voxcpmServerUrl?.trim().replace(/\/+$/, "") ||
    "http://127.0.0.1:8765";
  const voiceName = params.voice?.name ?? "Sophon";
  const preset = params.preset ?? params.voice?.recommendedPreset ?? "teacher";
  const cloneMode = params.cloneMode ?? "continuation";
  const normalize = params.normalize ?? true;

  const cacheKey = JSON.stringify([
    cleanUrl,
    params.text.trim(),
    voiceName,
    preset,
    cloneMode,
    normalize,
    params.styleOverride ?? "",
  ]);
  const cachedBlob = voxcpm2OnlyCache.get(cacheKey);
  if (cachedBlob) {
    return {
      url: URL.createObjectURL(cachedBlob),
      blob: cachedBlob,
      source: "local-voxcpm2",
      model: "ravuthz/VoxCPM2-khmer",
    };
  }

  let res: Response;
  try {
    res = await fetch(`${cleanUrl}/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: params.text,
        voice: voiceName,
        preset,
        clone_mode: cloneMode,
        normalize,
        style: params.styleOverride,
        response_format: "wav",
      }),
    });
  } catch {
    throw new Error(
      `មិនអាចភ្ជាប់ទៅ VoxCPM2-khmer Server (${cleanUrl}/tts) បានទេ។ មុខងារ ApsaraVox 23 នេះភ្ជាប់ផ្តាច់មុខជាមួយ ravuthz/VoxCPM2-khmer តែមួយគត់ (មិនប្រើ Gemini/Google TTS) — សូមបើក "python scripts/tts_server.py" នៅលើម៉ាស៊ីនអ្នក ឬបញ្ចូល URL របស់ VoxCPM2-khmer Server។`
    );
  }

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ detail: res.statusText }));
    const errMsg =
      errBody.detail || errBody.error || `HTTP ${res.status} ${res.statusText}`;
    throw new Error(`VoxCPM2-khmer Error (${cleanUrl}): ${errMsg}`);
  }

  const blob = await res.blob();
  if (blob.size === 0) {
    throw new Error("VoxCPM2-khmer Server បានត្រឡប់ឯកសារសំឡេងទទេ។");
  }

  if (voxcpm2OnlyCache.size >= 40) {
    const oldest = voxcpm2OnlyCache.keys().next().value;
    if (oldest) voxcpm2OnlyCache.delete(oldest);
  }
  voxcpm2OnlyCache.set(cacheKey, blob);

  return {
    url: URL.createObjectURL(blob),
    blob,
    source: "local-voxcpm2",
    model: "ravuthz/VoxCPM2-khmer",
  };
}

export async function transcribeKhmerAudio(params: {
  audioBlob: Blob;
  mimeType?: string;
  engine: SttEngine;
  language: NeuralLanguageCode;
  outputFormat: "text" | "srt";
  localServer?: DiscoveryManifest | null;
}): Promise<{
  text: string;
  engine: string;
  model: string;
  latencyMs: number;
  via: string;
}> {
  const mime = params.mimeType || params.audioBlob.type || "audio/wav";
  const audioBase64 = await blobToBase64(params.audioBlob);

  // Smart Auto-Connect: try real Azure AI Speech STT first when configured
  if (params.engine === "auto" && (await isAzureSpeechConfigured())) {
    try {
      const res = await fetch("/api/stt/azure", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audioBase64,
          mimeType: mime,
          language: params.language,
          outputFormat: params.outputFormat,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const text = String(data.text || "");
        if (text.trim()) {
          return {
            text,
            engine: String(data.engine || "azure"),
            model: String(data.model || "azure-ai-speech"),
            latencyMs: Number(data.latencyMs ?? 0),
            via: "azure-ai-speech",
          };
        }
      }
    } catch {
      // Fall through cleanly to local server / Gemini / Whisper
    }
  }

  const shouldTryLocal =
    Boolean(params.localServer) &&
    (params.engine === "whisper" || params.engine === "mms" || params.engine === "auto");

  if (shouldTryLocal && params.localServer) {
    const target =
      params.localServer.endpoints?.stt || `${params.localServer.baseUrl}/stt`;
    try {
      const res = await fetch(target, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audio_base64: audioBase64,
          mime_type: mime,
          engine: params.engine,
          language: params.language,
          output_format: params.outputFormat,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        return {
          text: String(data.text || ""),
          engine: String(data.engine || params.engine),
          model: String(data.model || ""),
          latencyMs: Number(data.latency_ms ?? data.latencyMs ?? 0),
          via: params.localServer.baseUrl,
        };
      }
      if (params.engine !== "auto") {
        const err = await res.json().catch(() => ({ detail: res.statusText }));
        throw new Error(err.detail || `Local STT failed (HTTP ${res.status})`);
      }
    } catch (err) {
      if (params.engine === "whisper" || params.engine === "mms") {
        throw err instanceof Error
          ? err
          : new Error("Failed to reach local STT server.");
      }
    }
  }

  if (params.engine === "whisper" && !params.localServer) {
    const t0 = performance.now();
    const [{ analyzeWithZeroKeyWhisper }, { decodeBlobTo16kMono }, { formatDiarizedSrt }] =
      await Promise.all([
        import("../services/whisperLocalClient"),
        import("./webSpeechVoiceTyping"),
        import("../services/khmerSpeech"),
      ]);
    const samples = await decodeBlobTo16kMono(params.audioBlob);
    const res = await analyzeWithZeroKeyWhisper({
      audioSamples: samples,
      wavBlob: params.audioBlob,
      sampleRate: 16000,
      languageMode:
        params.language === "km"
          ? "km"
          : params.language === "auto"
          ? "auto"
          : "translate-km",
      sourceLang: params.language === "en" ? "en" : params.language === "km" ? "km" : "auto",
      translateToTarget: false,
      targetLang: "km",
      modelChoice: "auto",
      localServer: null,
    });
    const text =
      params.outputFormat === "srt"
        ? formatDiarizedSrt(res.segments, "original")
        : res.segments.map((s) => s.text).join("\n").trim();
    return {
      text,
      engine: "browser-whisper",
      model: res.usedModel,
      latencyMs: Math.round(performance.now() - t0),
      via: "browser-onnx (no-api-key)",
    };
  }

  if (params.engine === "mms" && !params.localServer) {
    throw new Error(
      `ម៉ាស៊ីន MMS ដំណើរការ Offline លើកុំព្យូទ័រផ្ទាល់។ សូមបើក "python scripts/tts_server.py" នៅលើម៉ាស៊ីនអ្នក ឬជ្រើស "Auto" / "Whisper" / "Gemini"។`
    );
  }

  if (params.engine === "azure") {
    const res = await fetch("/api/stt/azure", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audioBase64,
        mimeType: mime,
        language: params.language,
        outputFormat: params.outputFormat,
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(
        err.error || `Azure AI Speech transcription failed (HTTP ${res.status})`
      );
    }
    const data = await res.json();
    return {
      text: String(data.text || ""),
      engine: String(data.engine || "azure"),
      model: String(data.model || "azure-ai-speech"),
      latencyMs: Number(data.latencyMs ?? 0),
      via: "azure-ai-speech",
    };
  }

  const res = await fetch("/api/stt/transcribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      audioBase64,
      mimeType: mime,
      language: params.language,
      outputFormat: params.outputFormat,
      engine: "gemini",
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `Gemini transcription failed (HTTP ${res.status})`);
  }

  const data = await res.json();
  return {
    text: String(data.text || ""),
    engine: String(data.engine || "gemini"),
    model: String(data.model || "gemini-3.5-transcribe"),
    latencyMs: Number(data.latencyMs ?? 0),
    via: window.location.origin,
  };
}

export async function downloadAudioAsFormat(
  src: string,
  downloadName: string,
  targetFormat: "mp3" | "wav"
): Promise<void> {
  const res = await fetch(src);
  if (!res.ok) {
    throw new Error(`Failed to fetch audio stream (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  const base = downloadName.replace(/\.[^.]+$/, "") || "apsaravox_audio";
  const finalName = `${base}.${targetFormat}`;

  const mime = (blob.type || "").toLowerCase();
  const srcLower = `${src} ${downloadName}`.toLowerCase();
  const alreadyMp3 = mime.includes("mpeg") || mime.includes("mp3") || srcLower.includes(".mp3");
  const alreadyWav = mime.includes("wav") || srcLower.includes(".wav");

  let outBlob = blob;
  if (
    (targetFormat === "mp3" && !alreadyMp3) ||
    (targetFormat === "wav" && !alreadyWav)
  ) {
    const audioBase64 = await blobToBase64(blob);
    const sourceExt = alreadyMp3
      ? ".mp3"
      : alreadyWav
      ? ".wav"
      : mime.includes("webm")
      ? ".webm"
      : mime.includes("ogg")
      ? ".ogg"
      : mime.includes("mp4") || mime.includes("m4a")
      ? ".m4a"
      : ".bin";

    const convRes = await fetch("/api/audio/convert", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ audioBase64, targetFormat, sourceExt }),
    });
    if (!convRes.ok) {
      const err = await convRes.json().catch(() => ({ error: convRes.statusText }));
      throw new Error(err.error || `Failed to convert audio to ${targetFormat.toUpperCase()}`);
    }
    outBlob = await convRes.blob();
  }

  const url = URL.createObjectURL(outBlob);
  const a = document.createElement("a");
  a.href = url;
  a.download = finalName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface SpeakerDiarizationSegment {
  id: string;
  speakerId: string;
  speakerLabel: string;
  gender: "male" | "female" | "unknown";
  startSec: number;
  endSec: number;
  text: string;
}

export async function diarizeAudioWithSpeakers(params: {
  audioBlob: Blob;
  mimeType?: string;
  language: NeuralLanguageCode;
  engine?: SttEngine;
  localServer?: DiscoveryManifest | null;
}): Promise<{
  segments: SpeakerDiarizationSegment[];
  engine: string;
  model: string;
  latencyMs: number;
  via: string;
}> {
  const t0 = performance.now();
  const mime = params.mimeType || params.audioBlob.type || "audio/wav";
  const audioBase64 = await blobToBase64(params.audioBlob);

  // 0. Azure AI Speech Fast Transcription + Diarization when explicitly selected or configured in auto mode
  const shouldTryAzureDiarize =
    params.engine === "azure" ||
    (params.engine === "auto" && (await isAzureSpeechConfigured()));

  if (shouldTryAzureDiarize) {
    try {
      const res = await fetch("/api/stt/azure", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audioBase64,
          mimeType: mime,
          language: params.language,
          outputFormat: "diarization",
        }),
      });
      if (!res.ok) {
        if (params.engine === "azure") {
          const err = await res.json().catch(() => ({ error: res.statusText }));
          throw new Error(
            err.error || `Azure AI Speech diarization failed (HTTP ${res.status})`
          );
        }
      } else {
        const data = await res.json();
        const raw = Array.isArray(data?.segments) ? data.segments : [];
        const segments: SpeakerDiarizationSegment[] =
          raw.length > 0
            ? raw.map((s: Record<string, unknown>, idx: number) => ({
                id: String(s.id || `az_seg_${idx + 1}`),
                speakerId: String(s.speakerId || `SPK_${idx + 1}`),
                speakerLabel: String(s.speakerLabel || `អ្នកនិយាយ ${idx + 1}`),
                gender:
                  s.gender === "male" || s.gender === "female"
                    ? s.gender
                    : "unknown",
                startSec: Number(s.startSec ?? 0),
                endSec: Number(s.endSec ?? 0),
                text: String(s.text ?? "").trim(),
              }))
            : String(data?.text || "").trim()
            ? [
                {
                  id: "az_seg_1",
                  speakerId: "SPK_1",
                  speakerLabel: "អ្នកនិយាយ 1",
                  gender: "unknown",
                  startSec: 0,
                  endSec: 0,
                  text: String(data.text).trim(),
                },
              ]
            : [];
        if (segments.length > 0 || params.engine === "azure") {
          return {
            segments,
            engine: "azure-diarization",
            model: String(data?.model || "azure-fast-transcription"),
            latencyMs: Number(data?.latencyMs ?? Math.round(performance.now() - t0)),
            via: "azure-ai-speech",
          };
        }
      }
    } catch (err) {
      if (params.engine === "azure") {
        throw err;
      }
      // In auto mode, gracefully fall through to Gemini / browser Whisper diarization
    }
  }

  // 1. Try server-side speaker diarization (/api/analyze-speakers)
  try {
    const res = await fetch("/api/analyze-speakers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audioBase64,
        mimeType: mime,
        languageHint: params.language,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      const raw = Array.isArray(data?.segments) ? data.segments : [];
      if (raw.length > 0) {
        const segments: SpeakerDiarizationSegment[] = raw.map(
          (s: Record<string, unknown>, idx: number) => ({
            id: String(s.id || `seg_${idx + 1}`),
            speakerId: String(s.speakerId || `SPK_${idx + 1}`),
            speakerLabel: String(s.speakerLabel || `អ្នកនិយាយ ${idx + 1}`),
            gender:
              s.gender === "male" || s.gender === "female"
                ? s.gender
                : "unknown",
            startSec: Number(s.startSec ?? 0),
            endSec: Number(s.endSec ?? 0),
            text: String(s.text ?? "").trim(),
          })
        );
        return {
          segments,
          engine: "gemini-diarization",
          model: String(data?.model || "gemini-4-hydrogen"),
          latencyMs: Math.round(performance.now() - t0),
          via: "cloud-diarization",
        };
      }
    }
  } catch {
    // Fall through to zero-key browser Whisper diarization
  }

  // 2. Fallback: zero-key local browser Whisper ONNX + pitch-based speaker separation
  const [{ analyzeWithZeroKeyWhisper }, { decodeBlobTo16kMono }] =
    await Promise.all([
      import("../services/whisperLocalClient"),
      import("./webSpeechVoiceTyping"),
    ]);
  const samples = await decodeBlobTo16kMono(params.audioBlob);
  const res = await analyzeWithZeroKeyWhisper({
    audioSamples: samples,
    wavBlob: params.audioBlob,
    sampleRate: 16000,
    languageMode:
      params.language === "km"
        ? "km"
        : params.language === "auto"
        ? "auto"
        : "translate-km",
    sourceLang:
      params.language === "en" ? "en" : params.language === "km" ? "km" : "auto",
    translateToTarget: false,
    targetLang: "km",
    modelChoice: "auto",
    localServer: params.localServer ?? null,
  });

  const segments: SpeakerDiarizationSegment[] = res.segments.map((s, idx) => ({
    id: s.id || `wseg_${idx + 1}`,
    speakerId: s.speakerId || `SPK_${idx + 1}`,
    speakerLabel: s.speakerLabel || `អ្នកនិយាយ ${idx + 1}`,
    gender: s.gender === "male" || s.gender === "female" ? s.gender : "unknown",
    startSec: Number(s.startSec ?? 0),
    endSec: Number(s.endSec ?? 0),
    text: String(s.text ?? "").trim(),
  }));

  return {
    segments,
    engine: "browser-whisper-diarization",
    model: res.usedModel,
    latencyMs: Math.round(performance.now() - t0),
    via: "local-browser-onnx (no-api-key)",
  };
}


