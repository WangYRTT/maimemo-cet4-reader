"""Optional Edge-TTS generator to turn listening pack JSON scripts into dual-voice MP3 files.

Usage (no API key required):
    pip install edge-tts
    python tools/gen_listening_audio.py path/to/pack.json --out-dir audio/cet4 --base-rel audio/cet4

Generates per-section MP3 files (e.g. pack-sec1.mp3) and updates audio_url in the JSON pack
so you can push both the JSON and MP3 files directly to Cloudflare Pages (< 25MB per file).
"""

from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path

try:
    import edge_tts
except ImportError as exc:
    raise SystemExit("Please install edge-tts first: pip install edge-tts") from exc

VOICE_MAP = {
    "W": "en-US-AriaNeural",
    "F": "en-US-JennyNeural",
    "M": "en-US-AndrewNeural",
    "HOST": "en-GB-RyanNeural",
}


async def synth_segments(segments: list[tuple[str, str]], out_file: Path) -> None:
    parts: list[bytes] = []
    for text, voice in segments:
        clean = text.strip()
        if not clean:
            continue
        comm = edge_tts.Communicate(clean, voice=voice, rate="+0%")
        buf = bytearray()
        async for chunk in comm.stream():
            if chunk.get("type") == "audio":
                buf.extend(chunk["data"])
        parts.append(bytes(buf))
    out_file.parent.mkdir(parents=True, exist_ok=True)
    out_file.write_bytes(b"".join(parts))


def collect_section_segments(sec: dict) -> list[tuple[str, str]]:
    segs: list[tuple[str, str]] = []
    if sec.get("title"):
        segs.append((sec["title"] + ".", VOICE_MAP["HOST"]))
    if isinstance(sec.get("dialogue"), list):
        for idx, line in enumerate(sec["dialogue"]):
            sp = str(line.get("speaker") or ("W" if idx % 2 == 0 else "M")).upper()
            voice = VOICE_MAP.get(sp, VOICE_MAP["W"])
            segs.append((str(line.get("text") or ""), voice))
    elif sec.get("script"):
        segs.append((str(sec["script"]), VOICE_MAP["W"]))
    for q in sec.get("questions") or []:
        if q.get("question_audio_prompt"):
            segs.append((str(q["question_audio_prompt"]), VOICE_MAP["HOST"]))
    return segs


async def process_pack(pack_path: Path, out_dir: Path, base_rel: str) -> None:
    data = json.loads(pack_path.read_text(encoding="utf-8"))
    articles = data.get("articles") if isinstance(data.get("articles"), list) else [data]
    pack_id = data.get("id") or pack_path.stem

    for a_idx, art in enumerate(articles):
        listening = (art.get("questions") or {}).get("listening")
        if not isinstance(listening, dict):
            continue
        for s_idx, sec in enumerate(listening.get("sections") or []):
            segs = collect_section_segments(sec)
            if not segs:
                continue
            fname = f"{pack_id}_a{a_idx + 1}_s{s_idx + 1}.mp3"
            out_file = out_dir / fname
            print(f"Synthesizing {out_file} ({len(segs)} cues)...")
            await synth_segments(segs, out_file)
            sec["audio_url"] = f"{base_rel.rstrip('/')}/{fname}"

    pack_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Updated {pack_path}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate dual-voice listening MP3s for Cloudflare Pages")
    parser.add_argument("pack_json", type=Path, help="Path to pack JSON file")
    parser.add_argument("--out-dir", type=Path, default=Path("audio"), help="Directory to save MP3 files")
    parser.add_argument("--base-rel", default="audio", help="Relative audio_url prefix written into JSON")
    args = parser.parse_args()
    asyncio.run(process_pack(args.pack_json, args.out_dir, args.base_rel))


if __name__ == "__main__":
    main()
