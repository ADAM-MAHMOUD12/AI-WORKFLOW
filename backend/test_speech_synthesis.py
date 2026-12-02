from __future__ import annotations

import io
import unittest
import wave
from unittest.mock import patch

from main import SpeechSynthesisRequest, SpeechSynthesisSegment, synthesize_piper_segments_wav


class FakePiperVoice:
    def synthesize_wav(self, text: str, wav_file: wave.Wave_write) -> None:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(4)
        wav_file.writeframes(b"\x01\x00" * 4)


class SpeechSynthesisTests(unittest.TestCase):
    def test_accepts_legacy_text_and_segmented_synthesis_requests(self):
        legacy = SpeechSynthesisRequest(language="en", text="Hello there.")
        segmented = SpeechSynthesisRequest(
            language="ar",
            segments=[
                SpeechSynthesisSegment(text="مرحبا", pause_after_ms=650),
                SpeechSynthesisSegment(text="بكم"),
            ],
        )

        self.assertEqual(legacy.text, "Hello there.")
        self.assertEqual(segmented.segments[0].pause_after_ms, 650)

    def test_inserts_requested_silence_between_spoken_segments(self):
        segments = [
            SpeechSynthesisSegment(text="first", pause_after_ms=1000),
            SpeechSynthesisSegment(text="second"),
        ]
        with patch("main.load_piper_voice", return_value=FakePiperVoice()):
            result = synthesize_piper_segments_wav("en", segments)

        with wave.open(io.BytesIO(result), "rb") as audio:
            self.assertEqual(audio.getframerate(), 4)
            self.assertEqual(audio.getnframes(), 12)
            frames = audio.readframes(audio.getnframes())

        self.assertEqual(frames[:8], b"\x01\x00" * 4)
        self.assertEqual(frames[8:16], b"\x00" * 8)
        self.assertEqual(frames[16:], b"\x01\x00" * 4)

    def test_rejects_pause_durations_outside_bounds(self):
        with self.assertRaises(ValueError):
            SpeechSynthesisSegment(text="hello", pause_after_ms=5000)


if __name__ == "__main__":
    unittest.main()
