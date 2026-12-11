"""Unit tests that need no audio hardware, no model and no key (pytest; pipecat imported only where needed)."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from zalo_call import config  # noqa: E402
from zalo_call.logs import Log, mask, mask_key  # noqa: E402

FAKE_KEY = "sk-test0000fake1111key2222"


def test_mask_never_shows_the_key(tmp_path):
    assert mask_key(FAKE_KEY) == f"sk-***(len {len(FAKE_KEY)})"
    assert FAKE_KEY not in mask(f"calling with {FAKE_KEY} and Bearer abcdefgh12345678")
    log = Log(tmp_path / "x.log", secrets=["plainsecretvalue"])
    log("llm", "request", header=f"Authorization: Bearer {FAKE_KEY}", other="plainsecretvalue", nested={"k": FAKE_KEY})
    text = (tmp_path / "x.log").read_text()
    assert FAKE_KEY not in text and "plainsecretvalue" not in text
    line = json.loads(text)
    assert line["stage"] == "llm" and line["event"] == "request" and "ts" in line


def test_config_reads_env_file_and_public_hides_key(tmp_path):
    (tmp_path / ".env").write_text(f"# c\nDEEPSEEK_API_KEY={FAKE_KEY}\nZALO_TTS_VOICE=Linh\nZALO_AUTO_ANSWER=1\n")
    settings = config.load(tmp_path, environ={})
    assert settings.key_set and settings.deepseek_model == "deepseek-chat" and settings.deepseek_base_url == "https://api.deepseek.com"
    assert settings.auto_answer is True
    public = json.dumps(settings.public())
    assert FAKE_KEY not in public and '"deepseek_key_set": true' in public
    assert FAKE_KEY not in repr(settings)
    assert config.load(tmp_path / "missing", environ={}).key_set is False


def test_intro_says_it_is_an_ai():
    assert "trợ lý AI" in config.INTRO and "không phải người thật" in config.INTRO


def test_hallucination_filter():
    from zalo_call.pipeline import clean_transcript
    raw = " Alo, chào em, cho anh hỏi khách sạn còn phòng đôi cho tối thứ bảy này không?  Cảm ơn các bạn đã theo dõi và hãy subscribe cho kênh lalaschool Để không bỏ lỡ những video hấp dẫn "
    text, cut = clean_transcript(raw)
    assert cut and text == "Alo, chào em, cho anh hỏi khách sạn còn phòng đôi cho tối thứ bảy này không?"
    assert clean_transcript("Hẹn gặp lại các bạn trong video sau.") == ("", True)
    assert clean_transcript("Cho anh đặt phòng.") == ("Cho anh đặt phòng.", False)


def test_rms():
    from zalo_call.audio import resample_linear, rms_dbfs
    import numpy as np
    assert rms_dbfs(b"\x00\x00" * 100) == -120.0
    loud = (np.ones(1600) * 16384).astype(np.int16).tobytes()
    assert -7 < rms_dbfs(loud) < -5
    assert resample_linear(np.zeros(160, dtype=np.float32), 16000, 48000).size == 480


def test_trim_silence():
    import numpy as np
    from zalo_call.pipeline import RATE, trim_silence
    silence = np.zeros(RATE, dtype=np.int16)
    tone = (np.ones(RATE // 2) * 8000).astype(np.int16)
    out = np.frombuffer(trim_silence(np.concatenate([silence, tone, silence]).tobytes()), dtype=np.int16)
    assert abs(out.size - (RATE // 2 + 2 * int(RATE * 0.2))) <= 2
    assert trim_silence(silence.tobytes()) == b""


def test_clip_helpers():
    import numpy as np
    from zalo_call.clip import best_correlation, safe_name
    assert safe_name("../x y!.m4a") == "x-y.wav" and safe_name("") == "clip.wav"
    rng = np.random.default_rng(1)
    ref = rng.standard_normal(4000).astype(np.float32)
    got = np.concatenate([np.zeros(800, dtype=np.float32), ref * 0.5, np.zeros(400, dtype=np.float32)])
    corr = best_correlation(ref, got)
    assert corr["value"] > 0.99 and corr["lag_ms"] == 50
    assert best_correlation(ref, rng.standard_normal(6000).astype(np.float32))["value"] < 0.2


def test_audio_classification_ringtone_is_not_a_connected_call():
    from zalo_call.clip import classify_audio
    ring = [{"bundle": "com.vng.zalo.zalocall", "output_running": True, "input_running": False}]
    live = [{"bundle": "com.vng.zalo.zalocall", "output_running": True, "input_running": True}]
    voice_note = [{"bundle": "com.vng.zalo", "output_running": False, "input_running": True}]
    assert classify_audio(ring) == "ringing"
    assert classify_audio(live) == "connected"
    assert classify_audio(voice_note) == "idle"
    assert classify_audio([]) == "idle"
