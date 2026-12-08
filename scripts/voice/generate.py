"""Makes the voice-guide clips (public/cq-voice/<lang>/<key>.mp3) from scripts/voice lines — offline, free.

Voices: SYSPIN VITS female voices for Bengali and English (IISc / SYSPIN, licence CC BY 4.0 —
https://huggingface.co/SYSPIN/tts_vits_coquiai_BengaliFemale and .../tts_vits_coquiai_EnglishFemale).
Put each model's `chars.txt` and `.pt` file in one folder as bn_chars.txt, bn_female_vits_30hrs.pt,
en_chars.txt, en_female_vits_30hrs.pt, then:

    npx tsx scripts/voice/export-lines.ts > /tmp/lines.json
    python -I scripts/voice/generate.py /tmp/lines.json /path/to/models public/cq-voice

Needs: torch (CPU), numpy, soundfile, and ffmpeg on PATH. Only changed lines are made again (the manifest keeps
a hash of each line's text). The tokenizer below follows the models' Coqui VITS character set.
"""
import hashlib, json, os, re, subprocess, sys, tempfile

import numpy as np
import soundfile as sf
import torch

PUNCT = "!¡'(),-.:;¿? "
RATE = 22050


def clean(t: str) -> str:
    t = t.replace("—", ",").replace("–", ",").replace("…", ".")
    t = t.lower().replace(";", ",").replace("-", " ").replace(":", ",")
    t = re.sub(r"[\<\>\(\)\[\]\"]+", "", t)
    return re.sub(r"\s+", " ", t).strip()


class Voice:
    def __init__(self, models: str, lang: str):
        letters = open(os.path.join(models, f"{lang}_chars.txt"), encoding="utf-8").read().strip("\n")
        vocab = ["<PAD>"] + list(PUNCT) + list(letters) + ["<BLNK>"]
        self.ids = {c: i for i, c in enumerate(vocab)}
        self.net = torch.jit.load(os.path.join(models, f"{lang}_female_vits_30hrs.pt"), map_location="cpu")

    def missing(self, text: str):
        return sorted({c for c in clean(text) if c not in self.ids})

    def synth(self, text: str) -> np.ndarray:
        seq = [self.ids[c] for c in clean(text) if c in self.ids]
        blank = self.ids["<BLNK>"]
        x = [blank] * (len(seq) * 2 + 1)
        x[1::2] = seq
        with torch.no_grad():
            return self.net(torch.tensor([x], dtype=torch.long)).squeeze().cpu().numpy()


def sentences(text: str):
    # short pieces sound steadier than one long sentence; joined with small pauses
    parts = re.split(r"(?<=[.?!।])\s+", text.strip())
    return [p for p in parts if p.strip()]


def main(lines_json: str, models: str, out_dir: str):
    lines = json.load(open(lines_json, encoding="utf-8"))
    manifest_path = os.path.join(out_dir, "manifest.json")
    manifest = json.load(open(manifest_path)) if os.path.exists(manifest_path) else {}
    voices = {}
    for lang in ("bn", "en"):
        voices[lang] = Voice(models, lang)
        os.makedirs(os.path.join(out_dir, lang), exist_ok=True)
    made = 0
    for key, texts in lines.items():
        for lang in ("bn", "en"):
            text = texts[lang]
            h = hashlib.sha1(f"{lang}|{text}".encode()).hexdigest()[:12]
            mp3 = os.path.join(out_dir, lang, f"{key}.mp3")
            if manifest.get(key, {}).get(lang) == h and os.path.exists(mp3):
                continue
            miss = voices[lang].missing(text)
            if miss:
                print(f"[{lang}] {key}: characters the voice cannot read, skipped: {miss}")
            pause = np.zeros(int(RATE * 0.28), dtype=np.float32)
            audio = [np.zeros(int(RATE * 0.12), dtype=np.float32)]
            for s in sentences(text):
                audio += [voices[lang].synth(s).astype(np.float32), pause]
            with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
                sf.write(tmp.name, np.concatenate(audio), RATE)
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", tmp.name, "-af", "loudnorm=I=-18:TP=-2,highpass=f=70",
                            "-ac", "1", "-ar", "22050", "-b:a", "48k", mp3], check=True)
            os.unlink(tmp.name)
            manifest.setdefault(key, {})[lang] = h
            made += 1
            print(f"[{lang}] {key}")
    for key in list(manifest):  # lines that were removed
        if key not in lines:
            for lang in ("bn", "en"):
                p = os.path.join(out_dir, lang, f"{key}.mp3")
                if os.path.exists(p):
                    os.unlink(p)
            del manifest[key]
    json.dump(dict(sorted(manifest.items())), open(manifest_path, "w"), indent=1)
    print(f"done: {made} clip(s) made")


if __name__ == "__main__":
    main(*sys.argv[1:4])
