"""Chat endpoint: one message in, the Chat Agent's reply (and anything it did) out."""

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..agents import chat as agent
from ..auth import get_current_user
from ..db import get_db, utcnow
from ..models import User
from ..speech import SpeechUnavailable, synthesize

router = APIRouter(prefix="/chat", tags=["chat"])


class Turn(BaseModel):
    role: Literal["user", "bot"]
    text: str = Field(max_length=1200)


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=1000)
    lang: Literal["en", "bn"] = "en"  # the app's language switch
    # The language of the conversation so far (the last reply). A message that shows no
    # language of its own ("01712345678", "O+") is answered in this one.
    reply_lang: Literal["en", "bn"] | None = None
    state: dict = Field(default_factory=dict)
    history: list[Turn] = Field(default_factory=list, max_length=12)
    # The browser's location, sent only when the person allowed it.
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)
    # What is on screen, and whether the browser can carry out website steps for the person.
    page: agent.PageInfo | None = None
    can_act: bool = False
    # How much the assistant does by itself: auto, ask (first), guide (you do it), manual (just talk).
    mode: Literal["auto", "ask", "guide", "manual"] = "ask"
    # Reply language: "match" the person's language, or always "bn" / "en" (Settings › Assistant).
    reply_in: Literal["match", "bn", "en"] = "match"


@router.post("", response_model=agent.Reply)
def chat(body: ChatIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> agent.Reply:
    if body.reply_in in ("bn", "en"):
        lang, sure = body.reply_in, True
    else:
        lang, sure = agent.detect_lang(body.message, body.reply_lang or body.lang)
    ctx = agent.ChatContext(
        db,
        user,
        utcnow(),
        lang,
        body.lat,
        body.lng,
        lang_sure=sure,
        ui_lang=body.lang,
        page=body.page,
        can_act=body.can_act,
        mode=body.mode,
    )
    context = "\n".join(f"{t.role}: {t.text}" for t in body.history[-6:])
    reply = agent.handle(ctx, body.message.strip(), body.state, context)
    db.commit()
    return reply


class SpeakIn(BaseModel):
    text: str = Field(min_length=1, max_length=1500)
    lang: Literal["en", "bn"] = "bn"


@router.post("/speak", responses={200: {"content": {"audio/mpeg": {}, "audio/wav": {}}}})
async def speak(body: SpeakIn, user: User = Depends(get_current_user)) -> Response:
    """The reply as audio, for browsers that have no voice for the language (often Bangla)."""
    try:
        audio, media_type = await synthesize(body.text.strip(), body.lang)
    except SpeechUnavailable as e:
        raise HTTPException(503, "Read-aloud voice is not available on this server") from e
    return Response(audio, media_type=media_type, headers={"Cache-Control": "private, max-age=86400"})
