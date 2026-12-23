import React, { useEffect, useMemo, useRef, useState } from "react";
import JSZip from "jszip";
import {
  Check,
  Copy,
  Download,
  FileAudio,
  FolderArchive,
  Loader2,
  Play,
  Search,
  Square,
  Star,
} from "lucide-react";
import {
  PHUMI_ATTACHED_SAMPLE_URLS,
  PHUMI_AVATAR_BY_VOICE_ID,
  PHUMI_READ_ALOUD_SAMPLES,
  PHUMI_STUDIO_DEFAULTS,
  PHUMI_STUDIO_SHOWCASE_MP3S,
  PHUMI_STUDIO_URL,
  PHUMI_VOICES,
  PHUMI_VOICES_MANIFEST_URL,
  PHUMI_VOICES_SOURCE,
  formatBytes,
  type PhumiVoiceSample,
} from "../data/phumiVoices";
import { getVoiceAvatarUrl } from "../data/voiceAvatars";
import { KhmerAudioPlayer } from "./KhmerAudioPlayer";

export const PhumiVoicesView: React.FC = () => {
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<
    "all" | "Classic" | "Character"
  >("all");
  const [genderFilter, setGenderFilter] = useState<
    "all" | "female" | "male" | "neutral"
  >("all");
  const [voicesList, setVoicesList] = useState<PhumiVoiceSample[]>(PHUMI_VOICES);
  const [voicesSource, setVoicesSource] = useState<string>(PHUMI_VOICES_SOURCE);
  const [selectedId, setSelectedId] = useState<string>(
    PHUMI_VOICES[0]?.id ?? "piseth"
  );
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [activePlayerMedia, setActivePlayerMedia] = useState<{
    url: string;
    title: string;
    subtitle: string;
    downloadName: string;
    autoPlay: boolean;
  } | null>(null);
  const [copiedScript, setCopiedScript] = useState<"km" | "en" | null>(null);
  const [studioManifest, setStudioManifest] = useState<{
    showcaseMp3s: typeof PHUMI_STUDIO_SHOWCASE_MP3S;
    readAloudSamples: typeof PHUMI_READ_ALOUD_SAMPLES;
    studioDefaults: {
      voiceId: string;
      speed: number;
      loudness: string;
      gain: number;
      exportFormats: string[];
      recordingMinSec?: number;
      recordingMaxSec?: number;
    };
    avatarByVoiceId: Record<string, string>;
    source: string;
  }>({
    showcaseMp3s: PHUMI_STUDIO_SHOWCASE_MP3S,
    readAloudSamples: PHUMI_READ_ALOUD_SAMPLES,
    studioDefaults: PHUMI_STUDIO_DEFAULTS,
    avatarByVoiceId: PHUMI_AVATAR_BY_VOICE_ID,
    source: PHUMI_STUDIO_URL,
  });
  const [zipLoading, setZipLoading] = useState(false);
  const [zipProgress, setZipProgress] = useState<string | null>(null);
  const [zipDone, setZipDone] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    let active = true;
    fetch(PHUMI_VOICES_MANIFEST_URL, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return null;
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        if (ct.includes("text/html")) return null;
        const text = await res.text();
        if (text.trimStart().startsWith("<")) return null;
        return JSON.parse(text);
      })
      .then((data) => {
        if (!active || !data || typeof data !== "object") return;
        if (!Array.isArray(data.voices) || data.voices.length === 0) return;
        const hydrated: PhumiVoiceSample[] = data.voices
          .map((item: Record<string, unknown>) => {
            const id = String(item.id || "");
            if (!id) return null;
            const fallback = PHUMI_VOICES.find((v) => v.id === id);
            const attachedUrl = PHUMI_ATTACHED_SAMPLE_URLS[id];
            const category =
              item.category === "Classic" || item.category === "Character"
                ? item.category
                : fallback?.category ?? "Character";
            const gender =
              item.gender === "male" ||
              item.gender === "female" ||
              item.gender === "neutral"
                ? item.gender
                : fallback?.gender ?? "neutral";
            return {
              id,
              name: String(item.name || fallback?.name || id),
              nameKm: String(item.nameKm || fallback?.nameKm || id),
              style: String(item.style || fallback?.style || ""),
              styleKm: String(item.styleKm || fallback?.styleKm || ""),
              category,
              gender,
              isNew: Boolean(item.isNew ?? fallback?.isNew ?? false),
              fileName: String(item.fileName || fallback?.fileName || `${id}.wav`),
              sampleUrl:
                attachedUrl ||
                fallback?.sampleUrl ||
                String(item.sampleUrl || ""),
              sourceUrl: String(item.sourceUrl || fallback?.sourceUrl || ""),
              sizeBytes: Number(item.sizeBytes ?? fallback?.sizeBytes ?? 0),
              sampleRate: Number(item.sampleRate ?? fallback?.sampleRate ?? 48000),
              channels: Number(item.channels ?? fallback?.channels ?? 1),
              bitDepth: Number(item.bitDepth ?? fallback?.bitDepth ?? 16),
              durationSec: Number(item.durationSec ?? fallback?.durationSec ?? 0),
              rating:
                typeof item.rating === "number"
                  ? item.rating
                  : fallback?.rating ?? null,
              ratingCount: Number(item.ratingCount ?? fallback?.ratingCount ?? 0),
              md5:
                typeof item.md5 === "string"
                  ? item.md5
                  : fallback?.md5,
            } satisfies PhumiVoiceSample;
          })
          .filter(
            (v: PhumiVoiceSample | null): v is PhumiVoiceSample =>
              v !== null && Boolean(v.sampleUrl)
          );
        if (hydrated.length > 0) {
          setVoicesList(hydrated);
          if (typeof data.source === "string" && data.source) {
            setVoicesSource(data.source);
          }
        }
      })
      .catch(() => {
        // Keep bundled PHUMI_VOICES defaults on offline/network error
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/assets/phumi-studio/studio-manifest.json", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return null;
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        if (ct.includes("text/html")) return null;
        const text = await res.text();
        if (text.trimStart().startsWith("<")) return null;
        return JSON.parse(text);
      })
      .then((data) => {
        if (!active || !data || typeof data !== "object") return;
        const avatarMap =
          data.avatarByVoiceId && typeof data.avatarByVoiceId === "object"
            ? data.avatarByVoiceId
            : PHUMI_AVATAR_BY_VOICE_ID;
        const mp3s = Array.isArray(data.showcaseMp3s) && data.showcaseMp3s.length > 0
          ? data.showcaseMp3s.map((item: Record<string, unknown>) => {
              const id = String(item.id || "");
              const fallback = PHUMI_STUDIO_SHOWCASE_MP3S.find((f) => f.id === id);
              return {
                id,
                voiceName: String(item.voiceName || fallback?.voiceName || id),
                nameKm: String(item.nameKm || fallback?.nameKm || id),
                useKm: String(item.useKm || fallback?.useKm || ""),
                useEn: String(item.useEn || fallback?.useEn || ""),
                fileName: String(item.fileName || fallback?.fileName || `${id}.mp3`),
                localUrl: String(item.localUrl || fallback?.localUrl || ""),
                avatarUrl: String(
                  avatarMap[id] || fallback?.avatarUrl || ""
                ),
                sourceUrl: String(item.sourceUrl || fallback?.sourceUrl || ""),
                sizeBytes: Number(item.sizeBytes || fallback?.sizeBytes || 0),
                sampleRate: Number(item.sampleRate || fallback?.sampleRate || 48000),
                channels: Number(item.channels || fallback?.channels || 1),
                bitrateKbps: Number(item.bitrateKbps || fallback?.bitrateKbps || 64),
                durationSec: Number(item.durationSec || fallback?.durationSec || 0),
              };
            })
          : PHUMI_STUDIO_SHOWCASE_MP3S;
        setStudioManifest({
          showcaseMp3s: mp3s,
          readAloudSamples:
            data.readAloudSamples?.km && data.readAloudSamples?.en
              ? data.readAloudSamples
              : PHUMI_READ_ALOUD_SAMPLES,
          studioDefaults: {
            voiceId: String(
              data.studioDefaults?.voiceId || PHUMI_STUDIO_DEFAULTS.voiceId
            ),
            speed: Number(
              data.studioDefaults?.speed ?? PHUMI_STUDIO_DEFAULTS.speed
            ),
            loudness: String(
              data.studioDefaults?.loudness || PHUMI_STUDIO_DEFAULTS.loudness
            ),
            gain: Number(
              data.studioDefaults?.gain ?? PHUMI_STUDIO_DEFAULTS.gain
            ),
            exportFormats: Array.isArray(data.studioDefaults?.exportFormats)
              ? data.studioDefaults.exportFormats.map(String)
              : PHUMI_STUDIO_DEFAULTS.exportFormats,
            recordingMinSec: Number(
              data.studioDefaults?.recordingDurationSec?.min ??
                PHUMI_STUDIO_DEFAULTS.recordingMinSec
            ),
            recordingMaxSec: Number(
              data.studioDefaults?.recordingDurationSec?.max ??
                PHUMI_STUDIO_DEFAULTS.recordingMaxSec
            ),
          },
          avatarByVoiceId: avatarMap,
          source: String(data.source || PHUMI_STUDIO_URL),
        });
      })
      .catch(() => {
        // Keep bundled studio manifest defaults on offline/network error
      });
    return () => {
      active = false;
    };
  }, []);

  const totalBytes = useMemo(
    () => voicesList.reduce((sum, v) => sum + v.sizeBytes, 0),
    [voicesList]
  );

  const filteredVoices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return voicesList.filter((v) => {
      if (categoryFilter !== "all" && v.category !== categoryFilter) {
        return false;
      }
      if (genderFilter !== "all" && v.gender !== genderFilter) {
        return false;
      }
      if (!q) return true;
      return (
        v.name.toLowerCase().includes(q) ||
        v.nameKm.toLowerCase().includes(q) ||
        v.id.toLowerCase().includes(q) ||
        v.style.toLowerCase().includes(q) ||
        v.styleKm.toLowerCase().includes(q) ||
        v.fileName.toLowerCase().includes(q)
      );
    });
  }, [voicesList, search, categoryFilter, genderFilter]);

  const activeVoice = useMemo(
    () =>
      voicesList.find((v) => v.id === selectedId) ??
      filteredVoices[0] ??
      voicesList[0],
    [voicesList, selectedId, filteredVoices]
  );

  const classicCount = useMemo(
    () => voicesList.filter((v) => v.category === "Classic").length,
    [voicesList]
  );
  const characterCount = useMemo(
    () => voicesList.filter((v) => v.category === "Character").length,
    [voicesList]
  );

  const stopQuickPlay = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    setPlayingId(null);
  };

  const handleTogglePlay = async (voice: PhumiVoiceSample) => {
    setSelectedId(voice.id);
    setActivePlayerMedia(null);
    setNotice(null);
    if (playingId === voice.id) {
      stopQuickPlay();
      return;
    }
    if (!audioRef.current) return;
    try {
      audioRef.current.pause();
      audioRef.current.src = voice.sampleUrl;
      audioRef.current.load();
      await audioRef.current.play();
      setPlayingId(voice.id);
    } catch (err) {
      setPlayingId(null);
      setNotice(
        err instanceof Error
          ? `មិនអាចចាក់សំឡេងបានទេ: ${err.message}`
          : "មិនអាចចាក់ឯកសារសំឡេងនេះបានទេ។"
      );
    }
  };

  const handleTogglePlayUrl = async (playKey: string, url: string) => {
    setNotice(null);
    if (playingId === playKey) {
      stopQuickPlay();
      return;
    }
    if (!audioRef.current) return;
    try {
      audioRef.current.pause();
      audioRef.current.src = url;
      audioRef.current.load();
      await audioRef.current.play();
      setPlayingId(playKey);
    } catch (err) {
      setPlayingId(null);
      setNotice(
        err instanceof Error
          ? `មិនអាចចាក់សំឡេងបានទេ: ${err.message}`
          : "មិនអាចចាក់ឯកសារសំឡេងនេះបានទេ។"
      );
    }
  };

  const handleCopyScript = async (lang: "km" | "en") => {
    await navigator.clipboard.writeText(studioManifest.readAloudSamples[lang]);
    setCopiedScript(lang);
    setTimeout(() => setCopiedScript(null), 1800);
  };

  const buildStudioManifestJson = () =>
    JSON.stringify(
      {
        source: studioManifest.source,
        homepageSource: "https://phu-mi.com/tts/",
        studioDefaults: {
          voiceId: studioManifest.studioDefaults.voiceId,
          speed: studioManifest.studioDefaults.speed,
          loudness: studioManifest.studioDefaults.loudness,
          gain: studioManifest.studioDefaults.gain,
          exportFormats: studioManifest.studioDefaults.exportFormats,
          recordingDurationSec: {
            min: studioManifest.studioDefaults.recordingMinSec ?? 3,
            max: studioManifest.studioDefaults.recordingMaxSec ?? 30,
          },
        },
        readAloudSamples: studioManifest.readAloudSamples,
        showcaseMp3s: studioManifest.showcaseMp3s,
        avatarByVoiceId: studioManifest.avatarByVoiceId,
        linkedVoicesCount: voicesList.length,
        authRequiredEndpoints: [
          "/tts/auth/studio/templates",
          "/tts/auth/studio/samples",
          "/tts/auth/studio/projects",
          "/tts/auth/voices",
        ],
      },
      null,
      2
    );

  const handleDownloadManifestJson = () => {
    const jsonText = buildStudioManifestJson();
    const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "studio-manifest.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleSafeDownloadAsset = async (url: string, fileName: string) => {
    setNotice(null);
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (ct.includes("text/html")) {
        throw new Error("ទទួលបានទំព័រ HTML ជំនួសឯកសារសំឡេង។ សូម Refresh ទំព័រ ឬទាញយកជា ZIP។");
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objUrl;
      a.download = fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(objUrl), 1500);
    } catch (err) {
      setNotice(
        err instanceof Error
          ? `មិនអាចទាញយក ${fileName}: ${err.message}`
          : `មិនអាចទាញយក ${fileName} បានទេ។`
      );
    }
  };

  const handleDownloadAllZip = async () => {
    if (zipLoading) return;
    setZipLoading(true);
    setZipDone(false);
    setNotice(null);
    try {
      const zip = new JSZip();
      const folder = zip.folder("phumi-tts-voices");
      if (!folder) throw new Error("Unable to initialize ZIP folder.");

      const manifestRes = await fetch(PHUMI_VOICES_MANIFEST_URL, {
        cache: "no-store",
      });
      let manifestAdded = false;
      if (
        manifestRes.ok &&
        !(manifestRes.headers.get("content-type") || "")
          .toLowerCase()
          .includes("text/html")
      ) {
        const text = await manifestRes.text();
        if (!text.trimStart().startsWith("<")) {
          folder.file("manifest.json", text);
          manifestAdded = true;
        }
      }
      if (!manifestAdded) {
        folder.file(
          "manifest.json",
          JSON.stringify(
            {
              source: voicesSource,
              count: voicesList.length,
              totalBytes,
              voices: voicesList,
            },
            null,
            2
          )
        );
      }

      for (let i = 0; i < voicesList.length; i++) {
        const v = voicesList[i];
        setZipProgress(`${i + 1}/${voicesList.length} · ${v.fileName}`);
        const res = await fetch(v.sampleUrl);
        if (!res.ok) {
          throw new Error(`Failed to load ${v.fileName} (HTTP ${res.status})`);
        }
        const blob = await res.blob();
        folder.file(v.fileName, blob);
      }

      const studioFolder = zip.folder("phumi-studio-samples");
      if (studioFolder) {
        setZipProgress("studio-manifest.json & MP3...");
        studioFolder.file("studio-manifest.json", buildStudioManifestJson());
        for (const s of studioManifest.showcaseMp3s) {
          const mp3Res = await fetch(s.localUrl);
          if (mp3Res.ok && !(mp3Res.headers.get("content-type") || "").includes("text/html")) {
            studioFolder.file(s.fileName, await mp3Res.blob());
          }
        }
        const avatarFolder = studioFolder.folder("avatars");
        if (avatarFolder) {
          const seenAvatarNames = new Set<string>();
          for (const v of voicesList) {
            const avatarUrl =
              getVoiceAvatarUrl(v.id) || studioManifest.avatarByVoiceId[v.id];
            if (!avatarUrl) continue;
            const avName = avatarUrl.split("/").pop() || `${v.id}.svg`;
            if (seenAvatarNames.has(avName)) continue;
            seenAvatarNames.add(avName);
            const avRes = await fetch(avatarUrl);
            if (
              avRes.ok &&
              !(avRes.headers.get("content-type") || "").includes("text/html")
            ) {
              avatarFolder.file(avName, await avRes.blob());
            }
          }
        }
      }

      setZipProgress("កំពុងបង្កើតឯកសារ ZIP...");
      const zipBlob = await zip.generateAsync({ type: "blob" });
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "phumi-tts-studio-and-voices.zip";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      setZipDone(true);
      setZipProgress(null);
      setTimeout(() => setZipDone(false), 3000);
    } catch (err) {
      setZipProgress(null);
      setNotice(
        err instanceof Error
          ? `ការបង្កើត ZIP បរាជ័យ: ${err.message}`
          : "ការបង្កើត ZIP បរាជ័យ។"
      );
    } finally {
      setZipLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <audio
        ref={audioRef}
        onEnded={() => setPlayingId(null)}
        onPause={() => setPlayingId(null)}
        onError={() => setPlayingId(null)}
        className="hidden"
      />

      {/* Header Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold text-slate-900">
              គំរូសំឡេង Phumi TTS ({voicesList.length} ឯកសារ WAV)
            </h2>
            <span className="text-xs font-mono text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md px-2 py-0.5 tabular-nums">
              48 kHz · 16-bit PCM · {formatBytes(totalBytes)}
            </span>
          </div>
          <p className="text-xs text-slate-500 khmer-prose">
            បានបញ្ចូលដោយស្វ័យប្រវត្តិនូវឯកសារគំរូសំឡេងទាំងអស់ {voicesList.length} តាម{" "}
            <code className="font-mono text-[11px] bg-slate-100 px-1.5 py-0.5 rounded">
              public{PHUMI_VOICES_MANIFEST_URL}
            </code>
          </p>
        </div>

        <button
          type="button"
          disabled={zipLoading}
          onClick={() => void handleDownloadAllZip()}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold bg-blue-700 text-white rounded-lg hover:bg-blue-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
        >
          {zipLoading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : zipDone ? (
            <Check className="w-4 h-4" />
          ) : (
            <FolderArchive className="w-4 h-4" />
          )}
          {zipLoading
            ? zipProgress || "កំពុងទាញយក ZIP..."
            : zipDone
            ? "បានទាញយក ZIP រួចរាល់"
            : `ទាញយកទាំង ${voicesList.length} (ZIP)`}
        </button>
      </div>

      {notice && (
        <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-4 py-2.5">
          {notice}
        </div>
      )}

      {/* Phumi Voice Studio Showcase Samples (auto-linked from studio-manifest.json) */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-bold text-slate-900">
                ឯកសារគំរូស្ទូឌីយោសំឡេង Phumi Studio
              </h3>
              <span className="text-xs font-mono text-blue-700 bg-blue-50 border border-blue-200 rounded-md px-2 py-0.5 tabular-nums">
                {studioManifest.showcaseMp3s.length} MP3 ·{" "}
                {voicesList.filter((v) => Boolean(getVoiceAvatarUrl(v.id) || studioManifest.avatarByVoiceId[v.id])).length}{" "}
                SVG Avatars · 2 Scripts
              </span>
            </div>
            <p className="text-xs text-slate-500 khmer-prose">
              បានភ្ជាប់ដោយស្វ័យប្រវត្តិក្នុង{" "}
              <code className="font-mono text-[11px] bg-slate-100 px-1.5 py-0.5 rounded">
                public/assets/phumi-studio/studio-manifest.json
              </code>{" "}
              · លំនាំដើម: speed {studioManifest.studioDefaults.speed}x · loudness{" "}
              {studioManifest.studioDefaults.loudness} ·{" "}
              {studioManifest.studioDefaults.exportFormats.join(" / ")}
            </p>
          </div>
          <button
            type="button"
            onClick={handleDownloadManifestJson}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 text-slate-700 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            studio-manifest.json
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {studioManifest.showcaseMp3s.map((sample) => {
            const playKey = `studio_${sample.id}`;
            const isPlaying = playingId === playKey;
            const linkedVoice = voicesList.find((v) => v.id === sample.id);
            return (
              <div
                key={sample.id}
                onClick={() => {
                  if (linkedVoice) setSelectedId(linkedVoice.id);
                  stopQuickPlay();
                  setActivePlayerMedia({
                    url: sample.localUrl,
                    title: `${sample.nameKm} · Studio Showcase MP3`,
                    subtitle: sample.useKm,
                    downloadName: sample.fileName,
                    autoPlay: true,
                  });
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    if (linkedVoice) setSelectedId(linkedVoice.id);
                    stopQuickPlay();
                    setActivePlayerMedia({
                      url: sample.localUrl,
                      title: `${sample.nameKm} · Studio Showcase MP3`,
                      subtitle: sample.useKm,
                      downloadName: sample.fileName,
                      autoPlay: true,
                    });
                  }
                }}
                className={`bg-slate-50 border rounded-xl p-3.5 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                  activeVoice?.id === sample.id
                    ? "border-blue-400 bg-blue-50/40"
                    : "border-slate-200 hover:bg-slate-100/70"
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  {sample.avatarUrl && (
                    <img
                      src={sample.avatarUrl}
                      alt={sample.nameKm}
                      className="w-10 h-10 rounded-full border border-slate-200 bg-white shrink-0"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-semibold text-slate-900 truncate">
                        {sample.nameKm}
                      </span>
                      {studioManifest.studioDefaults.voiceId === sample.id && (
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 shrink-0">
                          Default
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 truncate">
                      {sample.useKm}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                      {sample.durationSec.toFixed(2)}s · {formatBytes(sample.sizeBytes)} · MP3
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (linkedVoice) setSelectedId(linkedVoice.id);
                      void handleTogglePlayUrl(playKey, sample.localUrl);
                    }}
                    aria-label={isPlaying ? `Stop ${sample.nameKm}` : `Play ${sample.nameKm}`}
                    className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                      isPlaying
                        ? "bg-emerald-600 text-white"
                        : "bg-white border border-slate-200 text-slate-700 hover:bg-blue-100 hover:text-blue-700"
                    }`}
                  >
                    {isPlaying ? (
                      <Square className="w-3.5 h-3.5" />
                    ) : (
                      <Play className="w-3.5 h-3.5 ml-0.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleSafeDownloadAsset(sample.localUrl, sample.fileName);
                    }}
                    className="w-8 h-8 rounded-lg flex items-center justify-center bg-white border border-slate-200 text-slate-700 hover:bg-slate-200 transition-colors"
                    title={`ទាញយក ${sample.fileName}`}
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
          {(
            [
              { lang: "km", title: "ឃ្លាគំរូសម្រាប់ថតសំឡេង (ខ្មែរ · 3–30 វិនាទី)" },
              { lang: "en", title: "Read-aloud Voice Cloning Sample (English)" },
            ] as const
          ).map(({ lang, title }) => (
            <div
              key={lang}
              className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700">{title}</span>
                <button
                  type="button"
                  onClick={() => void handleCopyScript(lang)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0"
                >
                  {copiedScript === lang ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedScript === lang ? "Copied" : "Copy"}
                </button>
              </div>
              <p
                className="text-sm text-slate-700 leading-relaxed"
                style={lang === "km" ? { fontFamily: "var(--font-khmer)" } : undefined}
              >
                {studioManifest.readAloudSamples[lang]}
              </p>
            </div>
          ))}
        </div>

        <div className="text-xs text-slate-500 khmer-prose bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2">
          ចំណាំ៖ API គំរូអត្ថបទ និងគម្រោងផ្ទាល់ខ្លួនរបស់ស្ទូឌីយោ (
          <code className="font-mono text-[11px]">/auth/studio/templates</code>,{" "}
          <code className="font-mono text-[11px]">/auth/studio/samples</code>,{" "}
          <code className="font-mono text-[11px]">/auth/studio/projects</code>) ទាមទារឱ្យចូលគណនី (HTTP 401) ដូច្នេះទាញយកបានតែឯកសារគំរូសាធារណៈប៉ុណ្ណោះ។
        </div>
      </section>

      {/* Main Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left List */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 space-y-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="ស្វែងរកឈ្មោះសំឡេង ខ្មែរ/អង់គ្លេស ឬប្រភេទ..."
                className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                {(
                  [
                    { id: "all", label: `ទាំងអស់ (${voicesList.length})` },
                    { id: "Classic", label: `Classic (${classicCount})` },
                    { id: "Character", label: `តួអង្គ (${characterCount})` },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setCategoryFilter(item.id)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      categoryFilter === item.id
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "female", label: "ស្រី" },
                    { id: "male", label: "ប្រុស" },
                    { id: "neutral", label: "ទូទៅ" },
                  ] as const
                ).map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setGenderFilter(g.id)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      genderFilter === g.id
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="divide-y divide-slate-100 max-h-[620px] overflow-y-auto">
            {filteredVoices.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                មិនមានសំឡេងត្រូវនឹងការស្វែងរកទេ។
              </div>
            ) : (
              filteredVoices.map((voice) => {
                const isSelected = activeVoice?.id === voice.id;
                const isPlaying = playingId === voice.id;
                return (
                  <div
                    key={voice.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setSelectedId(voice.id);
                      setActivePlayerMedia(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedId(voice.id);
                        setActivePlayerMedia(null);
                      }
                    }}
                    className={`px-4 py-3 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                      isSelected ? "bg-blue-50/70" : "hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleTogglePlay(voice);
                        }}
                        aria-label={
                          isPlaying
                            ? `Stop ${voice.name}`
                            : `Play ${voice.name}`
                        }
                        className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                          isPlaying
                            ? "bg-emerald-600 text-white"
                            : "bg-slate-100 text-slate-700 hover:bg-blue-100 hover:text-blue-700"
                        }`}
                      >
                        {isPlaying ? (
                          <Square className="w-3.5 h-3.5" />
                        ) : (
                          <Play className="w-3.5 h-3.5 ml-0.5" />
                        )}
                      </button>

                      {(() => {
                        const avatarUrl =
                          getVoiceAvatarUrl(voice.id) ||
                          studioManifest.avatarByVoiceId[voice.id];
                        return avatarUrl ? (
                          <img
                            src={avatarUrl}
                            alt={voice.nameKm}
                            className="w-9 h-9 rounded-full border border-slate-200 bg-white shrink-0"
                          />
                        ) : null;
                      })()}

                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`text-sm font-semibold ${
                              isSelected ? "text-blue-700" : "text-slate-900"
                            }`}
                          >
                            {voice.nameKm}
                          </span>
                          <span className="text-xs text-slate-500">
                            {voice.name}
                          </span>
                          {studioManifest.showcaseMp3s.some((s) => s.id === voice.id) && (
                            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-blue-100 text-blue-700">
                              Studio MP3
                            </span>
                          )}
                          {voice.rating !== null && (
                            <span className="inline-flex items-center gap-0.5 text-[11px] text-amber-600 tabular-nums">
                              <Star className="w-3 h-3 fill-amber-400 text-amber-500" />
                              {voice.rating.toFixed(1)}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 truncate mt-0.5">
                          {voice.styleKm} · {voice.durationSec.toFixed(2)}s ·{" "}
                          {formatBytes(voice.sizeBytes)}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleSafeDownloadAsset(voice.sampleUrl, voice.fileName);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 text-slate-700 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0"
                      title={`ទាញយក ${voice.fileName}`}
                    >
                      <Download className="w-3.5 h-3.5" />
                      WAV
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right Detail & Audio Player */}
        {activeVoice && (() => {
          const linkedShowcase = studioManifest.showcaseMp3s.find(
            (s) => s.id === activeVoice.id
          );
          const linkedAvatar =
            getVoiceAvatarUrl(activeVoice.id) ||
            studioManifest.avatarByVoiceId[activeVoice.id];
          const currentPlayer = activePlayerMedia ?? {
            url: activeVoice.sampleUrl,
            title: `${activeVoice.nameKm} (${activeVoice.name})`,
            subtitle: activeVoice.styleKm,
            downloadName: activeVoice.fileName,
            autoPlay: false,
          };
          return (
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
            <div className="p-5 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  {linkedAvatar && (
                    <img
                      src={linkedAvatar}
                      alt={activeVoice.nameKm}
                      className="w-14 h-14 rounded-full border border-slate-200 bg-white shrink-0"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="text-xs text-slate-500 font-mono truncate">
                      {activeVoice.fileName} · {activeVoice.sampleRate / 1000}{" "}
                      kHz · {activeVoice.bitDepth}-bit Mono
                    </div>
                    <h3 className="text-xl font-bold text-slate-900 mt-1">
                      {activeVoice.nameKm}
                    </h3>
                    <div className="text-sm text-slate-600 mt-0.5">
                      {activeVoice.name} · {activeVoice.styleKm}
                    </div>
                  </div>
                </div>
                <FileAudio className="w-6 h-6 text-emerald-600 shrink-0" />
              </div>

              <div className="grid grid-cols-3 gap-2 pt-1 text-center">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                  <div className="text-[11px] text-slate-500">រយៈពេល</div>
                  <div className="text-sm font-semibold text-slate-900 tabular-nums mt-0.5">
                    {activeVoice.durationSec.toFixed(2)}s
                  </div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                  <div className="text-[11px] text-slate-500">ទំហំឯកសារ</div>
                  <div className="text-sm font-semibold text-slate-900 tabular-nums mt-0.5">
                    {formatBytes(activeVoice.sizeBytes)}
                  </div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                  <div className="text-[11px] text-slate-500">ប្រភេទ</div>
                  <div className="text-sm font-semibold text-slate-900 mt-0.5">
                    {activeVoice.category === "Classic" ? "Classic" : "តួអង្គ"}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    stopQuickPlay();
                    setActivePlayerMedia({
                      url: activeVoice.sampleUrl,
                      title: `${activeVoice.nameKm} (${activeVoice.name})`,
                      subtitle: activeVoice.styleKm,
                      downloadName: activeVoice.fileName,
                      autoPlay: true,
                    });
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 transition-colors whitespace-nowrap shrink-0"
                >
                  <Play className="w-3.5 h-3.5" />
                  ចាក់ WAV
                </button>
                {linkedShowcase && (
                  <button
                    type="button"
                    onClick={() => {
                      stopQuickPlay();
                      setActivePlayerMedia({
                        url: linkedShowcase.localUrl,
                        title: `${linkedShowcase.nameKm} · Studio Showcase MP3`,
                        subtitle: linkedShowcase.useKm,
                        downloadName: linkedShowcase.fileName,
                        autoPlay: true,
                      });
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-blue-700 text-white rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Play className="w-3.5 h-3.5" />
                    ចាក់ Studio MP3
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    void handleSafeDownloadAsset(
                      activeVoice.sampleUrl,
                      activeVoice.fileName
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  ទាញយក {activeVoice.fileName}
                </button>
              </div>
            </div>

            <div className="p-5 space-y-3">
              <div className="text-xs font-semibold text-slate-700">
                Audio Player (WAV / MP3 Export)
              </div>
              <KhmerAudioPlayer
                src={currentPlayer.url}
                title={currentPlayer.title}
                subtitle={currentPlayer.subtitle}
                downloadName={currentPlayer.downloadName}
                autoPlay={currentPlayer.autoPlay}
                avatarUrl={linkedAvatar}
                voiceName={activeVoice.nameKm || activeVoice.name}
                voiceId={activeVoice.id}
                spokenText={activeVoice.styleKm}
                showAvatar
                onError={(msg) => setNotice(msg)}
              />
            </div>

            <div className="p-5 space-y-2 text-xs text-slate-500">
              <div className="font-semibold text-slate-700">
                ទីតាំងឯកសារក្នុងគម្រោង
              </div>
              <div className="font-mono text-[11px] bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 break-all text-slate-700">
                public{activeVoice.sampleUrl}
                {activeVoice.md5 ? ` (md5: ${activeVoice.md5})` : ""}
              </div>
              {linkedShowcase && (
                <div className="font-mono text-[11px] bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 break-all text-blue-800">
                  Studio MP3: public{linkedShowcase.localUrl} ({linkedShowcase.durationSec.toFixed(2)}s · {formatBytes(linkedShowcase.sizeBytes)})
                </div>
              )}
            </div>
          </div>
          );
        })()}
      </div>
    </div>
  );
};
