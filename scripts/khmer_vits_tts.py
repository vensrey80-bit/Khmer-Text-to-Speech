#!/usr/bin/env python3
"""
Standalone Zero-API-Key CPU-fast Khmer VITS Runner for khmerttsopensource/khmer-tts.
Fine-tuned from facebook/mms-tts-khm (mean RTF ~0.136 on CPU, CC-BY-NC-4.0).

Install:
  pip install torch transformers scipy numpy fastapi uvicorn

CLI usage:
  python scripts/khmer_vits_tts.py --text "សួស្តីអ្នកទាំងអស់គ្នា" --output khmer_tts.wav

Server usage (auto-connected by ApsaraVox Studio on port 8766):
  python scripts/khmer_vits_tts.py --serve --host 127.0.0.1 --port 8766
"""

from __future__ import annotations

import argparse
import io
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Optional

import numpy as np
from scipy.io.wavfile import write as wav_write

DEFAULT_MODEL_ID = "khmerttsopensource/khmer-tts"
_MODEL_CACHE: dict[str, tuple[object, object, int]] = {}


def load_vits_model(model_id: str = DEFAULT_MODEL_ID):
    if model_id in _MODEL_CACHE:
        return _MODEL_CACHE[model_id]
    import torch
    from transformers import AutoTokenizer, VitsModel

    torch.set_num_threads(max(1, min(8, torch.get_num_threads())))
    tokenizer = AutoTokenizer.from_pretrained(model_id)
    model = VitsModel.from_pretrained(model_id)
    model.eval()
    sr = int(getattr(model.config, "sampling_rate", 16000))
    _MODEL_CACHE[model_id] = (tokenizer, model, sr)
    return tokenizer, model, sr


def synthesize_wav_bytes(
    text: str,
    model_id: str = DEFAULT_MODEL_ID,
    target_sr: int = 48000,
    gender: Optional[str] = None,
) -> tuple[bytes, float]:
    import torch

    clean = text.strip()
    if not clean:
        raise ValueError("Text is required.")

    tokenizer, model, native_sr = load_vits_model(model_id)
    inputs = tokenizer(clean, return_tensors="pt")
    with torch.no_grad():
        waveform = model(**inputs).waveform.squeeze().cpu().numpy().astype(np.float32)

    duration_sec = round(float(len(waveform)) / float(native_sr), 2)
    peak = float(np.max(np.abs(waveform))) if waveform.size else 0.0
    if peak > 0.99:
        waveform = waveform / peak * 0.95
    pcm16 = np.clip(waveform * 32767.0, -32768, 32767).astype(np.int16)

    buf = io.BytesIO()
    wav_write(buf, rate=native_sr, data=pcm16)
    raw_wav = buf.getvalue()

    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg and (target_sr != native_sr or gender == "male"):
        with tempfile.TemporaryDirectory() as td:
            in_path = Path(td) / "in.wav"
            out_path = Path(td) / "out.wav"
            in_path.write_bytes(raw_wav)
            af = (
                f"asetrate={native_sr}*0.88,aresample={target_sr},atempo=1.1364"
                if gender == "male"
                else f"aresample={target_sr}"
            )
            subprocess.run(
                [
                    ffmpeg,
                    "-y",
                    "-i",
                    str(in_path),
                    "-af",
                    af,
                    "-ac",
                    "1",
                    "-ar",
                    str(target_sr),
                    "-c:a",
                    "pcm_s16le",
                    str(out_path),
                ],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            return out_path.read_bytes(), duration_sec

    return raw_wav, duration_sec


def run_server(host: str, port: int, model_id: str) -> None:
    import uvicorn
    from fastapi import FastAPI, HTTPException
    from fastapi.middleware.cors import CORSMiddleware
    from fastapi.responses import Response
    from pydantic import BaseModel

    app = FastAPI(title="Khmer VITS CPU TTS Server", version="1.0.0")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=[
            "X-Apsara-Engine",
            "X-Apsara-Model",
            "X-Apsara-Sample-Rate",
            "X-Apsara-Duration-Sec",
        ],
    )

    class TtsPayload(BaseModel):
        text: str
        gender: Optional[str] = None
        engine: Optional[str] = None
        model: Optional[str] = None
        target_sr: int = 48000

    @app.get("/health")
    def health():
        return {
            "ok": True,
            "engine": "khmertts-vits-local",
            "model": model_id,
            "baseModel": "facebook/mms-tts-khm",
            "loaded": model_id in _MODEL_CACHE,
            "sampleRateHz": 48000,
        }

    @app.get("/.well-known/apsaravox.json")
    def discover():
        origin = f"http://{host}:{port}"
        return {
            "service": "Khmer VITS CPU Server",
            "protocolVersion": "1.0.0",
            "mode": "local-vits-cpu",
            "baseUrl": origin,
            "endpoints": {"tts": f"{origin}/tts", "health": f"{origin}/health"},
            "engines": {
                "tts": [
                    {
                        "id": "khmertts-vits-cpu",
                        "name": f"Khmer VITS CPU ({model_id})",
                        "available": True,
                        "local": True,
                    }
                ],
                "stt": [],
            },
        }

    @app.post("/tts")
    def tts(payload: TtsPayload):
        try:
            wav_bytes, duration_sec = synthesize_wav_bytes(
                text=payload.text,
                model_id=model_id,
                target_sr=payload.target_sr or 48000,
                gender=payload.gender,
            )
            return Response(
                content=wav_bytes,
                media_type="audio/wav",
                headers={
                    "X-Apsara-Engine": "khmertts-vits-local",
                    "X-Apsara-Model": model_id,
                    "X-Apsara-Sample-Rate": str(payload.target_sr or 48000),
                    "X-Apsara-Duration-Sec": str(duration_sec),
                    "Cache-Control": "no-store",
                },
            )
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    uvicorn.run(app, host=host, port=port)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Local CPU-fast Khmer VITS TTS (khmerttsopensource/khmer-tts)"
    )
    parser.add_argument("--model", default=DEFAULT_MODEL_ID)
    parser.add_argument("--text", default="")
    parser.add_argument("--output", default="khmer_vits_out.wav")
    parser.add_argument("--gender", default=None)
    parser.add_argument("--serve", action="store_true")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8766)
    args = parser.parse_args()

    if args.serve:
        run_server(args.host, args.port, args.model)
        return

    if not args.text.strip():
        raise SystemExit("Provide --text or pass --serve.")

    wav_bytes, dur = synthesize_wav_bytes(
        text=args.text, model_id=args.model, target_sr=48000, gender=args.gender
    )
    out_path = Path(args.output)
    out_path.write_bytes(wav_bytes)
    print(f"Wrote {out_path} ({dur:.2f}s, 48 kHz WAV) via {args.model}")


if __name__ == "__main__":
    main()
