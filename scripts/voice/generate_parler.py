"""Makes the voice-guide clips with AI4Bharat Indic Parler-TTS (Apache 2.0, free; gated on Hugging Face — accept
the terms on https://huggingface.co/ai4bharat/indic-parler-tts and log in / set HF_TOKEN). A calm female voice:
"Aditi" for Bengali, "Mary" for Indian English. Same input and output as generate.py:

    pip install git+https://github.com/huggingface/parler-tts.git soundfile
    npx tsx scripts/voice/export-lines.ts > /tmp/lines.json
    python -I scripts/voice/generate_parler.py /tmp/lines.json public/cq-voice [key ...]

The model stops at about 30 seconds, so each line is made in pieces of whole sentences (up to 130 letters), with
one fixed voice seed; long pauses are shortened and every piece is checked for a natural speed (a piece that is
too fast — words skipped — or cut short is made again). VOICE_TEMP (default 0.7) lower =
steadier voice. The seed is fixed, so every clip uses the same voice.
Only changed lines are made again (manifest hash). Needs ffmpeg on PATH. Runs on CPU (slow: about a minute a clip).
"""
import hashlib, json, os, re, subprocess, sys, tempfile

import numpy as np
import soundfile as sf
import torch
from parler_tts import ParlerTTSForConditionalGeneration
from transformers import AutoTokenizer

MODEL = "ai4bharat/indic-parler-tts"
ENGINE = "parler3"
# MODE "whole": the clip in one go (one steady voice); "sentence": sentence by sentence, each with the same seed.
MODE = os.environ.get("VOICE_MODE", "chunks")
TEMP = float(os.environ.get("VOICE_TEMP", "0.6"))
MAX_CHUNK = 130  # characters; the model stops at about 30 s of audio, so long lines are made in pieces
SEED = 7
DESC = {
    "bn": "Aditi speaks fluently and smoothly in a warm, friendly and natural tone at a moderate to slightly fast pace, without long pauses. The recording is very clear and close, with no background noise.",
    "en": "Mary speaks fluently and smoothly in a warm, friendly and natural tone at a moderate to slightly fast pace, with an Indian English accent, without long pauses. The recording is very clear and close, with no background noise.",
}


def sentences(text: str):
    text = text.replace("—", ",").replace("–", ",")
    parts = re.split(r"(?<=[.?!।])\s+", text.strip())
    return [p.strip() for p in parts if p.strip()]


def chunks(text: str):
    """Whole sentences, packed up to MAX_CHUNK characters; a longer sentence is split at commas."""
    out = []
    for sen in sentences(text):
        parts = [sen] if len(sen) <= MAX_CHUNK else [p.strip() for p in re.split(r"(?<=,)\s+", sen) if p.strip()]
        for p in parts:
            if out and len(out[-1]) + 1 + len(p) <= MAX_CHUNK:
                out[-1] += " " + p
            else:
                out.append(p)
    return out


def tighten(audio: np.ndarray, rate: int) -> np.ndarray:
    """Trims silence at both ends and shortens every pause inside to at most 0.18 s."""
    frame = int(rate * 0.02)
    n = len(audio) // frame
    if n == 0:
        return audio
    energy = np.sqrt(np.mean(audio[: n * frame].reshape(n, frame) ** 2, axis=1))
    loud = energy > max(energy.max() * 0.03, 1e-4)
    if not loud.any():
        return audio
    keep = []
    quiet_run = 0
    first, last = int(np.argmax(loud)), int(n - np.argmax(loud[::-1]))
    for i in range(first, last):
        if loud[i]:
            quiet_run = 0
            keep.append(i)
        else:
            quiet_run += 1
            if quiet_run <= 9:
                keep.append(i)
    return np.concatenate([audio[i * frame:(i + 1) * frame] for i in keep])


def main(lines_json, out_dir, *only):
    torch.manual_seed(7)
    lines = json.load(open(lines_json, encoding="utf-8"))
    if only:
        lines = {k: v for k, v in lines.items() if k in only}
    model = ParlerTTSForConditionalGeneration.from_pretrained(MODEL).eval()
    tok = AutoTokenizer.from_pretrained(MODEL)
    dtok = AutoTokenizer.from_pretrained(model.config.text_encoder._name_or_path)
    rate = model.config.sampling_rate
    manifest_path = os.path.join(out_dir, "manifest.json")
    manifest = json.load(open(manifest_path)) if os.path.exists(manifest_path) else {}
    made = 0
    for key, texts in lines.items():
        for lang in ("bn", "en"):
            text = texts[lang]
            h = hashlib.sha1(f"{ENGINE}|{MODE}|{TEMP}|{lang}|{text}".encode()).hexdigest()[:12]
            mp3 = os.path.join(out_dir, lang, f"{key}.mp3")
            if manifest.get(key, {}).get(lang) == h and os.path.exists(mp3):
                continue
            desc_ids = dtok(DESC[lang], return_tensors="pt")
            audio = [np.zeros(int(rate * 0.1), dtype=np.float32)]
            pieces = [text.replace("—", ",").replace("–", ",")] if MODE == "whole" else chunks(text)
            for s in pieces:
                p = tok(s, return_tensors="pt")
                best = None
                for attempt in range(4):  # same seed first; a piece too fast (words skipped), too slow or cut short is made again
                    torch.manual_seed(SEED + attempt)
                    with torch.no_grad():
                        g = model.generate(input_ids=desc_ids.input_ids, attention_mask=desc_ids.attention_mask,
                                           prompt_input_ids=p.input_ids, prompt_attention_mask=p.attention_mask,
                                           do_sample=True, temperature=TEMP)
                    raw = g.cpu().numpy().squeeze().astype(np.float32)
                    a = tighten(raw, rate)
                    cps = len(s) / max(len(a) / rate, 0.1)
                    capped = len(raw) / rate > 28
                    score = abs(cps - 13.5) + (100 if capped else 0)
                    if best is None or score < best[0]:
                        best = (score, a, cps)
                    if 9 <= cps <= 18 and not capped:
                        break
                if not 9 <= best[2] <= 18:
                    print(f"  check [{lang}] {key}: piece at {best[2]:.1f} letters/s — listen to it: {s[:50]}", flush=True)
                audio += [best[1], np.zeros(int(rate * 0.14), dtype=np.float32)]
            os.makedirs(os.path.join(out_dir, lang), exist_ok=True)
            with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
                sf.write(tmp.name, np.concatenate(audio), rate)
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", tmp.name, "-af", "loudnorm=I=-17:TP=-2,highpass=f=60",
                            "-ac", "1", "-ar", "24000", "-b:a", "56k", mp3], check=True)
            os.unlink(tmp.name)
            manifest.setdefault(key, {})[lang] = h
            made += 1
            print(f"[{lang}] {key}", flush=True)
            json.dump(dict(sorted(manifest.items())), open(manifest_path, "w"), indent=1)
    print(f"done: {made} clip(s) made", flush=True)


if __name__ == "__main__":
    main(*sys.argv[1:])
