"""Local speech for MOTION LAB: speak and align with open models. Called by local-speech.ts with one JSON job."""
import json
import os
import subprocess
import sys

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
# Plain HTTPS downloads: fewer hosts to allow on restricted networks.
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
ALIGNER = os.environ.get("MOTION_LAB_ALIGNER", "small")
LANGUAGES = {"es": "Spanish", "en": "English", "pt": "Portuguese", "fr": "French", "it": "Italian", "de": "German"}


def speak(job):
    import soundfile as sf
    import torch
    from qwen_tts import Qwen3TTSModel

    if job["language"] not in LANGUAGES:
        raise SystemExit(f"Language {job['language']} is not supported by the local voice")
    if not job.get("design"):
        raise SystemExit("The local voice is designed from text: audio-profile.json needs voice.design")
    torch.manual_seed(job["seed"])
    torch.set_num_threads(os.cpu_count())
    # bfloat16 is far faster where the processor has instructions for it, and slower where it does not.
    try:
        with open("/proc/cpuinfo") as f:
            fast = "avx512_bf16" in f.read()
    except OSError:
        fast = False
    model = Qwen3TTSModel.from_pretrained(job["model"], device_map="cpu", dtype=torch.bfloat16 if fast else torch.float32)
    instruct = " ".join(x for x in (job["design"], job["direction"]) if x)
    wavs, rate = model.generate_voice_design(text=job["text"], language=LANGUAGES[job["language"]], instruct=instruct)
    sf.write(job["wav"], wavs[0], rate, subtype="PCM_24")
    return {"license": f"{job['model']}: Apache-2.0 (open weights)", "rate": rate}


def align(job):
    import numpy as np
    from faster_whisper import WhisperModel

    # Decoded by ffmpeg, so any audio or video file works whatever the installed PyAV version is.
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", job["file"], "-f", "f32le", "-ac", "1", "-ar", "16000", "-"], check=True, capture_output=True).stdout
    model = WhisperModel(ALIGNER, device="cpu", compute_type="int8", cpu_threads=os.cpu_count())
    # The script is not given to the recogniser: what it hears must be independent evidence.
    segments, _ = model.transcribe(np.frombuffer(raw, np.float32), language=job["language"], word_timestamps=True, beam_size=5, condition_on_previous_text=False)
    return {"words": [{"text": w.word.strip(), "start": round(w.start, 3), "end": round(w.end, 3)} for s in segments for w in s.words]}


def status(_):
    import importlib.util

    missing = [m for m in ("torch", "qwen_tts", "faster_whisper", "soundfile") if importlib.util.find_spec(m) is None]
    return {"ready": not missing, "detail": f"Missing: {', '.join(missing)}" if missing else "Installed. Models download from huggingface.co on first use"}


if __name__ == "__main__":
    with open(sys.argv[1]) as f:
        job = json.load(f)
    result = {"speak": speak, "align": align, "status": status}[job["action"]](job)
    with open(job["out"], "w") as f:
        json.dump(result, f)
