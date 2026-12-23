import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Loader2,
  Mic,
  Radio,
  RefreshCw,
  Square,
  Upload,
  Volume2,
  Wand2,
} from "lucide-react";
import type { ApsaraVoice } from "../data/unifiedCatalog";
import {
  checkAzureSpeechStatus,
  clearAzureSpeechStatusCache,
  diarizeAudioWithSpeakers,
  GEMINI_NEURAL_VOICES,
  MULTILINGUAL_NEURAL_LANGUAGES,
  synthesizeKhmerPreview,
  synthesizeMultiSpeakerDialogue,
  transcribeKhmerAudio,
  type AzureSpeechStatus,
  type DiscoveryState,
  type NeuralLanguageCode,
  type SpeakerDiarizationSegment,
  type SttEngine,
} from "../utils/ttsClient";
import { KhmerAudioPlayer } from "./KhmerAudioPlayer";
import {
  getWebSpeechRecognitionCtor,
  isWebSpeechSupported,
  mapWebSpeechErrorToKhmer,
  type WebSpeechRecognitionLike,
} from "../utils/webSpeechVoiceTyping";

export interface IncomingSttAudio {
  id: number;
  blob: Blob;
  name: string;
  autoTranscribe?: boolean;
  format?: "text" | "srt" | "diarization";
}

interface SpeechToTextViewProps {
  voices: ApsaraVoice[];
  discovery: DiscoveryState;
  customLocalUrl: string;
  onChangeCustomLocalUrl: (val: string) => void;
  onRefreshDiscovery: () => Promise<void>;
  discovering: boolean;
  incomingAudio?: IncomingSttAudio | null;
  onSendTextToTts?: (
    text: string,
    opts?: {
      autoPlay?: boolean;
      language?: NeuralLanguageCode;
      segments?: SpeakerDiarizationSegment[];
    }
  ) => void;
}

function float32ToPcm16Base64(input: Float32Array): string {
  const buffer = new ArrayBuffer(input.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export const SpeechToTextView: React.FC<SpeechToTextViewProps> = ({
  voices,
  discovery,
  customLocalUrl,
  onChangeCustomLocalUrl,
  onRefreshDiscovery,
  discovering,
  incomingAudio,
  onSendTextToTts,
}) => {
  const [engine, setEngine] = useState<SttEngine>("auto");
  const [language, setLanguage] = useState<NeuralLanguageCode>("km");
  const [outputFormat, setOutputFormat] = useState<"text" | "srt" | "diarization">("diarization");
  const [autoSpeakTts, setAutoSpeakTts] = useState(false);
  const [autoTtsVoice, setAutoTtsVoice] = useState<string>("Kore");
  const [ttsPlaybackUrl, setTtsPlaybackUrl] = useState<string | null>(null);
  const [ttsPlaybackTitle, setTtsPlaybackTitle] = useState<string>("");
  const [ttsSynthesizing, setTtsSynthesizing] = useState(false);
  const [azureStatus, setAzureStatus] = useState<AzureSpeechStatus | null>(null);

  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioName, setAudioName] = useState<string>("");
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [sampleVoiceName, setSampleVoiceName] = useState<string>("Maly");

  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [resultText, setResultText] = useState("");
  const [diarizedSegments, setDiarizedSegments] = useState<SpeakerDiarizationSegment[]>([]);
  const [resultMeta, setResultMeta] = useState<{
    engine: string;
    model: string;
    latencyMs: number;
    via: string;
  } | null>(null);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [voiceTypingActive, setVoiceTypingActive] = useState(false);
  const [voiceTypingInterim, setVoiceTypingInterim] = useState("");
  const [liveWsActive, setLiveWsActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const speechRecRef = useRef<WebSpeechRecognitionLike | null>(null);
  const keepVoiceTypingRef = useRef(false);
  const liveWsRef = useRef<WebSocket | null>(null);
  const liveAudioCtxRef = useRef<AudioContext | null>(null);
  const liveStreamRef = useRef<MediaStream | null>(null);
  const lastIncomingIdRef = useRef<number | null>(null);
  const autoSpeakRef = useRef(false);
  const autoTtsVoiceRef = useRef("Kore");
  const languageRef = useRef<NeuralLanguageCode>("km");

  const webSpeechReady = useMemo(() => isWebSpeechSupported(), []);

  useEffect(() => {
    autoSpeakRef.current = autoSpeakTts;
  }, [autoSpeakTts]);
  useEffect(() => {
    autoTtsVoiceRef.current = autoTtsVoice;
  }, [autoTtsVoice]);
  useEffect(() => {
    languageRef.current = language;
  }, [language]);

  useEffect(() => {
    let active = true;
    if (discovering) {
      clearAzureSpeechStatusCache();
    }
    void checkAzureSpeechStatus().then((status) => {
      if (!active || !status) return;
      setAzureStatus(status);
    });
    return () => {
      active = false;
    };
  }, [discovering]);

  useEffect(() => {
    return () => {
      if (audioUrl && audioUrl.startsWith("blob:")) {
        URL.revokeObjectURL(audioUrl);
      }
    };
  }, [audioUrl]);

  useEffect(() => {
    return () => {
      keepVoiceTypingRef.current = false;
      try {
        speechRecRef.current?.abort();
      } catch {
        // ignore
      }
    };
  }, []);

  const setSelectedAudio = useCallback((blob: Blob, label: string) => {
    setError(null);
    setAudioBlob(blob);
    setAudioName(label);
    setAudioUrl((prev) => {
      if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
      return URL.createObjectURL(blob);
    });
  }, []);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size === 0) {
      setError("The uploaded audio file is empty.");
      e.target.value = "";
      return;
    }
    setSelectedAudio(file, file.name);
    e.target.value = "";
  };

  const handleLoadApsaraSample = async () => {
    const v = voices.find((item) => item.name === sampleVoiceName) ?? voices[0];
    if (!v?.sampleUrl) return;
    setError(null);
    try {
      const res = await fetch(v.sampleUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      setSelectedAudio(blob, `${v.filePath} (Apsara Sample)`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load Apsara audio sample."
      );
    }
  };

  const handleToggleRecord = async () => {
    if (recording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setRecording(false);
      return;
    }

    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      recordedChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) recordedChunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(recordedChunksRef.current, {
          type: recorder.mimeType || "audio/webm",
        });
        setSelectedAudio(blob, `mic_recording_${Date.now()}.webm`);
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Microphone error: ${err.message}`
          : "Microphone access was denied."
      );
    }
  };

  const speakTextInline = useCallback(
    async (textToSpeak: string, titleLabel = "Auto-TTS Playback") => {
      const clean = textToSpeak.trim();
      if (!clean) return;
      setTtsSynthesizing(true);
      try {
        const res = await synthesizeKhmerPreview({
          text: clean,
          language: languageRef.current,
          neuralVoice: autoTtsVoiceRef.current,
          engineMode: "preview",
        });
        setTtsPlaybackUrl((prev) => {
          if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
          return res.url;
        });
        setTtsPlaybackTitle(titleLabel);
      } catch (err) {
        setError(
          err instanceof Error
            ? `Auto-TTS failed: ${err.message}`
            : "Auto-TTS failed."
        );
      } finally {
        setTtsSynthesizing(false);
      }
    },
    []
  );

  const handleAutoDubSpeakers = useCallback(async () => {
    if (diarizedSegments.length === 0) return;
    setTtsSynthesizing(true);
    setError(null);
    try {
      const res = await synthesizeMultiSpeakerDialogue({
        lines: diarizedSegments.map((s) => ({
          speaker: s.speakerLabel,
          gender: s.gender,
          text: s.text,
          language,
        })),
      });
      setTtsPlaybackUrl((prev) => {
        if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
        return res.url;
      });
      setTtsPlaybackTitle(`Multi-Speaker Auto-Dub (${diarizedSegments.length} turns · ${res.provider})`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "មិនអាចបង្កើតសំឡេងតួអង្គច្រើននាក់បានទេ។"
      );
    } finally {
      setTtsSynthesizing(false);
    }
  }, [diarizedSegments, language]);

  const stopLiveGeminiStream = useCallback(() => {
    setLiveWsActive(false);
    setVoiceTypingInterim("");
    try {
      if (liveWsRef.current && liveWsRef.current.readyState === WebSocket.OPEN) {
        liveWsRef.current.send(JSON.stringify({ stop: true }));
      }
      liveWsRef.current?.close();
    } catch {
      // ignore
    }
    liveWsRef.current = null;
    try {
      liveStreamRef.current?.getTracks().forEach((t) => t.stop());
    } catch {
      // ignore
    }
    liveStreamRef.current = null;
    try {
      void liveAudioCtxRef.current?.close();
    } catch {
      // ignore
    }
    liveAudioCtxRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      stopLiveGeminiStream();
      if (ttsPlaybackUrl && ttsPlaybackUrl.startsWith("blob:")) {
        URL.revokeObjectURL(ttsPlaybackUrl);
      }
    };
  }, [stopLiveGeminiStream, ttsPlaybackUrl]);

  const handleToggleLiveGeminiStt = async () => {
    if (liveWsActive) {
      stopLiveGeminiStream();
      return;
    }
    setError(null);
    const tStart = performance.now();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      liveStreamRef.current = stream;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const wsUrl = `${proto}//${window.location.host}/api/live-transcribe?lang=${encodeURIComponent(
        language
      )}`;
      const ws = new WebSocket(wsUrl);
      liveWsRef.current = ws;

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as {
            ready?: boolean;
            model?: string;
            interimTranscript?: string;
            transcript?: string;
            error?: string;
          };
          if (msg.error) {
            setError(msg.error);
            stopLiveGeminiStream();
            return;
          }
          if (typeof msg.interimTranscript === "string") {
            setVoiceTypingInterim(msg.interimTranscript);
          }
          if (typeof msg.transcript === "string" && msg.transcript.trim()) {
            const finalized = msg.transcript.trim();
            setVoiceTypingInterim("");
            setResultText((prev) =>
              prev.trim() ? `${prev.trim()} ${finalized}` : finalized
            );
            setResultMeta({
              engine: "gemini-live-stt",
              model: "gemini-3.5-transcribe-live",
              latencyMs: Math.round(performance.now() - tStart),
              via: "websocket-realtime",
            });
            if (autoSpeakRef.current) {
              void speakTextInline(finalized, `Live Auto-TTS · ${autoTtsVoiceRef.current}`);
            }
          }
        } catch {
          // ignore malformed payload
        }
      };

      ws.onerror = () => {
        setError("Live STT WebSocket ភ្ជាប់មិនបានទេ — សូមសាកល្បង Google Voice Typing។");
        stopLiveGeminiStream();
      };

      ws.onclose = () => {
        setLiveWsActive(false);
        setVoiceTypingInterim("");
      };

      const audioCtx = new AudioContext({ sampleRate: 16000 });
      liveAudioCtxRef.current = audioCtx;
      const src = audioCtx.createMediaStreamSource(stream);
      const proc = audioCtx.createScriptProcessor(4096, 1, 1);
      src.connect(proc);
      proc.connect(audioCtx.destination);
      proc.onaudioprocess = (e) => {
        const socket = liveWsRef.current;
        if (!socket || socket.readyState !== WebSocket.OPEN) return;
        const b64 = float32ToPcm16Base64(e.inputBuffer.getChannelData(0));
        socket.send(JSON.stringify({ audio: b64 }));
      };
      setLiveWsActive(true);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Live STT error: ${err.message}`
          : "មិនអាចបើកម៉ៃក្រូហ្វូនសម្រាប់ Live STT បានទេ។"
      );
      stopLiveGeminiStream();
    }
  };

  const runTranscriptionForBlob = useCallback(
    async (
      targetBlob: Blob,
      targetFormat: "text" | "srt" | "diarization"
    ) => {
      setTranscribing(true);
      setError(null);
      try {
        if (targetFormat === "diarization") {
          const res = await diarizeAudioWithSpeakers({
            audioBlob: targetBlob,
            mimeType: targetBlob.type || "audio/wav",
            language,
            engine,
            localServer: discovery.localServer,
          });
          setDiarizedSegments(res.segments);
          const script = res.segments
            .map((s) => {
              const gLabel =
                s.gender === "male"
                  ? "ប្រុស"
                  : s.gender === "female"
                  ? "ស្រី"
                  : "មិនច្បាស់";
              return `[${s.startSec.toFixed(1)}s–${s.endSec.toFixed(1)}s] ${s.speakerLabel} (${gLabel}): ${s.text}`;
            })
            .join("\n");
          setResultText(script);
          setResultMeta({
            engine: res.engine,
            model: res.model,
            latencyMs: res.latencyMs,
            via: res.via,
          });
          if (autoSpeakRef.current && res.segments.length > 0) {
            const dlg = await synthesizeMultiSpeakerDialogue({
              lines: res.segments.map((s) => ({
                speaker: s.speakerLabel,
                gender: s.gender,
                text: s.text,
                language,
              })),
            });
            setTtsPlaybackUrl((prev) => {
              if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
              return dlg.url;
            });
            setTtsPlaybackTitle(
              `Auto-Dubbed Speakers (${res.segments.length} turns)`
            );
          }
          return;
        }

        setDiarizedSegments([]);
        const res = await transcribeKhmerAudio({
          audioBlob: targetBlob,
          mimeType: targetBlob.type || "audio/wav",
          engine,
          language,
          outputFormat: targetFormat,
          localServer: discovery.localServer,
        });
        setResultText(res.text);
        setResultMeta({
          engine: res.engine,
          model: res.model,
          latencyMs: res.latencyMs,
          via: res.via,
        });
        if (autoSpeakRef.current && res.text.trim()) {
          await speakTextInline(
            res.text,
            `Auto-TTS · ${autoTtsVoiceRef.current}`
          );
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Transcription failed.");
      } finally {
        setTranscribing(false);
      }
    },
    [discovery.localServer, engine, language, speakTextInline]
  );

  const handleTranscribe = async () => {
    if (!audioBlob) return;
    await runTranscriptionForBlob(audioBlob, outputFormat);
  };

  useEffect(() => {
    if (!incomingAudio) return;
    if (lastIncomingIdRef.current === incomingAudio.id) return;
    lastIncomingIdRef.current = incomingAudio.id;
    const fmt = incomingAudio.format ?? outputFormat;
    if (incomingAudio.format) setOutputFormat(incomingAudio.format);
    setSelectedAudio(incomingAudio.blob, incomingAudio.name);
    if (incomingAudio.autoTranscribe) {
      void runTranscriptionForBlob(incomingAudio.blob, fmt);
    }
  }, [incomingAudio, outputFormat, runTranscriptionForBlob, setSelectedAudio]);

  const handleToggleGoogleVoiceTyping = () => {
    if (voiceTypingActive) {
      keepVoiceTypingRef.current = false;
      setVoiceTypingActive(false);
      setVoiceTypingInterim("");
      try {
        speechRecRef.current?.stop();
      } catch {
        // ignore
      }
      speechRecRef.current = null;
      return;
    }

    const Ctor = getWebSpeechRecognitionCtor();
    if (!Ctor) {
      setError(
        "Browser នេះមិនគាំទ្រ Google Voice Typing ទេ — សូមប្រើ «ថតសំឡេងផ្ទាល់» រួចជ្រើស Whisper (គ្មាន API Key)។"
      );
      return;
    }

    setError(null);
    keepVoiceTypingRef.current = true;
    const tStart = performance.now();

    const startRec = () => {
      if (!keepVoiceTypingRef.current) return;
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = language === "en" ? "en-US" : "km-KH";

      rec.onresult = (event) => {
        let interim = "";
        const finals: string[] = [];
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const item = event.results[i];
          const text = item[0]?.transcript?.trim() ?? "";
          if (!text) continue;
          if (item.isFinal) finals.push(text);
          else interim = interim ? `${interim} ${text}` : text;
        }
        setVoiceTypingInterim(interim);
        if (finals.length > 0) {
          const joined = finals.join(" ").trim();
          setResultText((prev) => (prev.trim() ? `${prev.trim()} ${joined}` : joined));
          setResultMeta({
            engine: "google-voice-typing",
            model: rec.lang,
            latencyMs: Math.round(performance.now() - tStart),
            via: "browser-no-api-key",
          });
          if (autoSpeakRef.current) {
            void speakTextInline(joined, `Live Auto-TTS · ${autoTtsVoiceRef.current}`);
          }
        }
      };

      rec.onerror = (ev) => {
        const msg = mapWebSpeechErrorToKhmer(ev.error);
        if (
          ev.error === "not-allowed" ||
          ev.error === "service-not-allowed" ||
          ev.error === "audio-capture"
        ) {
          keepVoiceTypingRef.current = false;
          setVoiceTypingActive(false);
          setVoiceTypingInterim("");
        }
        if (msg && ev.error !== "no-speech") {
          setError(msg);
        }
      };

      rec.onend = () => {
        if (keepVoiceTypingRef.current) {
          window.setTimeout(() => {
            if (keepVoiceTypingRef.current) {
              try {
                startRec();
              } catch {
                // ignore
              }
            }
          }, 150);
        }
      };

      speechRecRef.current = rec;
      rec.start();
    };

    try {
      startRec();
      setVoiceTypingActive(true);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "មិនអាចបើក Google Voice Typing បានទេ។"
      );
    }
  };

  const copyBlock = async (id: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  const activeOpenAiBase =
    discovery.localServer?.openaiBaseUrl || `${window.location.origin}/v1`;

  const discoverManifestUrl =
    discovery.localServer?.endpoints?.discover ||
    `${window.location.origin}/.well-known/apsaravox.json`;

  const engineStatus = useMemo(() => {
    const localStt = discovery.localServer?.engines?.stt ?? [];
    const webStt = discovery.webServer?.engines?.stt ?? [];
    const findAvail = (id: string) =>
      localStt.find((e) => e.id === id)?.available ||
      webStt.find((e) => e.id === id)?.available ||
      false;

    return {
      whisper: findAvail("whisper"),
      mms: findAvail("mms"),
      gemini: findAvail("gemini"),
    };
  }, [discovery]);

  const pythonConnectSnippet = `from sdk.apsaravox_client import connect_apsaravox

# Auto-discovers LAN mDNS, localhost:8765, or Web URL
client = connect_apsaravox(fallback_url="${window.location.origin}")
stt = client.stt("sample.wav", engine="auto", language="km")
print(stt["text"], stt["engine"])`;

  const jsConnectSnippet = `import { connectApsaraVox } from "./sdk/apsaravox_client.mjs";

const client = await connectApsaraVox({ fallbackUrl: "${window.location.origin}" });
const wav = await client.tts({ text: "សួស្តីកម្ពុជា!", voice: "Maly" });`;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*,.wav,.mp3,.m4a,.webm,.ogg"
        onChange={handleFileUpload}
        className="hidden"
      />

      {/* Left Column: 3-Engine Khmer STT Workbench */}
      <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
        <div className="p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                បម្លែងសំឡេង ទៅ អត្ថបទ (Azure AI Speech · Whisper · MMS · Gemini)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                ភ្ជាប់ម៉ាស៊ីនបកសំឡេង Azure AI Speech (Microsoft Foundry), Whisper, Meta MMS និង Gemini ជាមួយ Auto-Failover
              </p>
            </div>
          </div>

          {/* Audio Source Pickers */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-medium bg-slate-100 text-slate-800 rounded-lg hover:bg-slate-200 transition-colors"
            >
              <Upload className="w-4 h-4" />
              ផ្ទុកឯកសារសំឡេង
            </button>

            <button
              type="button"
              onClick={handleToggleRecord}
              className={`flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-medium rounded-lg transition-colors ${
                recording
                  ? "bg-red-600 text-white hover:bg-red-700"
                  : "bg-slate-900 text-white hover:bg-slate-800"
              }`}
            >
              {recording ? <Square className="w-3.5 h-3.5" /> : <Mic className="w-4 h-4" />}
              {recording ? "ឈប់ថតសំឡេង" : "ថតសំឡេងផ្ទាល់"}
            </button>

            <button
              type="button"
              onClick={() => void handleToggleLiveGeminiStt()}
              className={`flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-medium rounded-lg transition-colors ${
                liveWsActive
                  ? "bg-rose-600 text-white hover:bg-rose-700"
                  : "bg-indigo-600 text-white hover:bg-indigo-700"
              }`}
            >
              {liveWsActive ? (
                <Square className="w-3.5 h-3.5" />
              ) : (
                <Radio className="w-4 h-4" />
              )}
              {liveWsActive ? "ឈប់ Live STT" : "Live Real-Time STT"}
            </button>

            <button
              type="button"
              disabled={!webSpeechReady && !voiceTypingActive}
              onClick={handleToggleGoogleVoiceTyping}
              title={
                webSpeechReady
                  ? "Google Docs Voice Typing (គ្មាន API Key)"
                  : "Browser នេះមិនគាំទ្រ Web Speech API ទេ"
              }
              className={`flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-medium rounded-lg transition-colors disabled:opacity-50 ${
                voiceTypingActive
                  ? "bg-blue-700 text-white"
                  : "bg-blue-50 text-blue-800 border border-blue-200 hover:bg-blue-100"
              }`}
            >
              {voiceTypingActive ? (
                <Square className="w-3.5 h-3.5" />
              ) : (
                <Mic className="w-4 h-4" />
              )}
              {voiceTypingActive
                ? "ឈប់ Voice Typing"
                : "Browser Voice Typing"}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={sampleVoiceName}
              onChange={(e) => setSampleVoiceName(e.target.value)}
              className="flex-1 min-w-0 px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg"
            >
              {voices.map((v) => (
                <option key={v.id} value={v.name}>
                  {v.name} ({v.language})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleLoadApsaraSample}
              className="px-3.5 py-2 text-xs font-medium bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 whitespace-nowrap shrink-0"
            >
              សាកល្បងសំឡេងគំរូ
            </button>
          </div>

          {audioUrl && (
            <KhmerAudioPlayer
              src={audioUrl}
              title={audioName}
              subtitle={audioBlob ? `${(audioBlob.size / 1024).toFixed(1)} KB` : undefined}
              downloadName={audioName.replace(/\s*\(.*\)$/, "") || "audio_clip.wav"}
              onError={(msg) => setError(msg)}
            />
          )}

          {/* Engine, Language, Format Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                STT Engine
              </label>
              <select
                value={engine}
                onChange={(e) => setEngine(e.target.value as SttEngine)}
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg"
              >
                <option value="auto">Auto Failover (Azure F0 → Gemini → Whisper)</option>
                <option value="azure">Azure AI Speech (Microsoft Foundry · Diarization)</option>
                <option value="gemini">Gemini 3.5 Transcribe (Cloud)</option>
                <option value="whisper">Whisper (គ្មាន API Key · Browser/Local)</option>
                <option value="mms">Meta MMS-1B Khmer (Offline)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                ភាសា (Multilingual)
              </label>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value as NeuralLanguageCode)}
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg"
              >
                {MULTILINGUAL_NEURAL_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                ទម្រង់លទ្ធផល (Format)
              </label>
              <select
                value={outputFormat}
                onChange={(e) =>
                  setOutputFormat(
                    e.target.value as "text" | "srt" | "diarization"
                  )
                }
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg"
              >
                <option value="diarization">
                  Diarization (បែងចែកអ្នកនិយាយ + ពេលវេលា)
                </option>
                <option value="text">Plain Text (អត្ថបទ)</option>
                <option value="srt">SRT Subtitles (.srt)</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoSpeakTts}
                  onChange={(e) => setAutoSpeakTts(e.target.checked)}
                  className="accent-blue-700 rounded"
                />
                <span>ភ្ជាប់ស្វ័យប្រវត្តិទៅ TTS (អានសំឡេងភ្លាមៗ)</span>
              </label>
              {autoSpeakTts && (
                <select
                  value={autoTtsVoice}
                  onChange={(e) => setAutoTtsVoice(e.target.value)}
                  className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                >
                  {GEMINI_NEURAL_VOICES.filter((v) => v.id !== "auto").map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <button
              type="button"
              disabled={!audioBlob || transcribing}
              onClick={handleTranscribe}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium bg-blue-700 text-white rounded-lg hover:bg-blue-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {transcribing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Wand2 className="w-4 h-4" />
              )}
              {transcribing ? "កំពុងបំលែងសំឡេង..." : "បំលែងសំឡេងទៅអត្ថបទ"}
            </button>
          </div>

          {engine === "azure" && !azureStatus?.configured && (
            <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-2.5 space-y-2">
              <p>
                Azure AI Speech Free (F0) ត្រូវការគណនី Microsoft ផ្ទាល់ខ្លួន (5 ម៉ោង STT ឥតគិតថ្លៃ/ខែ)។ បន្ថែម{" "}
                <span className="font-mono font-semibold">AZURE_SPEECH_KEY</span> និង{" "}
                <span className="font-mono font-semibold">AZURE_SPEECH_REGION</span> នៅ Settings &gt; Secrets រួចចុច Scan។
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href="https://portal.azure.com/#create/Microsoft.CognitiveServicesSpeechServices"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-blue-600 text-white rounded-md hover:bg-blue-700"
                >
                  បង្កើត Azure Speech Free (F0)
                  <ExternalLink className="w-3 h-3" />
                </a>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setEngine("auto");
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-emerald-600 text-white rounded-md hover:bg-emerald-700"
                >
                  ប្រើ Auto (Free ភ្លាមៗ)
                </button>
              </div>
            </div>
          )}

          {error && (
            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5">
              {error}
            </div>
          )}
        </div>

        {/* Transcription Output */}
        <div className="p-6 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-slate-700">
              លទ្ធផលអត្ថបទ
              {resultMeta && (
                <span className="ml-2 font-mono font-normal text-slate-500 tabular-nums">
                  ({resultMeta.engine} · {resultMeta.model} · {resultMeta.latencyMs} ms)
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {diarizedSegments.length > 0 && (
                <button
                  type="button"
                  disabled={ttsSynthesizing}
                  onClick={() => void handleAutoDubSpeakers()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-indigo-50 text-indigo-800 border border-indigo-200 rounded-md hover:bg-indigo-100 whitespace-nowrap"
                >
                  {ttsSynthesizing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Volume2 className="w-3.5 h-3.5" />
                  )}
                  ស្តាប់តួអង្គទាំងអស់ (Auto-Dub)
                </button>
              )}
              {resultText && onSendTextToTts && (
                <button
                  type="button"
                  onClick={() =>
                    onSendTextToTts(resultText, {
                      autoPlay: true,
                      language,
                      segments:
                        diarizedSegments.length > 0
                          ? diarizedSegments
                          : undefined,
                    })
                  }
                  className="px-2.5 py-1 text-xs font-medium bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-md hover:bg-emerald-100 whitespace-nowrap"
                >
                  បង្កើត &amp; ស្តាប់ក្នុង TTS
                </button>
              )}
              <button
                type="button"
                disabled={!resultText}
                onClick={() => copyBlock("stt_out", resultText)}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-slate-100 text-slate-700 rounded-md hover:bg-slate-200 disabled:opacity-40 whitespace-nowrap"
              >
                {copiedId === "stt_out" ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedId === "stt_out" ? "Copied" : "Copy"}
              </button>
            </div>
          </div>

          {ttsPlaybackUrl && (
            <KhmerAudioPlayer
              src={ttsPlaybackUrl}
              title={ttsPlaybackTitle}
              downloadName="auto_tts_output.wav"
              voiceName={autoTtsVoice}
              spokenText={resultText}
              showAvatar
              onError={(msg) => setError(msg)}
            />
          )}

          {voiceTypingInterim ? (
            <div className="rounded-lg border border-dashed border-blue-300 bg-blue-50/70 px-3 py-2 text-xs text-blue-900">
              <span className="font-semibold">កំពុងស្តាប់៖ </span>
              {voiceTypingInterim}
            </div>
          ) : null}

          {diarizedSegments.length > 0 && (
            <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
              {diarizedSegments.map((seg) => (
                <div
                  key={seg.id}
                  className="rounded-lg border border-slate-200 bg-white p-3 text-xs space-y-1"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`font-semibold ${
                        seg.gender === "male"
                          ? "text-blue-700"
                          : seg.gender === "female"
                          ? "text-pink-700"
                          : "text-slate-700"
                      }`}
                    >
                      {seg.speakerLabel} ·{" "}
                      {seg.gender === "male"
                        ? "ប្រុស"
                        : seg.gender === "female"
                        ? "ស្រី"
                        : "មិនច្បាស់"}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                      {seg.startSec.toFixed(1)}s – {seg.endSec.toFixed(1)}s
                    </span>
                  </div>
                  <p
                    className="text-slate-800 leading-relaxed"
                    style={{ fontFamily: "var(--font-khmer)" }}
                  >
                    {seg.text}
                  </p>
                </div>
              ))}
            </div>
          )}

          <textarea
            rows={7}
            value={resultText}
            onChange={(e) => setResultText(e.target.value)}
            placeholder="អត្ថបទដែលបំលែងចេញពីសំឡេងនឹងបង្ហាញនៅទីនេះ..."
            className="w-full px-4 py-3 text-sm leading-relaxed bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            style={{ fontFamily: "var(--font-khmer)" }}
          />
        </div>
      </div>

      {/* Right Column: Auto-Discovery & External App Integration */}
      <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
        <div className="p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Auto-Discovery សម្រាប់កម្មវិធីផ្សេងៗ
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                បើក Endpoint ស្តង់ដារ (.well-known, OpenAI /v1, LAN mDNS) ដើម្បីឱ្យកម្មវិធីខាងក្រៅស្គាល់ស្វ័យប្រវត្តិ
              </p>
            </div>
            <button
              type="button"
              disabled={discovering}
              onClick={onRefreshDiscovery}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 text-slate-700 rounded-lg hover:bg-slate-200 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${discovering ? "animate-spin" : ""}`} />
              Scan
            </button>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={customLocalUrl}
              onChange={(e) => onChangeCustomLocalUrl(e.target.value)}
              placeholder="http://127.0.0.1:8765"
              className="flex-1 min-w-0 px-3 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg"
            />
            <button
              type="button"
              onClick={onRefreshDiscovery}
              className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 whitespace-nowrap"
            >
              Connect
            </button>
          </div>

          <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 text-xs">
            <div className="px-3 py-2 flex items-center justify-between">
              <span className="text-slate-600">Local Server (VoxCPM2 + mDNS)</span>
              <span className={`font-mono font-medium ${discovery.localServer ? "text-emerald-700" : "text-slate-400"}`}>
                {discovery.localServer ? discovery.localServer.baseUrl : "Not running locally"}
              </span>
            </div>
            <div className="px-3 py-2 flex items-center justify-between">
              <span className="text-slate-600">Google Voice Typing (No API Key)</span>
              <span className={`font-mono ${webSpeechReady ? "text-emerald-700" : "text-slate-400"}`}>
                {webSpeechReady ? "Ready (Browser)" : "Unsupported"}
              </span>
            </div>
            <div className="px-3 py-2 flex items-center justify-between">
              <span className="text-slate-600">OpenAI Whisper (Offline / Browser)</span>
              <span className="font-mono text-emerald-700">
                {engineStatus.whisper ? "Ready (Local Server)" : "Browser ONNX Ready (No Key)"}
              </span>
            </div>
            <div className="px-3 py-2 flex items-center justify-between">
              <span className="text-slate-600">Meta MMS-1B Khmer (Offline)</span>
              <span className={`font-mono ${engineStatus.mms ? "text-emerald-700" : "text-slate-400"}`}>
                {engineStatus.mms ? "Ready" : "Local server needed"}
              </span>
            </div>
            <div className="px-3 py-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600">Azure AI Speech (Microsoft Foundry)</span>
                <span className={`font-mono ${azureStatus?.configured ? "text-emerald-700" : "text-amber-600"}`}>
                  {azureStatus?.configured
                    ? `Ready (${azureStatus.region})`
                    : "Set Secrets (KEY/REGION)"}
                </span>
              </div>
              {!azureStatus?.configured && (
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <a
                    href="https://portal.azure.com/#create/Microsoft.CognitiveServicesSpeechServices"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-blue-700 hover:underline"
                  >
                    Create Free F0
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  <span className="text-slate-300">·</span>
                  <a
                    href="https://ai.azure.com/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-blue-700 hover:underline"
                  >
                    Microsoft Foundry
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              )}
            </div>
            <div className="px-3 py-2 flex items-center justify-between">
              <span className="text-slate-600">Gemini Audio Transcription</span>
              <span className={`font-mono ${engineStatus.gemini ? "text-emerald-700" : "text-slate-400"}`}>
                {engineStatus.gemini ? "Ready (Cloud)" : "Unavailable"}
              </span>
            </div>
          </div>
        </div>

        <div className="p-5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-900">
              1. OpenAI-Compatible Drop-in (Open WebUI, n8n, LangChain)
            </span>
            <button
              type="button"
              onClick={() => copyBlock("openai_url", activeOpenAiBase)}
              className="text-xs font-medium text-blue-700 hover:text-blue-900"
            >
              {copiedId === "openai_url" ? "Copied" : "Copy URL"}
            </button>
          </div>
          <div className="p-2.5 bg-slate-950 text-slate-100 rounded-lg text-[11px] font-mono break-all">
            OPENAI_BASE_URL={activeOpenAiBase}
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-xs font-semibold text-slate-900">
              2. Auto-Discovery Manifest URL (.well-known)
            </span>
            <button
              type="button"
              onClick={() => copyBlock("disc_url", discoverManifestUrl)}
              className="text-xs font-medium text-blue-700 hover:text-blue-900"
            >
              {copiedId === "disc_url" ? "Copied" : "Copy URL"}
            </button>
          </div>
          <div className="p-2.5 bg-slate-950 text-slate-100 rounded-lg text-[11px] font-mono break-all">
            {discoverManifestUrl}
          </div>
        </div>

        <div className="p-5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-900">
              3. Python Auto-Connect SDK (mDNS + localhost + Fallback)
            </span>
            <button
              type="button"
              onClick={() => copyBlock("py_sdk", pythonConnectSnippet)}
              className="text-xs font-medium text-blue-700 hover:text-blue-900"
            >
              {copiedId === "py_sdk" ? "Copied" : "Copy"}
            </button>
          </div>
          <pre className="p-3 bg-slate-950 text-slate-100 rounded-lg text-[11px] font-mono overflow-x-auto leading-relaxed">
            {pythonConnectSnippet}
          </pre>

          <div className="flex items-center justify-between pt-1">
            <span className="text-xs font-semibold text-slate-900">
              4. JavaScript / Node.js Auto-Connect SDK
            </span>
            <button
              type="button"
              onClick={() => copyBlock("js_sdk", jsConnectSnippet)}
              className="text-xs font-medium text-blue-700 hover:text-blue-900"
            >
              {copiedId === "js_sdk" ? "Copied" : "Copy"}
            </button>
          </div>
          <pre className="p-3 bg-slate-950 text-slate-100 rounded-lg text-[11px] font-mono overflow-x-auto leading-relaxed">
            {jsConnectSnippet}
          </pre>
        </div>
      </div>
    </div>
  );
};
