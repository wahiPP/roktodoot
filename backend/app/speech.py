"""Read-aloud audio from the server, for browsers without a voice for the language.

Chrome on Windows/macOS usually has no Bangla voice, so the assistant's Bangla replies
would be silent. Edge TTS (Microsoft neural voices) synthesizes natural Bangla and English
audio in ~1-2 seconds, with Gemini TTS as fallback. Recent results are cached in memory.
"""

import hashlib
import io
import logging
import wave
from collections import OrderedDict

from .config import get_settings

log = logging.getLogger("roktodoot.speech")

EDGE_VOICES = {
    "bn": ["bn-BD-NabanitaNeural", "bn-BD-PradeepNeural"],
    "en": ["en-US-JennyNeural", "en-US-AriaNeural"],
}
FALLBACK_MODELS = ["gemini-2.5-flash-preview-tts", "gemini-2.5-flash-tts", "gemini-3.1-flash-tts-preview"]
_working: str | None = None
_cache: OrderedDict[str, tuple[bytes, str]] = OrderedDict()
_CACHE_SIZE = 64


class SpeechUnavailable(Exception):
    """No voice engine answered, or speech is disabled in tests."""


def _wav(pcm: bytes, rate: int = 24000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)  # 16-bit
        w.setframerate(rate)
        w.writeframes(pcm)
    return buf.getvalue()


async def _edge_tts(text: str, lang: str) -> bytes:
    import edge_tts

    clean = " ".join(text.split())
    last: Exception | None = None
    for voice in EDGE_VOICES.get(lang, EDGE_VOICES["en"]):
        try:
            comm = edge_tts.Communicate(clean, voice)
            chunks: list[bytes] = []
            async for chunk in comm.stream():
                if chunk.get("type") == "audio":
                    chunks.append(chunk["data"])
            audio = b"".join(chunks)
            if audio:
                return audio
        except Exception as e:
            last = e
            log.info("edge-tts (%s) failed: %s", voice, e)
    raise RuntimeError(str(last) if last else "edge-tts returned empty audio")


def _gemini_tts(text: str, lang: str, api_key: str, default_model: str) -> bytes:
    global _working
    from google import genai
    from google.genai import types

    client = genai.Client(api_key=api_key)
    how = (
        "Read this aloud in Bangla (Bangladesh), warmly and clearly, at a calm pace:\n"
        if lang == "bn"
        else "Read this aloud in English, warmly and clearly, at a calm pace:\n"
    )
    config = types.GenerateContentConfig(
        response_modalities=["AUDIO"],
        speech_config=types.SpeechConfig(
            voice_config=types.VoiceConfig(prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name="Kore"))
        ),
    )
    models = [m for m in dict.fromkeys([_working, default_model, *FALLBACK_MODELS]) if m]
    last: Exception | None = None
    for model in models:
        try:
            resp = client.models.generate_content(model=model, contents=how + text, config=config)
            part = resp.candidates[0].content.parts[0]
            data = part.inline_data.data
            rate = 24000
            mime = part.inline_data.mime_type or ""
            if "rate=" in mime:
                rate = int(mime.split("rate=")[1].split(";")[0])
            audio = _wav(data, rate)
            _working = model
            return audio
        except Exception as e:
            last = e
            log.info("TTS with %s failed: %s", model, e)
    raise SpeechUnavailable(str(last))


async def synthesize(text: str, lang: str) -> tuple[bytes, str]:
    """Return `(audio_bytes, media_type)` for `text` read in `lang` ("bn" or "en")."""
    s = get_settings()
    if s.env == "test":
        raise SpeechUnavailable("disabled in test")

    key = hashlib.sha1(f"{lang}:{text}".encode()).hexdigest()
    if key in _cache:
        _cache.move_to_end(key)
        return _cache[key]

    result: tuple[bytes, str] | None = None
    try:
        audio = await _edge_tts(text, lang)
        result = (audio, "audio/mpeg")
    except Exception as e:
        log.info("edge-tts failed (%s), falling back to Gemini TTS", e)
        if not s.gemini_api_key:
            raise SpeechUnavailable(str(e)) from e
        audio = _gemini_tts(text, lang, s.gemini_api_key, s.gemini_tts_model)
        result = (audio, "audio/wav")

    _cache[key] = result
    if len(_cache) > _CACHE_SIZE:
        _cache.popitem(last=False)
    return result
