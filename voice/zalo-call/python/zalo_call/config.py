"""Settings from <home>/.env (gitignored, chmod 600) and the environment. The key is only ever held in memory."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

INTRO = ("Xin chào, em là trợ lý AI tự động của anh Tiến, không phải người thật. "
         "Cuộc gọi này đang được trợ lý AI trả lời để thử nghiệm. Anh chị cần em giúp gì ạ?")
SYSTEM_PROMPT = (
    "Bạn là trợ lý AI trả lời điện thoại Zalo thay anh Tiến, trong một bản thử nghiệm. Luôn nói rõ mình là trợ lý AI nếu được hỏi. "
    "Trả lời bằng tiếng Việt, ngắn gọn (1–2 câu), lịch sự, xưng em. Không hứa hẹn, không cam kết tiền bạc hay lịch hẹn thay anh Tiến; "
    "không hỏi mật khẩu, mã OTP hay số thẻ. Nếu việc quan trọng, ghi nhận lời nhắn và nói anh Tiến sẽ gọi lại."
)


def read_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


@dataclass
class Settings:
    home: Path
    deepseek_api_key: str = field(repr=False, default="")
    deepseek_base_url: str = "https://api.deepseek.com"
    deepseek_model: str = "deepseek-chat"
    stt_model: str = "mlx-community/whisper-large-v3-turbo"
    tts_voice: str = "Linh"
    tts_rate: int = 185
    output_device: str = "BlackHole 2ch"
    auto_answer: bool = False
    intro: str = INTRO
    system_prompt: str = SYSTEM_PROMPT

    @property
    def key_set(self) -> bool:
        return bool(self.deepseek_api_key)

    def public(self) -> dict:
        """What may be logged or shown: never the key, only whether one is set."""
        return {"deepseek_key_set": self.key_set, "deepseek_base_url": self.deepseek_base_url, "deepseek_model": self.deepseek_model,
                "stt_model": self.stt_model, "tts_voice": self.tts_voice, "tts_rate": self.tts_rate, "output_device": self.output_device,
                "auto_answer": self.auto_answer, "home": str(self.home)}


def load(home: Path, environ: dict[str, str] | None = None) -> Settings:
    env = {**read_env_file(home / ".env"), **(environ if environ is not None else os.environ)}
    flag = lambda name: env.get(name, "").strip().lower() in ("1", "true", "yes", "on")
    return Settings(
        home=home,
        deepseek_api_key=env.get("DEEPSEEK_API_KEY", ""),
        deepseek_base_url=env.get("DEEPSEEK_BASE_URL", "https://api.deepseek.com"),
        deepseek_model=env.get("DEEPSEEK_MODEL", "deepseek-chat"),
        stt_model=env.get("ZALO_STT_MODEL", "mlx-community/whisper-large-v3-turbo"),
        tts_voice=env.get("ZALO_TTS_VOICE", "Linh"),
        tts_rate=int(env.get("ZALO_TTS_RATE", "185") or 185),
        output_device=env.get("ZALO_OUTPUT_DEVICE", "BlackHole 2ch"),
        auto_answer=flag("ZALO_AUTO_ANSWER"),
    )
