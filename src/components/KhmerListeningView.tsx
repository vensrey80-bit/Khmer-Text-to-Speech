import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AudioLines,
  Check,
  Copy,
  Download,
  Eraser,
  ExternalLink,
  Loader2,
  Mic,
  Pause,
  Play,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import {
  VOICE_PRESETS,
  type ApsaraVoice,
  type PresetKey,
} from "../data/unifiedCatalog";
import {
  KIRI_DEFAULT_KM_TEXT,
  KIRI_SOURCE_URL,
  KIRI_WAVEFORM_HEIGHTS,
} from "../data/kiriStudioStyle";
import { getVoiceAvatarUrl } from "../data/voiceAvatars";
import { normalizeKhmerText } from "../utils/khmerUtils";
import {
  classifyGenderFromPitch,
  estimateMedianPitchHz,
} from "../utils/pitchGender";
import { decodeBlobTo16kMono } from "../utils/webSpeechVoiceTyping";
import {
  AZURE_FALLBACK_VOICES,
  checkAzureSpeechStatus,
  checkKhmerOpenStatus,
  checkKhmerVitsStatus,
  clearAzureSpeechStatusCache,
  downloadAudioAsFormat,
  fetchAzureSpeechVoices,
  GEMINI_NEURAL_VOICES,
  MULTILINGUAL_NEURAL_LANGUAGES,
  synthesizeKhmerPreview,
  synthesizeMultiSpeakerDialogue,
  type AzureSpeechStatus,
  type AzureSpeechVoice,
  type KhmerOpenStatus,
  type KhmerVitsStatus,
  type NeuralLanguageCode,
  type SpeakerDiarizationSegment,
  type TtsEngineMode,
} from "../utils/ttsClient";
import { KiriOrb } from "./KiriOrb";
import { LiveSpokenText, SpeakingAvatar } from "./SpeakingAvatar";

export interface IncomingTtsRequest {
  id: number;
  text: string;
  autoPlay?: boolean;
  language?: NeuralLanguageCode;
  segments?: SpeakerDiarizationSegment[];
}

interface KhmerListeningViewProps {
  voices: ApsaraVoice[];
  localServerUrl?: string;
  prefilledText?: string;
  autoBridgeRequest?: IncomingTtsRequest | null;
  onSendAudioToStt?: (payload: {
    blob: Blob;
    name: string;
    autoTranscribe?: boolean;
    format?: "text" | "srt" | "diarization";
  }) => void;
}

interface ListenClip {
  id: string;
  voiceId?: string;
  voiceName: string;
  presetLabel: string;
  text: string;
  url: string;
  blob?: Blob;
  downloadName: string;
  durationSec?: number;
  createdAt: string;
}

interface CustomNeuralVoiceProfile {
  id: string;
  name: string;
  baseVoiceName: string;
  neuralVoice: string;
  language: NeuralLanguageCode;
  voiceDesignPrompt: string;
  engineMode: TtsEngineMode;
  preset: PresetKey;
  rate: number;
  pitchSemitones: number;
  samplePitchHz?: number;
  sampleGender?: "male" | "female" | "unknown";
}

const CUSTOM_VOICES_STORAGE_KEY = "apsaravox_custom_neural_voices";

function loadCustomVoices(): CustomNeuralVoiceProfile[] {
  try {
    const raw = localStorage.getItem(CUSTOM_VOICES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const TEST_PHRASES = [
  {
    id: "kiri",
    label: "ស្វាគមន៍ Kiri Style",
    preset: "storyteller" as PresetKey,
    text: KIRI_DEFAULT_KM_TEXT,
  },
  {
    id: "greeting",
    label: "សួស្តី & ណែនាំខ្លួន",
    preset: "teacher" as PresetKey,
    text: "សួស្តីអ្នកទាំងអស់គ្នា! ស្វាគមន៍មកកាន់កម្មវិធីស្តាប់សាកល្បងភាសាខ្មែរ កម្រិតច្បាស់ល្អ និងធម្មជាតិ។",
  },
  {
    id: "story",
    label: "និទានរឿងខ្មែរ",
    preset: "storyteller" as PresetKey,
    text: "កាលពីព្រេងនាយ នៅក្បែរជើងភ្នំដងរែក មានភូមិដ៏សុខសាន្តមួយ ដែលប្រជាជនរស់នៅដោយក្តីស្រឡាញ់ និងសាមគ្គីភាព។",
  },
  {
    id: "news",
    label: "អានព័ត៌មាន",
    preset: "news_anchor" as PresetKey,
    text: "ព័ត៌មានបច្ចេកវិទ្យាថ្ងៃនេះ៖ បច្ចេកវិទ្យាបម្លែងអក្សរខ្មែរទៅជាសំឡេង ជួយសម្រួលការផលិតវីដេអូអប់រំ និងសៀវភៅសំឡេងបានលឿនជាងមុន។",
  },
  {
    id: "numbers",
    label: "លេខ & ភាគរយ (2026 / 100%)",
    preset: "short_reel" as PresetKey,
    text: "នៅឆ្នាំ 2026 នេះ យើងអាចផលិតសំឡេងខ្មែរ 48 kHz បាន 100% ដោយឥតគិតថ្លៃ API ឡើយ!",
  },
];

const FEATURED_PILL_NAMES = [
  "Maly",
  "Sophon",
  "Sota",
  "Piseth",
  "Sophea",
  "Chantha",
];

function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const mins = Math.floor(sec / 60);
  const secs = Math.floor(sec % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export const KhmerListeningView: React.FC<KhmerListeningViewProps> = ({
  voices,
  localServerUrl,
  prefilledText,
  autoBridgeRequest,
  onSendAudioToStt,
}) => {
  const [studioTab, setStudioTab] = useState<"tts" | "reference">("tts");
  const [text, setText] = useState(prefilledText || KIRI_DEFAULT_KM_TEXT);
  const [selectedVoiceName, setSelectedVoiceName] = useState("Maly");
  const [selectedPreset, setSelectedPreset] = useState<PresetKey>("storyteller");
  const [engineMode, setEngineMode] = useState<TtsEngineMode>("preview");
  const [language, setLanguage] = useState<NeuralLanguageCode>("auto");
  const [neuralVoice, setNeuralVoice] = useState<string>("auto");
  const [azureVoiceName, setAzureVoiceName] = useState<string>("km-KH-SreymomNeural");
  const [azureStatus, setAzureStatus] = useState<AzureSpeechStatus | null>(null);
  const [checkingAzure, setCheckingAzure] = useState(false);
  const [azureVoices, setAzureVoices] = useState<AzureSpeechVoice[]>(AZURE_FALLBACK_VOICES);
  const [voiceDesignPrompt, setVoiceDesignPrompt] = useState<string>("");
  const [openStatus, setOpenStatus] = useState<KhmerOpenStatus | null>(null);
  const [vitsStatus, setVitsStatus] = useState<KhmerVitsStatus | null>(null);
  const [rate, setRate] = useState<number>(1);
  const [pitchSemitones, setPitchSemitones] = useState<number>(0);
  const [customVoices, setCustomVoices] = useState<CustomNeuralVoiceProfile[]>(
    () => loadCustomVoices()
  );
  const [newCustomName, setNewCustomName] = useState("");
  const [activeCustomId, setActiveCustomId] = useState<string | null>(null);
  const [trainingSampleInfo, setTrainingSampleInfo] = useState<{
    name: string;
    pitchHz: number | null;
    gender: "male" | "female" | "unknown";
  } | null>(null);
  const [recordingSample, setRecordingSample] = useState(false);
  const [analyzingSample, setAnalyzingSample] = useState(false);
  const sampleRecorderRef = useRef<MediaRecorder | null>(null);
  const sampleChunksRef = useRef<Blob[]>([]);
  const sampleInputRef = useRef<HTMLInputElement | null>(null);
  const lastHandledBridgeIdRef = useRef<number | null>(null);
  const [autoSendToStt, setAutoSendToStt] = useState(false);
  const [autoNormalize, setAutoNormalize] = useState(true);
  const [showControls, setShowControls] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clips, setClips] = useState<ListenClip[]>([]);
  const [activeClipId, setActiveClipId] = useState<string | null>(null);
  const [copiedCloneCmd, setCopiedCloneCmd] = useState(false);

  // Integrated waveform audio player state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState<number>(1);
  const [downloadingFmt, setDownloadingFmt] = useState<"mp3" | "wav" | null>(null);
  const [autoPlayToken, setAutoPlayToken] = useState(0);

  useEffect(() => {
    if (prefilledText) {
      setText(prefilledText);
      setStudioTab("tts");
    }
  }, [prefilledText]);

  useEffect(() => {
    let active = true;
    void checkKhmerOpenStatus().then((status) => {
      if (!active || !status) return;
      setOpenStatus(status);
    });
    void checkKhmerVitsStatus().then((status) => {
      if (!active) return;
      if (status) {
        setVitsStatus(status);
      }
    });
    void checkAzureSpeechStatus().then((status) => {
      if (!active || !status) return;
      setAzureStatus(status);
      if (Array.isArray(status.defaultVoices) && status.defaultVoices.length > 0) {
        setAzureVoices(status.defaultVoices);
      }
      if (status.configured) {
        void fetchAzureSpeechVoices().then((res) => {
          if (!active) return;
          if (res.voices.length > 0) setAzureVoices(res.voices);
        });
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const selectedVoice = useMemo(
    () => voices.find((v) => v.name === selectedVoiceName) ?? voices[0],
    [voices, selectedVoiceName]
  );

  const pillVoices = useMemo(() => {
    const base = FEATURED_PILL_NAMES.map((n) =>
      voices.find((v) => v.name.toLowerCase() === n.toLowerCase())
    ).filter((v): v is ApsaraVoice => Boolean(v));
    if (
      selectedVoice &&
      !base.some((v) => v.id === selectedVoice.id)
    ) {
      return [selectedVoice, ...base];
    }
    return base.length > 0 ? base : voices.slice(0, 6);
  }, [voices, selectedVoice]);

  const spokenText = useMemo(
    () => (autoNormalize ? normalizeKhmerText(text) : text),
    [text, autoNormalize]
  );

  const activeClip = useMemo(
    () => clips.find((c) => c.id === activeClipId) ?? clips[0] ?? null,
    [clips, activeClipId]
  );

  const activeAudioUrl = activeClip?.url ?? null;
  const activeDownloadName = activeClip?.downloadName ?? "khmer_speech.wav";

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    setCurrentTime(0);
    setDuration(0);
    setIsPlaying(false);
    if (!activeAudioUrl) return;
    el.src = activeAudioUrl;
    el.playbackRate = speed;
    el.load();
    if (autoPlayToken > 0) {
      el.play()
        .then(() => setIsPlaying(true))
        .catch((err) => {
          setIsPlaying(false);
          if (
            err instanceof DOMException &&
            (err.name === "NotAllowedError" || err.name === "AbortError")
          ) {
            return;
          }
          setError(err instanceof Error ? err.message : "Audio playback failed.");
        });
    }
  }, [activeAudioUrl, autoPlayToken]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = speed;
    }
  }, [speed]);

  const localCloneCommand = useMemo(() => {
    if (engineMode === "vits-khmer") {
      return (
        vitsStatus?.runCommand ||
        "python scripts/khmer_vits_tts.py --serve --port 8766"
      );
    }
    const voiceName = selectedVoice?.name ?? "Maly";
    const safeText = spokenText.trim().replace(/"/g, '\\"');
    return `python scripts/khmer_tts.py --voice "${voiceName}" --preset "${selectedPreset}" --text "${safeText}" --output "${voiceName.toLowerCase()}_out.wav"`;
  }, [engineMode, vitsStatus, selectedVoice, selectedPreset, spokenText]);

  const handleCopyCloneCmd = async () => {
    await navigator.clipboard.writeText(localCloneCommand);
    setCopiedCloneCmd(true);
    setTimeout(() => setCopiedCloneCmd(false), 1800);
  };

  const calibrateCustomVoiceFromBlob = async (blob: Blob, label: string) => {
    setAnalyzingSample(true);
    setError(null);
    try {
      const samples = await decodeBlobTo16kMono(blob);
      const pitchHz = estimateMedianPitchHz(samples, 16000);
      const gender = classifyGenderFromPitch(pitchHz);
      setTrainingSampleInfo({ name: label, pitchHz, gender });
      if (gender === "male") {
        setNeuralVoice("Charon");
        if (pitchHz) {
          const refHz = 120;
          const st = Math.max(-4, Math.min(4, Math.round(12 * Math.log2(pitchHz / refHz) * 2) / 2));
          setPitchSemitones(st);
        }
        setVoiceDesignPrompt(
          (prev) =>
            prev.trim() ||
            `Natural warm male voice calibrated around ${pitchHz ? Math.round(pitchHz) : 120} Hz, clear articulation`
        );
      } else if (gender === "female") {
        setNeuralVoice("Kore");
        if (pitchHz) {
          const refHz = 210;
          const st = Math.max(-4, Math.min(4, Math.round(12 * Math.log2(pitchHz / refHz) * 2) / 2));
          setPitchSemitones(st);
        }
        setVoiceDesignPrompt(
          (prev) =>
            prev.trim() ||
            `Natural warm female voice calibrated around ${pitchHz ? Math.round(pitchHz) : 210} Hz, expressive tone`
        );
      }
      if (!newCustomName.trim()) {
        const cleanBase = label.replace(/\.[^.]+$/, "").slice(0, 20);
        setNewCustomName(cleanBase || "My Neural Voice");
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? `មិនអាចវិភាគគំរូសំឡេងបានទេ៖ ${err.message}`
          : "មិនអាចវិភាគគំរូសំឡេងបានទេ។"
      );
    } finally {
      setAnalyzingSample(false);
    }
  };

  const handleToggleRecordTrainingSample = async () => {
    if (recordingSample && sampleRecorderRef.current) {
      sampleRecorderRef.current.stop();
      setRecordingSample(false);
      return;
    }
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      sampleChunksRef.current = [];
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) sampleChunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(sampleChunksRef.current, {
          type: rec.mimeType || "audio/webm",
        });
        void calibrateCustomVoiceFromBlob(blob, `custom_sample_${Date.now()}.webm`);
      };
      sampleRecorderRef.current = rec;
      rec.start();
      setRecordingSample(true);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Microphone error: ${err.message}`
          : "Microphone access was denied."
      );
    }
  };

  const handleSaveCustomVoice = () => {
    const trimmed = newCustomName.trim();
    if (!trimmed) return;
    const profile: CustomNeuralVoiceProfile = {
      id: `custom_${Date.now()}`,
      name: trimmed,
      baseVoiceName: selectedVoiceName,
      neuralVoice,
      language,
      voiceDesignPrompt: voiceDesignPrompt.trim(),
      engineMode,
      preset: selectedPreset,
      rate,
      pitchSemitones,
      samplePitchHz: trainingSampleInfo?.pitchHz ?? undefined,
      sampleGender: trainingSampleInfo?.gender,
    };
    const next = [profile, ...customVoices].slice(0, 20);
    setCustomVoices(next);
    setActiveCustomId(profile.id);
    setNewCustomName("");
    try {
      localStorage.setItem(CUSTOM_VOICES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  };

  const handleApplyCustomVoice = (profile: CustomNeuralVoiceProfile) => {
    setActiveCustomId(profile.id);
    setSelectedVoiceName(profile.baseVoiceName);
    setNeuralVoice(profile.neuralVoice || "auto");
    setLanguage(profile.language || "auto");
    setVoiceDesignPrompt(profile.voiceDesignPrompt || "");
    setEngineMode(profile.engineMode);
    setSelectedPreset(profile.preset);
    setRate(profile.rate);
    setPitchSemitones(profile.pitchSemitones);
  };

  const handleDeleteCustomVoice = (id: string) => {
    const next = customVoices.filter((p) => p.id !== id);
    setCustomVoices(next);
    if (activeCustomId === id) setActiveCustomId(null);
    try {
      localStorage.setItem(CUSTOM_VOICES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleWrapSsml = () => {
    const clean = text.trim();
    if (!clean) return;
    const stripped = clean
      .replace(/<\/?speak[^>]*>/gi, "")
      .replace(/<\/?prosody[^>]*>/gi, "")
      .trim();
    const ratePct = `${Math.round(rate * 100)}%`;
    const pitchTag =
      pitchSemitones >= 0 ? `+${pitchSemitones}st` : `${pitchSemitones}st`;
    setText(`<speak><prosody rate="${ratePct}" pitch="${pitchTag}">${stripped}</prosody></speak>`);
  };

  const handleInsertBreak = (ms: number) => {
    setText((prev) => `${prev.trim()} <break time="${ms}ms"/> `.trimStart());
  };

  const handleSynthesize = async (overrideText?: string, overrideLanguage?: NeuralLanguageCode) => {
    const rawTarget = overrideText !== undefined ? overrideText : text;
    const clean = (autoNormalize ? normalizeKhmerText(rawTarget) : rawTarget).trim();
    if (!clean) return;
    setLoading(true);
    setError(null);
    try {
      const { url, blob, source, sampleRateHz, fallbackUsed, provider } =
        await synthesizeKhmerPreview({
          text: clean,
          voice: selectedVoice,
          preset: selectedPreset,
          localServerUrl,
          engineMode,
          rate,
          pitchSemitones,
          language: overrideLanguage ?? language,
          neuralVoice,
          azureVoiceName,
          voiceDesignPrompt,
        });
      const id = `clip_${Date.now()}`;
      const genderLabel =
        selectedVoice?.gender === "male"
          ? "Male"
          : selectedVoice?.gender === "neutral"
          ? "Character"
          : "Female";
      const slug = (selectedVoice?.name ?? "khmer")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_");
      const srKhz = sampleRateHz ? sampleRateHz / 1000 : 48;
      const downloadName =
        source === "azure-ai-speech"
          ? `azure_${(provider || azureVoiceName).toLowerCase().replace(/[^a-z0-9]+/g, "_")}.wav`
          : source === "khmer-tts-open-offline"
          ? `khmer_open_offline_48k_${slug}.wav`
          : source === "khmertts-vits-local"
          ? `khmer_vits_48k_${slug}.wav`
          : source === "meta-mms-local" && fallbackUsed
          ? `vits_mms_48k_${slug}.wav`
          : source === "meta-mms-local"
          ? `mms_khmer_48k_${slug}.wav`
          : source === "local-voxcpm2"
          ? `cloned_${slug}.wav`
          : `neural_${slug}.wav`;
      const newClip: ListenClip = {
        id,
        voiceId: selectedVoice?.id,
        voiceName:
          source === "azure-ai-speech"
            ? `${provider || azureVoiceName} · Azure`
            : source === "khmer-tts-open-offline"
            ? `${selectedVoice?.name ?? "Khmer"} · Khmer-TTS Open`
            : source === "khmertts-vits-local"
            ? `${selectedVoice?.name ?? "Khmer"} · Khmer VITS`
            : source === "meta-mms-local" && fallbackUsed
            ? `${selectedVoice?.name ?? "Khmer"} · VITS ONNX (Base)`
            : source === "meta-mms-local"
            ? `${selectedVoice?.name ?? "Khmer"} · Meta MMS`
            : source === "local-voxcpm2"
            ? `${selectedVoice?.name ?? "Apsara"} (VoxCPM2)`
            : neuralVoice !== "auto"
            ? `${neuralVoice} · Neural`
            : `${selectedVoice?.name ?? "Khmer"} (${genderLabel})`,
        presetLabel:
          source === "azure-ai-speech"
            ? `Azure AI Speech · SSML · ${rate.toFixed(2)}x`
            : source === "khmer-tts-open-offline"
            ? `Offline ONNX · ${srKhz}kHz`
            : source === "khmertts-vits-local"
            ? `khmerttsopensource/khmer-tts · ${srKhz}kHz`
            : source === "meta-mms-local" && fallbackUsed
            ? `Meta MMS base · ${srKhz}kHz Local`
            : source === "meta-mms-local"
            ? `48kHz Local · ${srKhz}kHz`
            : provider
            ? `${provider} · ${rate.toFixed(2)}x`
            : VOICE_PRESETS[selectedPreset].label,
        text: clean,
        url,
        blob,
        downloadName,
        createdAt: new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        }),
      };
      setClips((prev) => [newClip, ...prev].slice(0, 16));
      setActiveClipId(id);
      setAutoPlayToken((n) => n + 1);
      if (autoSendToStt && onSendAudioToStt && blob) {
        onSendAudioToStt({
          blob,
          name: downloadName,
          autoTranscribe: true,
          format: "diarization",
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to generate audio.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!autoBridgeRequest) return;
    if (lastHandledBridgeIdRef.current === autoBridgeRequest.id) return;
    lastHandledBridgeIdRef.current = autoBridgeRequest.id;
    setStudioTab("tts");
    if (autoBridgeRequest.language) {
      setLanguage(autoBridgeRequest.language);
    }
    if (autoBridgeRequest.text) {
      setText(autoBridgeRequest.text);
    }
    if (!autoBridgeRequest.autoPlay) return;

    if (autoBridgeRequest.segments && autoBridgeRequest.segments.length > 0) {
      setLoading(true);
      setError(null);
      void synthesizeMultiSpeakerDialogue({
        lines: autoBridgeRequest.segments.map((s) => ({
          speaker: s.speakerLabel,
          gender: s.gender,
          text: s.text,
          language: autoBridgeRequest.language,
        })),
        rate,
        pitchSemitones,
      })
        .then(({ url, blob, provider }) => {
          const id = `dlg_${Date.now()}`;
          const newClip: ListenClip = {
            id,
            voiceName: `Multi-Speaker (${autoBridgeRequest.segments!.length})`,
            presetLabel: `${provider} · Auto-Dub`,
            text: autoBridgeRequest.text,
            url,
            blob,
            downloadName: `dialogue_${Date.now()}.wav`,
            createdAt: new Date().toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            }),
          };
          setClips((prev) => [newClip, ...prev].slice(0, 16));
          setActiveClipId(id);
          setAutoPlayToken((n) => n + 1);
        })
        .catch((err) => {
          setError(
            err instanceof Error
              ? err.message
              : "Failed to auto-generate multi-speaker audio."
          );
        })
        .finally(() => setLoading(false));
    } else if (autoBridgeRequest.text.trim()) {
      void handleSynthesize(autoBridgeRequest.text, autoBridgeRequest.language);
    }
  }, [autoBridgeRequest]);

  const handleSendActiveClipToStt = async (clipOverride?: ListenClip) => {
    const target = clipOverride ?? activeClip;
    if (!target || !onSendAudioToStt) return;
    try {
      let blob = target.blob;
      if (!blob) {
        const res = await fetch(target.url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        blob = await res.blob();
      }
      onSendAudioToStt({
        blob,
        name: target.downloadName,
        autoTranscribe: true,
        format: "diarization",
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "មិនអាចផ្ញើសំឡេងទៅ STT បានទេ។"
      );
    }
  };

  const handlePlayOriginalSample = () => {
    if (!selectedVoice?.sampleUrl) return;
    setError(null);
    const id = `orig_${selectedVoice.id}_${Date.now()}`;
    const newClip: ListenClip = {
      id,
      voiceId: selectedVoice.id,
      voiceName: selectedVoice.name,
      presetLabel:
        selectedVoice.source === "phumi"
          ? "សំឡេងដើម Phumi"
          : "សំឡេងដើម Apsara",
      text: selectedVoice.refText,
      url: selectedVoice.sampleUrl,
      downloadName: selectedVoice.filePath.split("/").pop() || selectedVoice.filePath,
      createdAt: new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
    };
    setClips((prev) => [newClip, ...prev].slice(0, 16));
    setActiveClipId(id);
    setAutoPlayToken((n) => n + 1);
  };

  const handleSelectVoice = (name: string) => {
    setSelectedVoiceName(name);
    const v = voices.find((item) => item.name === name);
    if (v) setSelectedPreset(v.recommendedPreset);
  };

  const handleTogglePlay = async () => {
    const el = audioRef.current;
    if (!el || !activeAudioUrl) return;
    if (isPlaying) {
      el.pause();
      setIsPlaying(false);
      return;
    }
    try {
      await el.play();
      setIsPlaying(true);
    } catch (err) {
      setIsPlaying(false);
      setError(err instanceof Error ? err.message : "Audio playback failed.");
    }
  };

  const handleSeekBar = (ratio: number) => {
    if (!audioRef.current || !duration) return;
    const target = Math.max(0, Math.min(duration, ratio * duration));
    audioRef.current.currentTime = target;
    setCurrentTime(target);
  };

  const handleCycleSpeed = () => {
    const options = [0.85, 1, 1.15];
    const nextIdx = (options.indexOf(speed) + 1) % options.length;
    setSpeed(options[nextIdx]);
  };

  const handleDownload = async (fmt: "mp3" | "wav") => {
    if (!activeAudioUrl || downloadingFmt) return;
    setDownloadingFmt(fmt);
    setError(null);
    try {
      await downloadAudioAsFormat(activeAudioUrl, activeDownloadName, fmt);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Failed to download ${fmt.toUpperCase()}.`
      );
    } finally {
      setDownloadingFmt(null);
    }
  };

  const handleDeleteClip = (id: string) => {
    setClips((prev) => {
      const target = prev.find((c) => c.id === id);
      if (target && target.url.startsWith("blob:")) {
        URL.revokeObjectURL(target.url);
      }
      return prev.filter((c) => c.id !== id);
    });
    if (activeClipId === id) {
      setActiveClipId(null);
      setIsPlaying(false);
      setCurrentTime(0);
      setDuration(0);
    }
  };

  const progressRatio = duration > 0 ? Math.min(1, currentTime / duration) : 0;

  return (
    <div className="space-y-6">
      <audio
        ref={audioRef}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) {
            setDuration(d);
            if (activeClip) {
              setClips((prev) =>
                prev.map((c) =>
                  c.id === activeClip.id
                    ? { ...c, durationSec: Number(d.toFixed(2)) }
                    : c
                )
              );
            }
          }
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onEnded={() => setIsPlaying(false)}
        onPause={() => setIsPlaying(false)}
        onError={() => {
          setIsPlaying(false);
          if (audioRef.current?.getAttribute("src")) {
            setError("Unable to decode audio stream in browser.");
          }
        }}
        className="hidden"
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Main KiriTTS-Style Generate Speech Studio Card */}
        <div className="lg:col-span-8 space-y-4">
          <div className="kiri-studio">
            {/* Top Strip: Segmented Tabs + Character Counter + Tools */}
            <div className="kiri-studio-divider flex flex-col gap-2.5 border-b px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-4">
              <div
                role="tablist"
                aria-label="Generate Speech Studio"
                className="kiri-tablist w-full sm:w-auto"
              >
                <button
                  role="tab"
                  type="button"
                  aria-selected={studioTab === "tts"}
                  onClick={() => setStudioTab("tts")}
                  className="kiri-tab flex-1 sm:flex-none"
                >
                  Text to Speech
                </button>
                <button
                  role="tab"
                  type="button"
                  aria-selected={studioTab === "reference"}
                  onClick={() => setStudioTab("reference")}
                  className="kiri-tab flex-1 sm:flex-none"
                >
                  Voice Reference ({voices.length})
                </button>
              </div>

              <div className="flex items-center justify-end gap-1.5">
                <span className="kiri-muted font-mono text-xs tabular-nums mr-1">
                  {spokenText.length}/1500
                </span>
                <button
                  type="button"
                  className="kiri-icon-btn"
                  aria-label="បម្លែងលេខខ្មែរស្វ័យប្រវត្តិ"
                  aria-pressed={autoNormalize}
                  title="បម្លែងលេខ & ភាគរយជាអក្សរខ្មែរ"
                  onClick={() => setAutoNormalize((v) => !v)}
                >
                  <Sparkles className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  className="kiri-icon-btn"
                  aria-label="កំណត់សំឡេង និងរចនាបថ"
                  aria-pressed={showControls}
                  title="ជ្រើសសំឡេងទាំង 57 & VoxCPM2 Preset"
                  onClick={() => setShowControls((v) => !v)}
                >
                  <SlidersHorizontal className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  className="kiri-icon-btn"
                  aria-label="សម្អាតអត្ថបទ"
                  title="Clear text"
                  onClick={() => setText("")}
                >
                  <Eraser className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="flex min-h-[340px] flex-col">
              {studioTab === "tts" ? (
                <div className="flex flex-1 flex-col p-5 sm:p-6">
                  {/* Subtle quick phrase chips */}
                  <div className="flex flex-wrap items-center gap-1.5 mb-3">
                    {TEST_PHRASES.map((phrase) => (
                      <button
                        key={phrase.id}
                        type="button"
                        onClick={() => {
                          setText(phrase.text);
                          setSelectedPreset(phrase.preset);
                        }}
                        className="kiri-chip"
                        style={{ fontFamily: "var(--font-khmer)" }}
                      >
                        {phrase.label}
                      </button>
                    ))}
                  </div>

                  {/* Borderless KiriTTS Composer Textarea */}
                  <textarea
                    maxLength={1500}
                    rows={5}
                    aria-label="Input Text"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    placeholder="សរសេរ ឬបិទភ្ជាប់អត្ថបទខ្មែរនៅទីនេះ..."
                    className="kiri-textarea min-h-[9rem] w-full flex-1"
                  />

                  {/* Optional Expandable Full 57-Voice, Multilingual Neural Voices, SSML & Custom Neural Voice Bar */}
                  {showControls && (
                    <div className="kiri-studio-divider mt-4 pt-4 border-t space-y-3">
                      <input
                        ref={sampleInputRef}
                        type="file"
                        accept="audio/*,.wav,.mp3,.m4a,.webm,.ogg"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void calibrateCustomVoiceFromBlob(f, f.name);
                          e.target.value = "";
                        }}
                      />

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                        <div>
                          <label className="kiri-muted block text-[11px] font-medium mb-1">
                            Speech Engine
                          </label>
                          <select
                            value={engineMode}
                            onChange={(e) =>
                              setEngineMode(e.target.value as TtsEngineMode)
                            }
                            className="kiri-select w-full px-3.5 py-2 text-xs"
                          >
                            <option value="preview">
                              Neural TTS (Gemini 3.8 + SSML)
                            </option>
                            <option value="azure">
                              Azure AI Speech (Microsoft Foundry · SSML)
                            </option>
                            <option value="khmer-open">
                              Khmer-TTS Open (Offline · ONNX)
                            </option>
                            <option value="vits-khmer">
                              Khmer VITS CPU (Local)
                            </option>
                            <option value="mms">
                              Meta MMS Khmer · 48kHz Local
                            </option>
                            <option value="auto">
                              Auto (Azure F0 → VoxCPM2 → Open → MMS)
                            </option>
                          </select>
                        </div>
                        <div>
                          <label className="kiri-muted block text-[11px] font-medium mb-1">
                            ភាសា (Multilingual)
                          </label>
                          <select
                            value={language}
                            onChange={(e) =>
                              setLanguage(e.target.value as NeuralLanguageCode)
                            }
                            className="kiri-select w-full px-3.5 py-2 text-xs"
                          >
                            {MULTILINGUAL_NEURAL_LANGUAGES.map((l) => (
                              <option key={l.code} value={l.code}>
                                {l.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="kiri-muted block text-[11px] font-medium mb-1">
                            {engineMode === "azure"
                              ? "Azure Neural Voice"
                              : "Neural Voice (Gemini)"}
                          </label>
                          {engineMode === "azure" ? (
                            <select
                              value={azureVoiceName}
                              onChange={(e) => {
                                setActiveCustomId(null);
                                setAzureVoiceName(e.target.value);
                              }}
                              className="kiri-select w-full px-3.5 py-2 text-xs"
                            >
                              {azureVoices.map((av) => (
                                <option key={av.shortName} value={av.shortName}>
                                  {av.displayName || av.shortName} ({av.locale})
                                </option>
                              ))}
                            </select>
                          ) : (
                            <select
                              value={neuralVoice}
                              onChange={(e) => {
                                setActiveCustomId(null);
                                setNeuralVoice(e.target.value);
                              }}
                              className="kiri-select w-full px-3.5 py-2 text-xs"
                            >
                              {GEMINI_NEURAL_VOICES.map((nv) => (
                                <option key={nv.id} value={nv.id}>
                                  {nv.label}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                        <div>
                          <label className="kiri-muted block text-[11px] font-medium mb-1">
                            Voice Profile ({voices.length})
                          </label>
                          <select
                            value={selectedVoiceName}
                            onChange={(e) => {
                              setActiveCustomId(null);
                              handleSelectVoice(e.target.value);
                            }}
                            className="kiri-select w-full px-3.5 py-2 text-xs"
                          >
                            {voices.map((v) => (
                              <option key={v.id} value={v.name}>
                                {v.nameKm ? `${v.name} · ${v.nameKm}` : v.name} (
                                {v.language} ·{" "}
                                {v.gender === "female"
                                  ? "Female"
                                  : v.gender === "male"
                                  ? "Male"
                                  : "Neutral"}
                                {v.source === "phumi" ? " · Phumi" : ""})
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="kiri-muted block text-[11px] font-medium mb-1">
                            Speaking Style (Preset)
                          </label>
                          <select
                            value={selectedPreset}
                            onChange={(e) =>
                              setSelectedPreset(e.target.value as PresetKey)
                            }
                            className="kiri-select w-full px-3.5 py-2 text-xs"
                          >
                            {(Object.keys(VOICE_PRESETS) as PresetKey[]).map(
                              (key) => (
                                <option key={key} value={key}>
                                  {VOICE_PRESETS[key].label} —{" "}
                                  {VOICE_PRESETS[key].khmerLabel}
                                </option>
                              )
                            )}
                          </select>
                        </div>
                        <div className="flex items-end">
                          <label className="inline-flex items-center gap-2 text-xs cursor-pointer py-2">
                            <input
                              type="checkbox"
                              checked={autoSendToStt}
                              onChange={(e) => setAutoSendToStt(e.target.checked)}
                              className="accent-orange-600 rounded"
                            />
                            <span style={{ fontFamily: "var(--font-khmer)" }}>
                              ភ្ជាប់ស្វ័យប្រវត្តិទៅ STT (បំប្លែង &amp; បែងចែកអ្នកនិយាយពេលបង្កើតរួច)
                            </span>
                          </label>
                        </div>
                      </div>

                      {/* SSML Speed / Pitch / Break Controls */}
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                        <div className="sm:col-span-4">
                          <div className="flex items-center justify-between text-[11px] mb-1">
                            <span className="kiri-muted font-medium">
                              ល្បឿន (SSML Rate)
                            </span>
                            <span className="font-mono tabular-nums font-semibold">
                              {rate.toFixed(2)}x
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0.5}
                            max={2.0}
                            step={0.05}
                            value={rate}
                            onChange={(e) => setRate(Number(e.target.value))}
                            className="w-full accent-orange-600"
                          />
                        </div>
                        <div className="sm:col-span-4">
                          <div className="flex items-center justify-between text-[11px] mb-1">
                            <span className="kiri-muted font-medium">
                              កម្រិតសំឡេង (SSML Pitch)
                            </span>
                            <span className="font-mono tabular-nums font-semibold">
                              {pitchSemitones >= 0
                                ? `+${pitchSemitones}`
                                : pitchSemitones}{" "}
                              st
                            </span>
                          </div>
                          <input
                            type="range"
                            min={-8}
                            max={8}
                            step={0.5}
                            value={pitchSemitones}
                            onChange={(e) =>
                              setPitchSemitones(Number(e.target.value))
                            }
                            className="w-full accent-orange-600"
                          />
                        </div>
                        <div className="sm:col-span-4 flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={handleWrapSsml}
                            className="kiri-chip flex-1 justify-center"
                          >
                            SSML Tag
                          </button>
                          <button
                            type="button"
                            onClick={() => handleInsertBreak(500)}
                            className="kiri-chip"
                            title="Insert 500ms pause"
                          >
                            +0.5s
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRate(1);
                              setPitchSemitones(0);
                            }}
                            className="kiri-chip"
                          >
                            Reset
                          </button>
                        </div>
                      </div>

                      {/* Custom Neural Voice Training / Voice Design */}
                      <div className="kiri-studio-divider pt-3 border-t space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="kiri-muted text-[11px] font-semibold">
                            ហ្វឹកហាត់សំឡេងផ្ទាល់ខ្លួន (Custom Neural Voice &amp; Voice Design)
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={analyzingSample}
                              onClick={() => sampleInputRef.current?.click()}
                              className="kiri-chip inline-flex items-center gap-1"
                            >
                              <Upload className="w-3 h-3" />
                              ផ្ទុកសំឡេងគំរូ
                            </button>
                            <button
                              type="button"
                              disabled={analyzingSample}
                              onClick={() => void handleToggleRecordTrainingSample()}
                              className="kiri-chip inline-flex items-center gap-1"
                            >
                              {recordingSample ? (
                                <>
                                  <Square className="w-3 h-3 text-red-500" />
                                  ឈប់ថត
                                </>
                              ) : analyzingSample ? (
                                <>
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                  វិភាគ...
                                </>
                              ) : (
                                <>
                                  <Mic className="w-3 h-3" />
                                  ថតគំរូសំឡេង
                                </>
                              )}
                            </button>
                          </div>
                        </div>

                        {trainingSampleInfo && (
                          <div className="text-[11px] px-3 py-1.5 rounded-lg border border-emerald-300/60 bg-emerald-500/10">
                            គំរូ: <span className="font-semibold">{trainingSampleInfo.name}</span> ·{" "}
                            Pitch:{" "}
                            <span className="font-mono font-semibold">
                              {trainingSampleInfo.pitchHz
                                ? `${Math.round(trainingSampleInfo.pitchHz)} Hz`
                                : "—"}
                            </span>{" "}
                            ·{" "}
                            {trainingSampleInfo.gender === "male"
                              ? "ប្រុស (Male)"
                              : trainingSampleInfo.gender === "female"
                              ? "ស្រី (Female)"
                              : "Auto"}
                          </div>
                        )}

                        <input
                          type="text"
                          value={voiceDesignPrompt}
                          onChange={(e) => setVoiceDesignPrompt(e.target.value)}
                          placeholder="ពិពណ៌នាចរិតសំឡេង (Voice Design Persona: ឧ. សំឡេងពិធីករវិទ្យុខ្មែរ កក់ក្តៅ និយាយយឺតៗច្បាស់)..."
                          className="kiri-select w-full px-3 py-1.5 text-xs"
                        />

                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={newCustomName}
                            onChange={(e) => setNewCustomName(e.target.value)}
                            placeholder="ឈ្មោះសំឡេងផ្ទាល់ខ្លួន (Custom Neural Voice)..."
                            className="kiri-select flex-1 min-w-[180px] px-3 py-1.5 text-xs"
                          />
                          <button
                            type="button"
                            disabled={!newCustomName.trim()}
                            onClick={handleSaveCustomVoice}
                            className="kiri-chip inline-flex items-center gap-1 disabled:opacity-40"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            រក្សាទុក Custom Voice
                          </button>
                        </div>
                        {customVoices.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {customVoices.map((cv) => (
                              <span
                                key={cv.id}
                                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] ${
                                  activeCustomId === cv.id
                                    ? "border-orange-500 bg-orange-500/15 text-orange-700 font-medium"
                                    : "border-slate-300/60"
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => handleApplyCustomVoice(cv)}
                                  className="hover:underline"
                                >
                                  {cv.name} ({cv.neuralVoice !== "auto" ? cv.neuralVoice : cv.baseVoiceName} · {cv.rate.toFixed(2)}x ·{" "}
                                  {cv.pitchSemitones >= 0
                                    ? `+${cv.pitchSemitones}`
                                    : cv.pitchSemitones}
                                  st{cv.samplePitchHz ? ` · ${Math.round(cv.samplePitchHz)}Hz` : ""})
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Delete ${cv.name}`}
                                  onClick={() => handleDeleteCustomVoice(cv.id)}
                                  className="opacity-60 hover:opacity-100 hover:text-red-600"
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Bottom Composer Bar: Voice Orb Pills + Generate Speech CTA */}
                  <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div
                      role="radiogroup"
                      aria-label="Voice"
                      className="-mx-1 flex min-w-0 gap-1 overflow-x-auto px-1 pb-1 sm:pb-0"
                    >
                      {pillVoices.map((voice) => {
                        const checked = selectedVoice?.id === voice.id;
                        return (
                          <button
                            key={voice.id}
                            type="button"
                            role="radio"
                            aria-checked={checked}
                            onClick={() => handleSelectVoice(voice.name)}
                            className="kiri-voice-pill"
                          >
                            <KiriOrb voiceName={voice.name} size={20} />
                            <span>{voice.name}</span>
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      disabled={loading || !spokenText.trim()}
                      onClick={() => void handleSynthesize()}
                      className="kiri-generate-btn"
                    >
                      {loading ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Generating...
                        </>
                      ) : (
                        "Generate Speech"
                      )}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-1 flex-col justify-between gap-4 p-5 sm:p-6">
                  {selectedVoice && (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          {getVoiceAvatarUrl(selectedVoice.id) ? (
                            <img
                              src={getVoiceAvatarUrl(selectedVoice.id)!}
                              alt={selectedVoice.nameKm || selectedVoice.name}
                              className="w-12 h-12 rounded-full border border-slate-300/30 bg-white shrink-0"
                            />
                          ) : (
                            <KiriOrb voiceName={selectedVoice.name} size={44} />
                          )}
                          <div className="min-w-0">
                            <div className="text-base font-semibold truncate">
                              {selectedVoice.name}
                              {selectedVoice.nameKm
                                ? ` · ${selectedVoice.nameKm}`
                                : ""}
                            </div>
                            <div className="kiri-muted text-xs truncate">
                              {selectedVoice.source === "phumi"
                                ? "Phumi TTS"
                                : "Apsara"}{" "}
                              · {selectedVoice.language} ·{" "}
                              {selectedVoice.gender} ·{" "}
                              {selectedVoice.format.toUpperCase()}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <select
                            value={selectedVoiceName}
                            onChange={(e) => handleSelectVoice(e.target.value)}
                            className="kiri-select px-3 py-1.5 text-xs"
                          >
                            {voices.map((v) => (
                              <option key={v.id} value={v.name}>
                                {v.name} ({v.source === "phumi" ? "Phumi" : "Apsara"})
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="kiri-studio-divider border rounded-2xl p-4 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="kiri-muted text-xs font-medium">
                            Reference Transcript (RefText)
                          </span>
                          <button
                            type="button"
                            className="kiri-chip"
                            onClick={() => {
                              setText(selectedVoice.refText);
                              setStudioTab("tts");
                            }}
                          >
                            Use in Generate Speech
                          </button>
                        </div>
                        <p
                          className="text-sm leading-relaxed"
                          style={{ fontFamily: "var(--font-khmer)" }}
                        >
                          {selectedVoice.refText}
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <a
                      href={KIRI_SOURCE_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="kiri-muted inline-flex items-center gap-1.5 text-xs hover:underline"
                    >
                      ស្ទីលពី kiritts.com
                      <ExternalLink className="w-3 h-3" />
                    </a>

                    <button
                      type="button"
                      disabled={!selectedVoice?.sampleUrl}
                      onClick={handlePlayOriginalSample}
                      className="kiri-generate-btn"
                    >
                      <Play className="w-4 h-4 fill-current" />
                      ស្តាប់សំឡេងដើម {selectedVoice?.name}
                    </button>
                  </div>
                </div>
              )}

              {/* Docked Bottom Waveform Audio Bar (exact KiriTTS 58-bar waveform) */}
              <div className="kiri-studio-divider flex items-center gap-3 border-t px-5 py-3.5 sm:gap-4 sm:px-6">
                <button
                  type="button"
                  disabled={!activeAudioUrl}
                  onClick={() => void handleTogglePlay()}
                  aria-label={isPlaying ? "Pause" : "Play"}
                  className="kiri-wave-play-btn"
                >
                  {isPlaying ? (
                    <Pause className="w-3.5 h-3.5 fill-current" />
                  ) : (
                    <Play className="w-3.5 h-3.5 ml-0.5 fill-current" />
                  )}
                </button>

                <div
                  role="slider"
                  aria-label="Audio waveform progress"
                  aria-valuemin={0}
                  aria-valuemax={Math.round(duration || 0)}
                  aria-valuenow={Math.round(currentTime)}
                  tabIndex={0}
                  onClick={(e) => {
                    if (!duration) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    handleSeekBar((e.clientX - rect.left) / rect.width);
                  }}
                  onKeyDown={(e) => {
                    if (!duration) return;
                    if (e.key === "ArrowRight") handleSeekBar(progressRatio + 0.05);
                    if (e.key === "ArrowLeft") handleSeekBar(progressRatio - 0.05);
                  }}
                  className={`flex w-full items-center gap-[2px] h-8 select-none ${
                    activeAudioUrl ? "cursor-pointer" : "cursor-default"
                  }`}
                >
                  {KIRI_WAVEFORM_HEIGHTS.map((height, idx) => {
                    const barRatio = idx / KIRI_WAVEFORM_HEIGHTS.length;
                    const active = Boolean(activeAudioUrl) && barRatio <= progressRatio;
                    return (
                      <span
                        key={idx}
                        aria-hidden="true"
                        className={`w-full rounded-full kiri-wave-bar ${
                          active ? "kiri-wave-bar-active" : ""
                        }`}
                        style={{ height: `${height}%` }}
                      />
                    );
                  })}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="kiri-muted hidden sm:inline font-mono text-[11px] tabular-nums mr-1">
                    {formatClock(currentTime)} / {formatClock(duration)}
                  </span>
                  <button
                    type="button"
                    onClick={handleCycleSpeed}
                    className="kiri-chip font-mono tabular-nums"
                    title="Playback speed"
                  >
                    {speed}x
                  </button>
                  <button
                    type="button"
                    disabled={!activeAudioUrl || downloadingFmt !== null}
                    onClick={() => void handleDownload("wav")}
                    className="kiri-chip"
                    title="Download WAV"
                  >
                    {downloadingFmt === "wav" ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Download className="w-3 h-3" />
                    )}
                    WAV
                  </button>
                  <button
                    type="button"
                    disabled={!activeAudioUrl || downloadingFmt !== null}
                    onClick={() => void handleDownload("mp3")}
                    className="kiri-chip hidden md:inline-flex"
                    title="Download MP3"
                  >
                    {downloadingFmt === "mp3" ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Download className="w-3 h-3" />
                    )}
                    MP3
                  </button>
                  {onSendAudioToStt && (
                    <button
                      type="button"
                      disabled={!activeClip}
                      onClick={() => void handleSendActiveClipToStt()}
                      className="kiri-chip"
                      title="Send generated audio directly to STT (auto transcribe & diarize)"
                    >
                      <AudioLines className="w-3 h-3" />
                      STT
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {error && (
            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-2.5">
              {error}
            </div>
          )}

          {/* Local VoxCPM2 Clone Command Helper */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2">
            <div
              className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600"
              style={{ fontFamily: "var(--font-khmer)" }}
            >
              <span>
                <span className="font-semibold text-slate-800">
                  ម៉ាស៊ីនសំឡេង៖
                </span>{" "}
                <span className="font-semibold text-emerald-700">
                  {engineMode === "azure"
                    ? `Azure AI Speech (Microsoft Foundry) · ${azureVoiceName}${
                        azureStatus?.configured && azureStatus.region
                          ? ` · ${azureStatus.region}`
                          : " · មិនទាន់កំណត់ Secrets"
                      }`
                    : engineMode === "khmer-open"
                    ? `Khmer-TTS Open (Offline) · ONNX · 48kHz${
                        openStatus?.cachedOnDisk ? " · រួចរាល់" : ""
                      }`
                    : engineMode === "vits-khmer"
                    ? `Khmer VITS CPU (khmerttsopensource/khmer-tts) · RTF ~${
                        vitsStatus?.benchmark?.meanRtf?.toFixed(3) ?? "0.136"
                      }`
                    : engineMode === "mms"
                    ? "Meta MMS Khmer · 48kHz Local · ឥតគិតថ្លៃ"
                    : engineMode === "auto"
                    ? azureStatus?.configured && azureStatus.region
                      ? `Auto · Azure AI Speech (${azureStatus.region}) → Open → MMS`
                      : "Auto · រង់ចាំ Azure Secrets → ប្រើ Free Built-in (Open/MMS/Gemini)"
                    : "Standard Preview"}
                </span>{" "}
                ·{" "}
                <span className="font-semibold text-blue-700">
                  {selectedVoice?.name}
                </span>{" "}
                ·{" "}
                {autoNormalize
                  ? "បម្លែងលេខខ្មែរ: បើក"
                  : "បម្លែងលេខខ្មែរ: បិទ"}
              </span>
              {selectedVoice?.sampleUrl && (
                <button
                  type="button"
                  onClick={handlePlayOriginalSample}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 whitespace-nowrap shrink-0"
                >
                  <Play className="w-3 h-3" />
                  ស្តាប់គំរូដើម {selectedVoice.name}
                </button>
              )}
            </div>

            {engineMode === "azure" && (
              <div className="space-y-2">
                <p
                  className={`text-[11px] leading-relaxed ${
                    azureStatus?.configured ? "text-emerald-700" : "text-amber-700"
                  }`}
                  style={{ fontFamily: "var(--font-khmer)" }}
                >
                  {azureStatus?.configured
                    ? `បានភ្ជាប់ជាមួយ Azure AI Speech (Region: ${azureStatus.region}) រួចរាល់ — គាំទ្រ Neural Voices ខ្មែរ/ពហុភាសា និង SSML (<prosody>, <break>) ពេញលេញ។`
                    : "Azure AI Speech Free (F0) ត្រូវការគណនី Microsoft ផ្ទាល់ខ្លួន (500K តួអក្សរ TTS + 5 ម៉ោង STT ឥតគិតថ្លៃ/ខែ) — មិនអាចបង្កើតគណនីស្វ័យប្រវត្តិបានទេ។ បន្ថែម AZURE_SPEECH_KEY និង AZURE_SPEECH_REGION នៅ Settings > Secrets រួចចុច Re-check។"}
                </p>
                {!azureStatus?.configured && (
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href="https://portal.azure.com/#create/Microsoft.CognitiveServicesSpeechServices"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700"
                    >
                      បង្កើត Azure Speech Free (F0)
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <a
                      href="https://ai.azure.com/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50"
                    >
                      Microsoft Foundry
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <button
                      type="button"
                      disabled={checkingAzure}
                      onClick={() => {
                        setCheckingAzure(true);
                        clearAzureSpeechStatusCache();
                        void checkAzureSpeechStatus()
                          .then(async (status) => {
                            if (status) {
                              setAzureStatus(status);
                              if (status.configured) {
                                const res = await fetchAzureSpeechVoices();
                                if (res.voices.length > 0) setAzureVoices(res.voices);
                              }
                            }
                          })
                          .finally(() => setCheckingAzure(false));
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${checkingAzure ? "animate-spin" : ""}`} />
                      Re-check
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setEngineMode("auto");
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-emerald-600 text-white rounded-lg hover:bg-emerald-700"
                    >
                      ប្រើ Auto (Free ភ្លាមៗ)
                    </button>
                  </div>
                )}
              </div>
            )}

            {engineMode === "preview" && (
              <p
                className="text-[11px] leading-relaxed text-slate-600"
                style={{ fontFamily: "var(--font-khmer)" }}
              >
                ប្រើសំឡេង <span className="font-medium text-slate-800">Standard Preview</span>{" "}
                ជាលំនាំដើម (Gemini TTS Preview ពេលមានសិទ្ធិ API Key / ស្វ័យប្រវត្តិ fallback ទៅសំឡេង Standard Preview 48kHz ឥតគិតថ្លៃ)។
              </p>
            )}

            {engineMode === "khmer-open" && (
              <p
                className="text-[11px] leading-relaxed text-slate-600"
                style={{ fontFamily: "var(--font-khmer)" }}
              >
                ភ្ជាប់ដោយស្វ័យប្រវត្តិជាមួយ{" "}
                <span className="font-medium text-slate-800">
                  Khmer-TTS Open ({openStatus?.model || "sengtha/khmer-tts-female-v2"})
                </span>{" "}
                ដំណើរការ Offline លើ ONNX Runtime ផ្ទាល់ (DDD-Cambodia · CC-BY-SA-4.0 · ឥតគិតថ្លៃ គ្មាន API Key)។
              </p>
            )}

            {engineMode === "vits-khmer" && (
              <p
                className="text-[11px] leading-relaxed text-slate-600"
                style={{ fontFamily: "var(--font-khmer)" }}
              >
                {vitsStatus?.pythonServerOnline
                  ? `បានភ្ជាប់ដោយស្វ័យប្រវត្តិទៅ Python VITS Server (${vitsStatus.pythonServerUrl}) សម្រាប់ khmerttsopensource/khmer-tts។`
                  : "ម៉ាស៊ីន Python VITS (safetensors) មិនទាន់បើកលើម៉ាស៊ីននេះទេ ដូច្នេះប្រព័ន្ធប្រើ Meta MMS VITS ONNX 48kHz Local ជំនួសដោយស្វ័យប្រវត្តិ (ឥតគិតថ្លៃ គ្មាន API Key)។ បើកកូដខាងក្រោមលើកុំព្យូទ័រអ្នកដើម្បីភ្ជាប់ khmerttsopensource/khmer-tts ផ្ទាល់៖"}
              </p>
            )}

            {engineMode !== "azure" && (
              <div className="flex items-center gap-2">
                <code className="flex-1 min-w-0 truncate text-[11px] font-mono bg-slate-950 text-slate-100 px-3 py-2 rounded-lg">
                  {localCloneCommand}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyCloneCmd()}
                  className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium bg-white border border-slate-200 text-slate-700 rounded-lg hover:bg-slate-100 whitespace-nowrap shrink-0"
                >
                  {copiedCloneCmd ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedCloneCmd
                    ? "Copied"
                    : engineMode === "vits-khmer"
                    ? "Copy VITS CMD"
                    : "Copy Clone CMD"}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Right: Live Speaking Character Stage + Clip History */}
        <div className="lg:col-span-4 space-y-4">
          {(() => {
            const stageVoiceId = activeClip?.voiceId || selectedVoice?.id || "";
            const stageVoiceName =
              activeClip?.voiceName?.split(" · ")[0] ||
              selectedVoice?.name ||
              "Khmer Voice";
            const stageAvatarUrl = stageVoiceId
              ? getVoiceAvatarUrl(stageVoiceId)
              : undefined;
            const stageText = activeClip?.text || spokenText;
            return (
              <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col items-center text-center space-y-3">
                <SpeakingAvatar
                  audioRef={audioRef}
                  isPlaying={isPlaying}
                  text={stageText}
                  currentTime={currentTime}
                  duration={duration}
                  avatarUrl={stageAvatarUrl}
                  voiceName={stageVoiceName}
                  voiceId={stageVoiceId}
                  size={128}
                  onClick={() => {
                    if (activeAudioUrl) {
                      void handleTogglePlay();
                    } else if (spokenText.trim()) {
                      void handleSynthesize();
                    }
                  }}
                />
                <div className="space-y-0.5 min-w-0 max-w-full">
                  <div className="text-sm font-semibold text-slate-900 truncate">
                    {stageVoiceName}
                  </div>
                  <div
                    className="text-xs text-slate-500"
                    style={{ fontFamily: "var(--font-khmer)" }}
                  >
                    {isPlaying
                      ? "កំពុងនិយាយតាមអត្ថបទ..."
                      : activeAudioUrl
                      ? "ចុចលើរូបតំណាងដើម្បីចាក់ស្តាប់"
                      : "រួចរាល់សម្រាប់បង្កើតសំឡេង"}
                  </div>
                </div>
                {stageText.trim() && (
                  <div className="w-full pt-2 border-t border-slate-100 max-h-24 overflow-y-auto">
                    <LiveSpokenText
                      text={stageText}
                      isPlaying={isPlaying}
                      currentTime={currentTime}
                      duration={duration}
                    />
                  </div>
                )}
              </div>
            );
          })()}

          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                ប្រវត្តិសំឡេង ({clips.length})
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                ចុចលើសំឡេងណាមួយដើម្បីចាក់ក្នុង Waveform
              </p>
            </div>
            {clips.length > 0 && (
              <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                {activeClip?.voiceName}
              </span>
            )}
          </div>

          <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
            {clips.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500 space-y-2 leading-relaxed">
                <p>មិនទាន់មានសំឡេងបង្កើតក្នុងវគ្គនេះទេ។</p>
                <p>
                  ចុចប៊ូតុង <strong className="text-slate-700">Generate Speech</strong> ឬ{" "}
                  <strong className="text-slate-700">ស្តាប់គំរូដើម</strong> ដើម្បីចាប់ផ្ដើម។
                </p>
              </div>
            ) : (
              clips.map((clip) => {
                const isCurrent = activeClip?.id === clip.id;
                return (
                  <div
                    key={clip.id}
                    className={`p-4 flex items-start justify-between gap-3 transition-colors ${
                      isCurrent ? "bg-blue-50/60" : "hover:bg-slate-50"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveClipId(clip.id);
                        setAutoPlayToken((n) => n + 1);
                      }}
                      className="flex-1 min-w-0 text-left space-y-1"
                    >
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <KiriOrb voiceName={clip.voiceName.split(" ")[0]} size={14} />
                        <span className="font-semibold text-slate-900">
                          {clip.voiceName}
                        </span>
                        <span className="text-slate-400">·</span>
                        <span className="font-mono text-slate-500 tabular-nums">
                          {clip.durationSec
                            ? `${clip.durationSec.toFixed(1)}s`
                            : clip.createdAt}
                        </span>
                      </div>
                      <p
                        className="text-xs text-slate-600 line-clamp-2 leading-relaxed"
                        style={{ fontFamily: "var(--font-khmer)" }}
                      >
                        {clip.text}
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDeleteClip(clip.id)}
                      aria-label="Delete clip"
                      className="p-1.5 text-slate-400 hover:text-red-600 rounded shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
          </div>
        </div>
      </div>
    </div>
  );
};
