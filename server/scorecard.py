"""Read a photo of a paper golf scorecard with a vision model.

Optional part of the home server. Two backends, picked by which key is in
~/.config/golf-swing-coach.env (set-api-key.sh adds either):
  * GEMINI_API_KEY: Google Gemini free tier (no cost, no card; Google may use
    free-tier requests to improve its products). Standard library only.
  * ANTHROPIC_API_KEY: Claude (paid per card). Needs the Anthropic SDK, which
    install-homepi.sh puts in ~/.local/share/golf-swing-coach/pylib.
The photo goes from the phone to the Pi and from the Pi to the model.
The key never leaves the Pi.
"""
import base64
import json
import os
import sys
from urllib.error import HTTPError
from urllib.request import Request, urlopen

MODEL = os.environ.get("GSC_SCORECARD_MODEL", "claude-opus-5-5")
PYLIB = os.path.expanduser(os.environ.get("GSC_PYLIB", "~/.local/share/golf-swing-coach/pylib"))
GEMINI_MODELS = [m for m in os.environ.get("GSC_GEMINI_MODELS", "gemini-3.8-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite").split(",") if m]
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/%s:generateContent"
MEDIA_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif"}


class NotSetUp(Exception):
    pass


class ReadError(Exception):
    pass


def _int_list(desc):
    return {"type": "array", "items": {"type": "integer"}, "description": desc}


SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["is_scorecard", "course", "date", "tees", "holes", "pars", "players", "unclear", "notes"],
    "properties": {
        "is_scorecard": {"type": "boolean", "description": "false if the photo is not a golf scorecard"},
        "course": {"type": "string", "description": "course name as printed, or empty"},
        "date": {"type": "string", "description": "date written on the card as YYYY-MM-DD, or empty"},
        "tees": {"type": "string", "description": "tee name or color used, if marked, else empty"},
        "holes": {"type": "integer", "description": "number of holes played: 9 or 18"},
        "pars": _int_list("par for each hole played, in hole order; 0 if not readable"),
        "players": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["name", "scores", "putts"],
                "properties": {
                    "name": {"type": "string", "description": "player name or initials as written, or empty"},
                    "scores": _int_list("strokes per hole in hole order; 0 if blank or unreadable"),
                    "putts": _int_list("putts per hole if a putts row is written for this player, else empty list"),
                },
            },
        },
        "unclear": {
            "type": "array",
            "description": "cells you were not sure about",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["player", "hole"],
                "properties": {
                    "player": {"type": "integer", "description": "index into players, or -1 for the par row"},
                    "hole": {"type": "integer", "description": "hole number, 1-based"},
                },
            },
        },
        "notes": {"type": "string", "description": "one short sentence about anything odd, or empty"},
    },
}

PROMPT = """This is a photo of a paper golf scorecard. Read it into the JSON format.

- The card may be rotated, folded, shaded or partly cut off. Hand-written numbers are common.
- Use the hole-by-hole cells. Ignore printed OUT / IN / TOTAL / HCP / yardage rows except to check your reading: if a written OUT or IN total disagrees with the holes you read, look again at those holes.
- Players are the rows with hand-written scores. List them top to bottom. Skip empty rows.
- If a hole was played but you cannot read the number, use 0 and add that cell to "unclear". Also add any cell where you had to guess between two numbers.
- Marks like circles (birdie) or squares (bogey) around a number are decoration; read the number inside.
- Only include a putts row if one is written for that player.
- "holes" is 9 if only nine holes have scores, otherwise 18; make pars and scores exactly that long.
"""


def _gemini(image, media_type):
    key = os.environ["GEMINI_API_KEY"]
    prompt = PROMPT + "\nReply with JSON only, matching this JSON schema:\n" + json.dumps(SCHEMA)
    body = {
        "contents": [{"parts": [
            {"inline_data": {"mime_type": media_type, "data": base64.standard_b64encode(image).decode("ascii")}},
            {"text": prompt},
        ]}],
        "generationConfig": {"responseMimeType": "application/json", "temperature": 0},
    }
    last = None
    for model in GEMINI_MODELS:
        req = Request(GEMINI_URL % model, data=json.dumps(body).encode(), method="POST",
                      headers={"Content-Type": "application/json", "x-goog-api-key": key})
        try:
            with urlopen(req, timeout=120) as r:
                out = json.loads(r.read())
        except HTTPError as e:
            detail = e.read()[:300].decode("utf-8", "replace")
            sys.stderr.write("gemini %s: HTTP %s %s\n" % (model, e.code, detail))
            last = e.code
            if e.code in (400, 401, 403) and b"API key" in detail.encode():
                raise ReadError("The Gemini API key on the home server was rejected. Run set-api-key.sh again.")
            continue  # 404 retired model, 429 quota: try the next one
        cands = out.get("candidates") or []
        parts = (cands[0].get("content") or {}).get("parts") if cands else None
        text = "".join(p.get("text", "") for p in parts or [])
        if text:
            return text
        last = "empty"
    if last == 429:
        raise ReadError("The free Gemini limit for today is used up. Try again tomorrow, or enter the scores by hand.")
    raise ReadError("Gemini couldn't read the card right now. You can enter the scores by hand.")


def _client():
    if not os.environ.get("ANTHROPIC_API_KEY"):
        raise NotSetUp("Scorecard reading isn't set up on the home server yet (no API key). You can enter the scores by hand.")
    if os.path.isdir(PYLIB) and PYLIB not in sys.path:
        sys.path.insert(0, PYLIB)
    try:
        import anthropic
    except ImportError:
        raise NotSetUp("Scorecard reading isn't set up on the home server yet (the Anthropic SDK is missing; re-run install-homepi.sh). You can enter the scores by hand.")
    return anthropic.Anthropic(timeout=120.0)


def read(image, media_type="image/jpeg"):
    if media_type not in MEDIA_TYPES:
        raise ReadError("Unsupported photo type %s. Use a JPEG or PNG photo." % media_type)
    if os.environ.get("GEMINI_API_KEY"):
        return _parse(_gemini(image, media_type))
    client = _client()
    resp = client.beta.messages.create(
        model=MODEL,
        max_tokens=16000,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        output_config={"effort": "medium", "format": {"type": "json_schema", "schema": SCHEMA}},
        messages=[{
            "role": "user",
            "content": [
                {"type": "image", "source": {"type": "base64", "media_type": media_type,
                                             "data": base64.standard_b64encode(image).decode("ascii")}},
                {"type": "text", "text": PROMPT},
            ],
        }],
    )
    if resp.stop_reason == "refusal":
        raise ReadError("The photo could not be read. You can enter the scores by hand.")
    if resp.stop_reason == "max_tokens":
        raise ReadError("Reading the card took too long. Try a closer photo of just the scorecard.")
    return _parse(next((b.text for b in resp.content if b.type == "text"), ""))


def _parse(text):
    text = text.strip()
    if text.startswith("```"):
        text = text.strip("`").split("\n", 1)[-1]
    try:
        data = json.loads(text)
    except ValueError:
        raise ReadError("The scorecard reading came back garbled. Try again, or enter the scores by hand.")
    if not data.get("is_scorecard"):
        raise ReadError("That photo doesn't look like a golf scorecard.")
    return clean(data)


def clean(data):
    """Make lengths consistent so the app can trust the shape."""
    n = 9 if data.get("holes") == 9 else 18

    def fit(xs, lo, hi):
        xs = [x if isinstance(x, int) and lo <= x <= hi else 0 for x in (xs or [])][:n]
        return xs + [0] * (n - len(xs))

    data["holes"] = n
    data["pars"] = fit(data.get("pars"), 3, 6)
    players = []
    for p in data.get("players") or []:
        putts = p.get("putts") or []
        players.append({"name": str(p.get("name") or "")[:40], "scores": fit(p.get("scores"), 1, 20),
                        "putts": fit(putts, 0, 9) if putts else []})
    data["players"] = players
    data["unclear"] = [u for u in data.get("unclear") or [] if 1 <= u.get("hole", 0) <= n]
    return data
