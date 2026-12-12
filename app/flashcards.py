import asyncio
import csv
import html
import io
import json
import os
import re
import sqlite3
import tempfile
import zipfile
import hashlib
import uuid
import threading
import time
import genanki
from pathlib import Path
from pathlib import PurePosixPath
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, Query, Request, Response, UploadFile
from fsrs import Card, Rating, Scheduler
from sqlalchemy import func
from sqlalchemy.orm import Session

from .database import SessionLocal, get_db
from .models import DailyNewCardUsage, Flashcard, FlashcardReview, FlashcardSession, Topic
from .schemas import (
    FlashcardCreate,
    FlashcardOut,
    FlashcardReviewIn,
    FlashcardSummary,
    FlashcardUpdate,
)

router = APIRouter(prefix="/api/flashcards", tags=["flashcards"])
ANKI_MEDIA_DIR = Path(__file__).resolve().parent.parent / "data" / "anki_media"
ANKI_MEDIA_DIR.mkdir(parents=True, exist_ok=True)
AUDIO_EXTENSIONS = {".mp3", ".ogg", ".oga", ".opus", ".wav", ".m4a", ".aac", ".flac"}
MAX_APKG_SIZE = 200 * 1024 * 1024
APKG_UPLOAD_CHUNK_SIZE = 5 * 1024 * 1024
APKG_UPLOAD_DIR = Path(__file__).resolve().parent.parent / "data" / "apkg_uploads"
APKG_UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
APKG_UPLOADS: dict[str, dict] = {}
APKG_UPLOAD_LOCK = threading.Lock()
APKG_MAX_ACTIVE_UPLOADS = 3
APKG_UPLOAD_TTL_SECONDS = 60 * 60
APKG_RESULT_TTL_SECONDS = 10 * 60


def cleanup_apkg_uploads(now: float | None = None) -> None:
    """Remove expired upload records and stale files left by interrupted requests."""
    current_time = time.time() if now is None else now
    with APKG_UPLOAD_LOCK:
        active_paths = set()
        for upload_id, upload in list(APKG_UPLOADS.items()):
            state = upload.get("state")
            timestamp = upload.get("updated_at", upload.get("created_at", current_time))
            ttl = APKG_UPLOAD_TTL_SECONDS if state == "uploading" else APKG_RESULT_TTL_SECONDS
            if state in {"queued", "processing"}:
                active_paths.add(upload.get("path"))
                continue
            if current_time - timestamp > ttl:
                upload.get("path", Path("/nonexistent")).unlink(missing_ok=True)
                APKG_UPLOADS.pop(upload_id, None)
            elif state == "uploading":
                active_paths.add(upload.get("path"))

        for path in APKG_UPLOAD_DIR.glob("*.upload"):
            if path not in active_paths:
                try:
                    if current_time - path.stat().st_mtime > APKG_UPLOAD_TTL_SECONDS:
                        path.unlink(missing_ok=True)
                except FileNotFoundError:
                    pass


cleanup_apkg_uploads()
MAX_MEDIA_TOTAL = 100 * 1024 * 1024
scheduler = Scheduler()
RARITY_WEIGHTS = {
    # Чем выше сложность, тем больше вес редких уровней.
    "very_easy": (75, 18, 5, 1.5, 0.5, 0),
    "easy":      (60, 22, 10, 5, 2, 1),
    "medium":    (45, 25, 15, 9, 5, 1),
    "hard":      (30, 24, 20, 13, 9, 4),
    "very_hard": (18, 20, 22, 18, 14, 8),
}
RARITY_LEVELS = ("common", "uncommon", "rare", "epic", "legendary", "mythic")
# Для карточек без оценки сложности используем усреднённый шанс по всем уровням.
NEUTRAL_RARITY_WEIGHTS = (45.6, 21.8, 14.4, 9.3, 6.1, 2.8)


def roll_rarity(difficulty: str | None) -> str:
    import random

    weights = RARITY_WEIGHTS.get(difficulty, NEUTRAL_RARITY_WEIGHTS)
    return random.choices(RARITY_LEVELS, weights=weights, k=1)[0]


RATINGS = {
    "again": Rating.Again,
    "good": Rating.Good,
    "easy": Rating.Easy,
}


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _to_output(card: Flashcard, topic: Topic | None, review_count: int) -> FlashcardOut:
    fsrs_card = Card.from_json(card.fsrs_data)
    media_data = json.loads(card.media_json or "[]")
    if isinstance(media_data, list):
        media_front_urls, media_back_urls = [], media_data
        question_is_html = answer_is_html = False
    else:
        media_front_urls = media_data.get("front", [])
        media_back_urls = media_data.get("back", [])
        question_is_html = bool(media_data.get("front_html"))
        answer_is_html = bool(media_data.get("back_html"))
    question, question_is_html = normalize_anki_content(card.question, question_is_html)
    answer, answer_is_html = normalize_anki_content(card.answer, answer_is_html)
    return FlashcardOut(
        id=card.id,
        question=question,
        answer=answer,
        example=card.example,
        category=card.category,
        difficulty=card.difficulty or None,
        rarity=card.rarity or "common",
        stage=card.stage,
        topic_id=card.topic_id,
        topic_title=topic.title if topic else None,
        github_url=card.github_url,
        media_front_urls=media_front_urls,
        media_back_urls=media_back_urls,
        question_is_html=question_is_html,
        answer_is_html=answer_is_html,
        next_due=fsrs_card.due,
        review_count=review_count or 0,
        created_at=datetime.fromisoformat(card.created_at),
    )


def to_output(card: Flashcard, db: Session) -> FlashcardOut:
    topic = db.get(Topic, card.topic_id) if card.topic_id else None
    review_count = (
        db.query(func.count(FlashcardReview.id))
        .filter(FlashcardReview.flashcard_id == card.id)
        .scalar()
    )
    return _to_output(card, topic, review_count or 0)


def to_output_many(cards: list[Flashcard], db: Session) -> list[FlashcardOut]:
    if not cards:
        return []

    topic_ids = {card.topic_id for card in cards if card.topic_id is not None}
    topics = (
        db.query(Topic)
        .filter(Topic.id.in_(topic_ids))
        .all()
        if topic_ids else []
    )
    topics_by_id = {topic.id: topic for topic in topics}

    card_ids = [card.id for card in cards]
    review_rows = (
        db.query(
            FlashcardReview.flashcard_id,
            func.count(FlashcardReview.id).label("review_count"),
        )
        .filter(FlashcardReview.flashcard_id.in_(card_ids))
        .group_by(FlashcardReview.flashcard_id)
        .all()
    )
    review_counts = {card_id: count for card_id, count in review_rows}

    return [
        _to_output(
            card,
            topics_by_id.get(card.topic_id),
            review_counts.get(card.id, 0),
        )
        for card in cards
    ]

def normalize_anki_breaks(value: str) -> str:
    """Remove all imported visual separators; spacing is controlled by our UI."""
    # Strip every HTML line break and horizontal rule, regardless of attributes or casing.
    value = re.sub(r"<\s*(?:br|hr)\b[^>]*?/?>", "", value, flags=re.IGNORECASE)
    # Remove empty semantic containers left behind by separator cleanup.
    empty_block = r"(?:p|div|section|article|li|blockquote|h[1-6])"
    previous = None
    while previous != value:
        previous = value
        value = re.sub(
            rf"<({empty_block})\b[^>]*>\s*</\1\s*>",
            "",
            value,
            flags=re.IGNORECASE,
        )
    return value

def normalize_anki_content(value: str, is_html: bool) -> tuple[str, bool]:
    looks_like_html = bool(re.search(r"(?:<|&lt;)\s*(?:img|p|div|span|br|b|strong|i|em|u|ul|ol|li|table|hr)\b", value or "", re.IGNORECASE))
    if not is_html and not looks_like_html:
        return value, False
    source = html.unescape(value or "") if looks_like_html else (value or "")
    parser = SafeAnkiHTML()
    parser.feed(source)
    return normalize_anki_breaks("".join(parser.parts)), True

def validate_topic(topic_id: int | None, db: Session) -> None:
    if topic_id is not None and db.get(Topic, topic_id) is None:
        raise HTTPException(status_code=404, detail="Тема roadmap не найдена")



VALID_DIFFICULTIES = set(RARITY_WEIGHTS)
VALID_RARITIES = set(RARITY_LEVELS)


class AnkiTextParser(HTMLParser):
    """Extract visible text without inventing whitespace from HTML layout tags."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.preserve_whitespace_depth = 0

    def handle_starttag(self, tag, attrs):
        if tag.lower() in {"pre", "code"}:
            self.preserve_whitespace_depth += 1

    def handle_endtag(self, tag):
        if tag.lower() in {"pre", "code"} and self.preserve_whitespace_depth:
            self.preserve_whitespace_depth -= 1

    def handle_data(self, data):
        # Pretty-printing whitespace between HTML elements is layout, not card text.
        # Inside code/pre it is meaningful and must remain byte-for-byte intact.
        if self.preserve_whitespace_depth or data.strip():
            self.parts.append(data)


def plain_anki_text(value: str) -> str:
    parser = AnkiTextParser()
    parser.feed(value or "")
    return "".join(parser.parts).replace("\r\n", "\n").replace("\r", "\n")


def field_value(row: dict[str, str], *names: str, preserve_whitespace: bool = False) -> str:
    lowered = {
        str(key).strip().lower(): (value or "") if preserve_whitespace else (value or "").strip()
        for key, value in row.items() if key
    }
    for name in names:
        value = lowered.get(name.lower(), "")
        if value.strip():
            return value
    return ""


def parse_anki_tags(value: str) -> dict[str, str]:
    metadata = {}
    for tag in (value or "").split():
        if "::" in tag:
            key, item = tag.split("::", 1)
            metadata[key.lower()] = item
    return metadata


ANKI_EXPORT_MODEL_ID = 1680000001
ANKI_EXPORT_DECK_ID = 1680000002


def _anki_export_media(url: str, media_files: dict[str, str], total_size: list[int]) -> str:
    from urllib.parse import urlparse

    media_path = urlparse(str(url or "")).path
    if not media_path.startswith("/anki-media/"):
        raise HTTPException(status_code=422, detail="Обнаружена неподдерживаемая ссылка на медиафайл карточки")
    filename = PurePosixPath(media_path).name
    if not filename or filename in {".", ".."}:
        raise HTTPException(status_code=422, detail="Некорректное имя медиафайла карточки")
    if filename not in media_files:
        root = ANKI_MEDIA_DIR.resolve()
        source = (root / filename).resolve()
        if source.parent != root or not source.is_file():
            raise HTTPException(
                status_code=409,
                detail=f"Не найден медиафайл карточки: {filename}. Экспорт остановлен, чтобы не создавать неполную колоду.",
            )
        total_size[0] += source.stat().st_size
        if total_size[0] > MAX_MEDIA_TOTAL:
            raise HTTPException(status_code=413, detail="Общий размер медиафайлов для экспорта превышает 100 МБ")
        media_files[filename] = str(source)
    return filename


def _anki_export_field(value: str | None) -> str:
    normalized, is_html = normalize_anki_content(value or "", False)
    if is_html:
        return normalized
    return html.escape(value or "").replace("\r\n", "\n").replace("\r", "\n").replace("\n", "<br>")


def _anki_export_images(value: str, media_files: dict[str, str], total_size: list[int]) -> str:
    def replace_image(match):
        tag = match.group(0)
        src_match = re.search(r"""\bsrc\s*=\s*(['"])(.*?)\1""", tag, flags=re.IGNORECASE)
        if not src_match:
            return ""
        filename = _anki_export_media(src_match.group(2), media_files, total_size)
        return tag[:src_match.start()] + f'src="{html.escape(filename, quote=True)}"' + tag[src_match.end():]

    return re.sub(r"<img\b[^>]*>", replace_image, value or "", flags=re.IGNORECASE)


def _anki_export_audio(urls: list[str], media_files: dict[str, str], total_size: list[int]) -> str:
    references = []
    for url in urls or []:
        filename = _anki_export_media(url, media_files, total_size)
        references.append(f"[sound:{filename}]")
    return " ".join(references)


def _anki_export_tag(value: str) -> str:
    return re.sub(r"[^\w:-]+", "_", str(value or "").strip(), flags=re.UNICODE).strip("_")


@router.get("/export/anki")
def export_anki_cards(db: Session = Depends(get_db)):
    cards = db.query(Flashcard).order_by(Flashcard.id.asc()).all()
    media_files: dict[str, str] = {}
    media_size = [0]
    notes = []

    model = genanki.Model(
        ANKI_EXPORT_MODEL_ID,
        "DevRoadmap Basic",
        fields=[
            {"name": "Question"},
            {"name": "Answer"},
            {"name": "Example"},
            {"name": "Category"},
            {"name": "Difficulty"},
            {"name": "Rarity"},
            {"name": "Stage"},
            {"name": "Topic"},
            {"name": "GitHub"},
            {"name": "DevRoadmapID"},
        ],
        templates=[{
            "name": "DevRoadmap Card",
            "qfmt": '<div class="dr-question">{{Question}}</div>',
            "afmt": '{{FrontSide}}<hr id="answer"><div class="dr-answer">{{Answer}}</div>{{#Example}}<div class="dr-example">{{Example}}</div>{{/Example}}',
        }],
        css="""
.card { font-family: Arial, sans-serif; font-size: 20px; line-height: 1.5; text-align: left; color: #202638; background: #fff; }
.dr-question, .dr-answer { overflow-wrap: anywhere; }
.dr-example { margin-top: 18px; padding-top: 12px; border-top: 1px solid #dfe3ec; color: #586174; font-size: .9em; }
img { max-width: 100%; height: auto; }
""",
    )

    for card in cards:
        try:
            media_data = json.loads(card.media_json or "[]")
        except (TypeError, ValueError):
            media_data = []
        if isinstance(media_data, list):
            front_audio, back_audio = [], media_data
        else:
            front_audio = media_data.get("front", []) or []
            back_audio = media_data.get("back", []) or []

        question = _anki_export_images(_anki_export_field(card.question), media_files, media_size)
        answer = _anki_export_images(_anki_export_field(card.answer), media_files, media_size)
        example = _anki_export_images(_anki_export_field(card.example), media_files, media_size)
        question += (" " if question and front_audio else "") + _anki_export_audio(front_audio, media_files, media_size)
        answer += (" " if answer and back_audio else "") + _anki_export_audio(back_audio, media_files, media_size)

        topic = db.get(Topic, card.topic_id) if card.topic_id else None
        tags = ["devroadmap"]
        for prefix, value in (
            ("difficulty", card.difficulty),
            ("rarity", card.rarity or "common"),
            ("stage", card.stage),
            ("category", card.category),
        ):
            tag_value = _anki_export_tag(value or "")
            if tag_value:
                tags.append(f"{prefix}::{tag_value}")

        notes.append(genanki.Note(
            model=model,
            fields=[
                question,
                answer,
                example,
                card.category or "",
                card.difficulty or "",
                card.rarity or "common",
                card.stage or "",
                topic.title if topic else "",
                card.github_url or "",
                card.external_id or str(card.id),
            ],
            tags=tags,
            guid=card.external_id or str(card.id),
        ))

    deck = genanki.Deck(ANKI_EXPORT_DECK_ID, "DevRoadmap")
    deck.notes.extend(notes)
    package = genanki.Package(deck)
    package.media_files = list(media_files.values())

    filename = f"devroadmap-anki-{utc_now().date().isoformat()}.apkg"
    with tempfile.TemporaryDirectory(prefix="devroadmap-apkg-") as temp_dir:
        output_path = Path(temp_dir) / filename
        package.write_to_file(str(output_path))
        payload = output_path.read_bytes()

    return Response(
        content=payload,
        media_type="application/octet-stream",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )

@router.post("/import/anki")
async def import_anki_cards(request: Request, db: Session = Depends(get_db)):
    raw = await request.body()
    if len(raw) > 10 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Файл слишком большой (максимум 10 МБ)")
    try:
        content = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise HTTPException(status_code=400, detail="Файл должен быть в кодировке UTF-8")

    columns = None
    html_fields = False
    data_lines = []
    reading_header = True
    for line in content.splitlines():
        if reading_header and line.startswith("#columns:"):
            columns = line[len("#columns:"):].split("\t")
        elif reading_header and line.startswith("#html:true"):
            html_fields = True
        elif reading_header and line.startswith("#"):
            continue
        else:
            reading_header = False
            data_lines.append(line)

    if not columns:
        columns = ["Front", "Back", "Tags"]
    reader = csv.DictReader(
        io.StringIO("\n".join(data_lines)),
        fieldnames=columns,
        delimiter="\t",
        quotechar='"',
    )

    created = updated = skipped = 0
    errors = []
    for row_number, row in enumerate(reader, start=1):
        if not any((value or "").strip() for value in row.values() if value):
            continue
        question = field_value(row, "Front", "Question", "Вопрос", preserve_whitespace=True)
        answer = field_value(row, "Back", "Answer", "Ответ", preserve_whitespace=True)
        if html_fields:
            question = plain_anki_text(question)
            answer = plain_anki_text(answer)
        if not question.strip() or not answer.strip():
            skipped += 1
            if len(errors) < 20:
                errors.append(f"Строка {row_number}: нужны непустые Front и Back")
            continue
        if len(question) > 500:
            skipped += 1
            if len(errors) < 20:
                errors.append(f"Строка {row_number}: вопрос длиннее 500 символов")
            continue

        tags = parse_anki_tags(field_value(row, "Tags"))
        difficulty = field_value(row, "Difficulty") or tags.get("difficulty", "")
        rarity = field_value(row, "Rarity") or tags.get("rarity", "")
        stage = field_value(row, "Stage") or tags.get("stage", "")
        stage = stage.title() if stage else ""
        if stage not in {"Junior", "Middle", "Senior"}:
            stage = ""
        if difficulty not in VALID_DIFFICULTIES:
            difficulty = None
        if rarity not in VALID_RARITIES:
            rarity = ""
        category = field_value(row, "Category") or "Общее"
        if html_fields:
            category = plain_anki_text(category)
        category = category[:80] or "Общее"
        example = field_value(row, "Example", preserve_whitespace=True)
        github_url = field_value(row, "GitHub", "GitHub URL")
        topic_title = field_value(row, "Topic")
        if html_fields:
            example = plain_anki_text(example)
            topic_title = plain_anki_text(topic_title)
            github_url = plain_anki_text(github_url)
        github_url = github_url[:500]

        external_id = field_value(row, "DevRoadmapID", "ExternalID")
        try:
            external_id = str(uuid.UUID(external_id)) if external_id else ""
        except (ValueError, AttributeError):
            external_id = ""

        existing = db.query(Flashcard).filter(Flashcard.external_id == external_id).first() if external_id else None
        if not external_id:
            duplicate = db.query(Flashcard).filter(
                Flashcard.question == question,
                Flashcard.answer == answer,
            ).first()
            if duplicate:
                skipped += 1
                continue
        topic = None
        if topic_title:
            topic_query = db.query(Topic).filter(Topic.title == topic_title)
            if stage:
                topic_query = topic_query.filter(Topic.stage == stage)
            topic = topic_query.first()

        if existing:
            existing.question = question
            existing.answer = answer
            existing.example = example
            existing.category = category
            existing.difficulty = difficulty or ""
            if rarity:
                existing.rarity = rarity
            if stage:
                existing.stage = stage
            existing.topic_id = topic.id if topic else None
            existing.github_url = github_url
            updated += 1
        else:
            now = utc_now()
            fsrs_card = Card()
            db.add(Flashcard(
                external_id=external_id or str(uuid.uuid4()),
                question=question,
                answer=answer,
                example=example,
                category=category,
                difficulty=difficulty or "",
                rarity=rarity or roll_rarity(difficulty),
                stage=stage or None,
                topic_id=topic.id if topic else None,
                github_url=github_url,
                fsrs_data=fsrs_card.to_json(),
                next_due=fsrs_card.due.isoformat(),
                created_at=now.isoformat(),
            ))
            created += 1
        db.flush()
    db.commit()
    return {"created": created, "updated": updated, "skipped": skipped, "errors": errors}





def read_protobuf_varint(data: bytes, offset: int) -> tuple[int, int]:
    value = shift = 0
    while offset < len(data):
        byte = data[offset]
        offset += 1
        value |= (byte & 0x7F) << shift
        if byte < 0x80:
            return value, offset
        shift += 7
        if shift > 63:
            break
    raise ValueError("Invalid protobuf varint")


def protobuf_wire_fields(data: bytes):
    offset = 0
    while offset < len(data):
        key, offset = read_protobuf_varint(data, offset)
        field_number, wire_type = key >> 3, key & 7
        if wire_type == 0:
            value, offset = read_protobuf_varint(data, offset)
        elif wire_type == 2:
            length, offset = read_protobuf_varint(data, offset)
            value = data[offset:offset + length]
            if len(value) != length:
                raise ValueError("Truncated protobuf field")
            offset += length
        elif wire_type == 1:
            value = data[offset:offset + 8]
            offset += 8
        elif wire_type == 5:
            value = data[offset:offset + 4]
            offset += 4
        else:
            raise ValueError("Unsupported protobuf wire type")
        yield field_number, wire_type, value


def parse_modern_media_map(data: bytes) -> dict[str, str]:
    import zstandard
    decoded = zstandard.ZstdDecompressor().decompress(data, max_output_size=20 * 1024 * 1024)
    result = {}
    for field_number, wire_type, entry_data in protobuf_wire_fields(decoded):
        if field_number != 1 or wire_type != 2:
            continue
        filename = ""
        for entry_field, entry_wire, value in protobuf_wire_fields(entry_data):
            if entry_field == 1 and entry_wire == 2:
                filename = value.decode("utf-8", errors="replace")
        if filename:
            result[str(len(result))] = filename
    return result


def decompress_anki_blob(data: bytes, limit: int = 200 * 1024 * 1024) -> bytes:
    import zstandard
    return zstandard.ZstdDecompressor().decompress(data, max_output_size=limit)


def save_apkg_audio(archive: zipfile.ZipFile, media_map: dict[str, str], field_html: str, modern: bool = False) -> list[str]:
    references = re.findall(r"\[sound:([^\]]+)\]", field_html or "", flags=re.IGNORECASE)
    urls = []
    for original_name in references:
        safe_name = PurePosixPath(original_name.replace("\\", "/")).name
        media_key = next((key for key, name in media_map.items() if name == safe_name), None)
        if media_key is None or Path(safe_name).suffix.lower() not in AUDIO_EXTENSIONS:
            continue
        try:
            payload = archive.read(media_key)
            if modern:
                payload = decompress_anki_blob(payload, limit=20 * 1024 * 1024)
        except Exception:
            continue
        if not payload or len(payload) > 20 * 1024 * 1024:
            continue
        extension = Path(safe_name).suffix.lower()
        stored_name = hashlib.sha256(payload).hexdigest() + extension
        destination = ANKI_MEDIA_DIR / stored_name
        if not destination.exists():
            destination.write_bytes(payload)
        urls.append("/anki-media/" + stored_name)
    return list(dict.fromkeys(urls))


IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif"}
ALLOWED_ANKI_TAGS = {
    "p", "div", "span", "br", "b", "strong", "i", "em", "u", "s",
    "ul", "ol", "li", "table", "thead", "tbody", "tr", "td", "th",
    "hr", "img", "sup", "sub", "blockquote", "small",
}


class SafeAnkiHTML(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.preserve_whitespace_depth = 0

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in {"pre", "code"}:
            self.preserve_whitespace_depth += 1
        if tag not in ALLOWED_ANKI_TAGS:
            return
        if tag == "img":
            values = dict(attrs)
            src = values.get("src", "")
            if not src.startswith("/anki-media/"):
                return
            alt = html.escape(values.get("alt", ""), quote=True)
            self.parts.append(f'<img src="{html.escape(src, quote=True)}" alt="{alt}" loading="lazy">')
        elif tag == "br" or tag == "hr":
            self.parts.append(f"<{tag}>")
        else:
            self.parts.append(f"<{tag}>")

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in {"pre", "code"} and self.preserve_whitespace_depth:
            self.preserve_whitespace_depth -= 1
        if tag in ALLOWED_ANKI_TAGS and tag not in {"br", "hr", "img"}:
            self.parts.append(f"</{tag}>")

    def handle_data(self, data):
        # Ignore indentation used only to format the HTML source itself.
        # Preserve all whitespace inside pre/code blocks and all actual text.
        if self.preserve_whitespace_depth or data.strip():
            self.parts.append(html.escape(data))


def save_apkg_images(
    archive: zipfile.ZipFile,
    media_map: dict[str, str],
    field_html: str,
    modern: bool = False,
    media_budget: list[int] | None = None,
) -> str:
    def replace_image(match):
        attrs = match.group(0)
        src_match = re.search(r"""\bsrc\s*=\s*(['"])(.*?)\1""", attrs, flags=re.IGNORECASE)
        if not src_match:
            return ""
        safe_name = PurePosixPath(src_match.group(2).replace("\\", "/")).name
        extension = Path(safe_name).suffix.lower()
        if extension not in IMAGE_EXTENSIONS:
            return ""
        media_key = next((key for key, name in media_map.items() if name == safe_name), None)
        if media_key is None:
            return ""
        try:
            payload = archive.read(media_key)
            if modern:
                payload = decompress_anki_blob(payload, limit=20 * 1024 * 1024)
        except Exception:
            return ""
        if not payload or len(payload) > 20 * 1024 * 1024:
            return ""
        if media_budget is not None:
            media_budget[0] += len(payload)
            if media_budget[0] > MAX_MEDIA_TOTAL:
                media_budget[0] -= len(payload)
                return ""
        stored_name = hashlib.sha256(payload).hexdigest() + extension
        destination = ANKI_MEDIA_DIR / stored_name
        if not destination.exists():
            destination.write_bytes(payload)
        alt_match = re.search(r"""\balt\s*=\s*(['"])(.*?)\1""", attrs, flags=re.IGNORECASE)
        alt = html.escape(alt_match.group(2) if alt_match else "", quote=True)
        return f'<img src="/anki-media/{stored_name}" alt="{alt}">'

    rewritten = re.sub(r"<img\b[^>]*>", replace_image, field_html or "", flags=re.IGNORECASE)
    rewritten = re.sub(r"\[sound:[^\]]+\]", "", rewritten, flags=re.IGNORECASE)
    parser = SafeAnkiHTML()
    parser.feed(rewritten)
    return normalize_anki_breaks("".join(parser.parts))


def render_anki_template(template: str, fields: dict[str, str], front_html: str = "") -> str:
    rendered = template or ""
    rendered = rendered.replace("{{FrontSide}}", front_html)
    # Anki inserts this separator on the back side; it is not part of the answer.
    rendered = re.sub(r'<hr\b(?=[^>]*\bid\s*=\s*["\']?answer["\']?)[^>]*\/?>', "", rendered, flags=re.IGNORECASE)
    # Поддерживаем стандартные Mustache-секции Anki для непустых полей.
    for name, value in fields.items():
        escaped_name = re.escape(name)
        rendered = re.sub(
            r"{{#\s*" + escaped_name + r"\s*}}(.*?){{/\s*" + escaped_name + r"\s*}}",
            lambda match: match.group(1) if value else "",
            rendered,
            flags=re.IGNORECASE | re.DOTALL,
        )
        rendered = re.sub(
            r"{{\^\s*" + escaped_name + r"\s*}}(.*?){{/\s*" + escaped_name + r"\s*}}",
            lambda match: "" if value else match.group(1),
            rendered,
            flags=re.IGNORECASE | re.DOTALL,
        )
    def replace_field(match):
        name = match.group(1).strip()
        if name.lower() == "frontside":
            return front_html
        if ":" in name:
            name = name.split(":", 1)[1].strip()
        return fields.get(name.lower(), "")
    rendered = re.sub(r"{{\s*([^{}]+?)\s*}}", replace_field, rendered)
    parser = SafeAnkiHTML()
    parser.feed(rendered)
    return normalize_anki_breaks("".join(parser.parts))


def run_apkg_import(upload_id: str) -> None:
    with APKG_UPLOAD_LOCK:
        upload = APKG_UPLOADS.get(upload_id)
        if not upload:
            return
        upload["state"] = "processing"
        upload["message"] = "Импортируем карточки, изображения и аудио…"
        upload["updated_at"] = time.time()
    try:
        with SessionLocal() as db, upload["path"].open("rb") as source:
            anki_file = UploadFile(file=source, filename=upload["filename"])
            result = asyncio.run(import_apkg(
                anki_file,
                db,
                progress_callback=lambda progress: upload.update(progress),
            ))
        upload["state"] = "completed"
        upload["result"] = result
        upload["message"] = "Импорт завершён"
    except HTTPException as error:
        upload["state"] = "failed"
        upload["message"] = str(error.detail)
    except Exception:
        upload["state"] = "failed"
        upload["message"] = "Не удалось импортировать архив. Проверь файл и журнал сервера."
    finally:
        upload["path"].unlink(missing_ok=True)
        upload["updated_at"] = time.time()


@router.post("/import/apkg/uploads")
def create_apkg_upload(filename: str, size: int):
    cleanup_apkg_uploads()
    if not filename.lower().endswith(".apkg"):
        raise HTTPException(status_code=400, detail="Выбери файл Anki с расширением .apkg")
    if size <= 0 or size > MAX_APKG_SIZE:
        raise HTTPException(status_code=413, detail="Размер APKG должен быть не более 200 МБ")
    with APKG_UPLOAD_LOCK:
        active_count = sum(
            upload.get("state") in {"uploading", "queued", "processing"}
            for upload in APKG_UPLOADS.values()
        )
        if active_count >= APKG_MAX_ACTIVE_UPLOADS:
            raise HTTPException(status_code=429, detail="Слишком много активных импортов. Попробуй позже.")
        upload_id = str(uuid.uuid4())
        path = APKG_UPLOAD_DIR / (upload_id + ".upload")
        path.touch()
        now = time.time()
        APKG_UPLOADS[upload_id] = {
            "path": path,
            "filename": Path(filename).name,
            "expected_size": size,
            "received_size": 0,
            "state": "uploading",
            "message": "Ожидаем загрузку архива",
            "created_at": now,
            "updated_at": now,
        }
    return {"upload_id": upload_id, "chunk_size": APKG_UPLOAD_CHUNK_SIZE}


@router.post("/import/apkg/uploads/{upload_id}/chunks")
async def append_apkg_upload_chunk(upload_id: str, request: Request):
    cleanup_apkg_uploads()
    chunk = await request.body()
    with APKG_UPLOAD_LOCK:
        upload = APKG_UPLOADS.get(upload_id)
        if not upload or upload["state"] != "uploading":
            raise HTTPException(status_code=404, detail="Загрузка не найдена или уже завершена")
        if not chunk or len(chunk) > APKG_UPLOAD_CHUNK_SIZE:
            raise HTTPException(status_code=400, detail="Некорректный размер части файла")
        if upload["received_size"] + len(chunk) > upload["expected_size"]:
            raise HTTPException(status_code=413, detail="Получено больше данных, чем размер исходного файла")
        with upload["path"].open("ab") as destination:
            destination.write(chunk)
        upload["received_size"] += len(chunk)
        upload["updated_at"] = time.time()
        return {"received_size": upload["received_size"], "expected_size": upload["expected_size"]}


@router.post("/import/apkg/uploads/{upload_id}/complete")
def complete_apkg_upload(upload_id: str, background_tasks: BackgroundTasks):
    cleanup_apkg_uploads()
    with APKG_UPLOAD_LOCK:
        upload = APKG_UPLOADS.get(upload_id)
        if not upload or upload["state"] != "uploading":
            raise HTTPException(status_code=404, detail="Загрузка не найдена или уже завершена")
        if upload["received_size"] != upload["expected_size"]:
            raise HTTPException(status_code=400, detail="Файл загружен не полностью")
        upload["state"] = "queued"
        upload["message"] = "Архив загружен. Подготавливаем импорт…"
        upload["updated_at"] = time.time()
    background_tasks.add_task(run_apkg_import, upload_id)
    return {"upload_id": upload_id, "state": "queued"}


@router.get("/import/apkg/uploads/{upload_id}")
def get_apkg_upload_status(upload_id: str):
    cleanup_apkg_uploads()
    with APKG_UPLOAD_LOCK:
        upload = APKG_UPLOADS.get(upload_id)
        if not upload:
            raise HTTPException(status_code=404, detail="Задача импорта не найдена")
        return {
            "state": upload["state"],
            "message": upload["message"],
            "received_size": upload["received_size"],
            "expected_size": upload["expected_size"],
            "processed": upload.get("processed", 0),
            "total": upload.get("total", 0),
            "created": upload.get("created", 0),
            "updated": upload.get("updated", 0),
            "skipped": upload.get("skipped", 0),
            "result": upload.get("result"),
        }


@router.post("/import/apkg")
async def import_apkg(file: UploadFile = File(...), db: Session = Depends(get_db), progress_callback=None):
    if not file.filename or not file.filename.lower().endswith(".apkg"):
        raise HTTPException(status_code=400, detail="Выбери файл Anki с расширением .apkg")
    raw = await file.read(MAX_APKG_SIZE + 1)
    if len(raw) > MAX_APKG_SIZE:
        raise HTTPException(status_code=413, detail="Пакет слишком большой (максимум 200 МБ)")
    try:
        archive = zipfile.ZipFile(io.BytesIO(raw))
    except zipfile.BadZipFile:
        raise HTTPException(status_code=400, detail="Файл не является корректным архивом APKG")

    if sum(info.file_size for info in archive.infolist()) > 200 * 1024 * 1024:
        archive.close()
        raise HTTPException(status_code=413, detail="Распакованный пакет слишком большой (максимум 200 МБ)")
    names = set(archive.namelist())
    database_name = next((name for name in ("collection.anki21b", "collection.anki21", "collection.anki2") if name in names), None)
    modern = database_name == "collection.anki21b"
    if database_name is None or "media" not in names:
        raise HTTPException(status_code=400, detail="В APKG не найдена база карточек или карта медиафайлов")

    try:
        if modern:
            media_map = parse_modern_media_map(archive.read("media"))
        else:
            media_map = json.loads(archive.read("media").decode("utf-8"))
    except Exception:
        archive.close()
        raise HTTPException(status_code=400, detail="Не удалось прочитать карту медиафайлов Anki. Проверь формат APKG и зависимости проекта.")
    if not isinstance(media_map, dict):
        raise HTTPException(status_code=400, detail="Некорректная карта медиафайлов Anki")

    temporary_path = None
    connection = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".anki2", delete=False) as temporary:
            database_bytes = archive.read(database_name)
            if modern:
                database_bytes = decompress_anki_blob(database_bytes)
            temporary.write(database_bytes)
            temporary_path = temporary.name
        connection = sqlite3.connect(temporary_path)
        connection.row_factory = sqlite3.Row
        table_names = {row["name"] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if "notes" not in table_names:
            raise HTTPException(status_code=400, detail="В базе Anki не найдена таблица заметок")
        models = {}
        if "col" in table_names:
            collection = connection.execute("SELECT models FROM col LIMIT 1").fetchone()
            models = json.loads(collection["models"] or "{}") if collection else {}
        note_columns = {row["name"] for row in connection.execute("PRAGMA table_info(notes)")}
        model_column = next((name for name in ("mid", "ntid", "model_id") if name in note_columns), None)
        if model_column is None:
            raise HTTPException(status_code=400, detail="Не удалось определить типы заметок в базе Anki")
        note_rows = connection.execute(f"SELECT id, guid, {model_column} AS mid, flds, tags FROM notes ORDER BY id").fetchall()
    except HTTPException:
        raise
    except (sqlite3.Error, KeyError, ValueError, zipfile.BadZipFile):
        raise HTTPException(status_code=400, detail="Не удалось прочитать базу карточек внутри APKG")
    finally:
        if connection is not None:
            connection.close()
        if temporary_path and os.path.exists(temporary_path):
            os.unlink(temporary_path)

    created = updated = skipped = 0
    errors = []
    imported_audio_urls = set()
    imported_image_urls = set()
    media_budget = [0]
    total_notes = len(note_rows)
    if progress_callback:
        progress_callback({
            "processed": 0,
            "total": total_notes,
            "created": 0,
            "updated": 0,
            "skipped": 0,
            "message": "Подготовили базу Anki. Обрабатываем карточки…",
        })
    try:
        for row_number, note in enumerate(note_rows, start=1):
            if progress_callback:
                progress_callback({
                    "processed": row_number - 1,
                    "total": total_notes,
                    "created": created,
                    "updated": updated,
                    "skipped": skipped,
                    "message": f"Обрабатываем карточки: {row_number - 1} из {total_notes}",
                })
            model = models.get(str(note["mid"]), {})
            if model.get("type") == 1:
                skipped += 1
                if len(errors) < 20:
                    errors.append(f"Заметка {row_number}: Cloze-типы пока не поддерживаются")
                continue

            field_defs = model.get("flds", [])
            values = note["flds"].split("\x1f")
            fields = {}
            for index, definition in enumerate(field_defs):
                name = str(definition.get("name", "")).strip()
                if name:
                    fields[name.lower()] = values[index] if index < len(values) else ""
            templates = model.get("tmpls", [])
            if templates:
                template = templates[0]
                question_template = template.get("qfmt", "")
                answer_template = template.get("afmt", "")
                if not question_template or not answer_template:
                    skipped += 1
                    continue
                safe_fields = {
                    name: save_apkg_images(archive, media_map, value, modern=modern, media_budget=media_budget)
                    for name, value in fields.items()
                }
                question = render_anki_template(question_template, safe_fields)
                answer = render_anki_template(answer_template, safe_fields)
                front_source = question_template
                back_source = answer_template
                front_audio = []
                back_audio = []
                for name, value in fields.items():
                    urls = save_apkg_audio(archive, media_map, value, modern=modern)
                    imported_audio_urls.update(urls)
                    if re.search(r"{{\s*" + re.escape(name) + r"\s*}}", front_source, re.IGNORECASE):
                        front_audio.extend(urls)
                    if re.search(r"{{\s*" + re.escape(name) + r"\s*}}", back_source, re.IGNORECASE):
                        back_audio.extend(urls)
            else:
                # Совместимость с необычными старыми пакетами без шаблонов.
                field_names = [str(item.get("name", "")).strip().lower() for item in field_defs]
                front_index = next((i for i, name in enumerate(field_names) if name in {"front", "question"}), 0)
                back_index = next((i for i, name in enumerate(field_names) if name in {"back", "answer"}), 1)
                if front_index >= len(values) or back_index >= len(values) or front_index == back_index:
                    skipped += 1
                    if len(errors) < 20:
                        errors.append(f"Заметка {row_number}: не удалось определить поля вопроса и ответа")
                    continue
                question = save_apkg_images(archive, media_map, values[front_index], modern=modern, media_budget=media_budget)
                answer = save_apkg_images(archive, media_map, values[back_index], modern=modern, media_budget=media_budget)
                front_audio = save_apkg_audio(archive, media_map, values[front_index], modern=modern)
                back_audio = save_apkg_audio(archive, media_map, values[back_index], modern=modern)

            if not plain_anki_text(question) and not re.search(r"<img\b", question, re.IGNORECASE) and not front_audio:
                skipped += 1
                continue
            if not plain_anki_text(answer) and not re.search(r"<img\b", answer, re.IGNORECASE) and not back_audio:
                skipped += 1
                continue
            question = question or "Прослушай аудио"
            answer = answer or "Аудио-ответ"
            audio_front = list(dict.fromkeys(front_audio))
            audio_back = list(dict.fromkeys(back_audio))
            imported_audio_urls.update(audio_front + audio_back)
            imported_image_urls.update(re.findall(r'src="(/anki-media/[^"]+)"', question + answer))
            media_data = {
                "front": audio_front,
                "back": audio_back,
                "front_html": True,
                "back_html": True,
            }
            tags = parse_anki_tags(note["tags"] or "")
            difficulty = tags.get("difficulty")
            if difficulty not in VALID_DIFFICULTIES:
                difficulty = None
            rarity = tags.get("rarity")
            if rarity not in VALID_RARITIES:
                rarity = None

            external_id = str(uuid.uuid5(uuid.NAMESPACE_URL, "anki-note:" + (note["guid"] or str(note["id"]))))
            existing = db.query(Flashcard).filter(Flashcard.external_id == external_id).first()
            if not existing:
                existing = db.query(Flashcard).filter(Flashcard.question == question, Flashcard.answer == answer).first()

            if existing:
                existing.question = question
                existing.answer = answer
                existing.media_json = json.dumps(media_data, ensure_ascii=False)
                if difficulty:
                    existing.difficulty = difficulty
                if rarity:
                    existing.rarity = rarity
                updated += 1
            else:
                now = utc_now()
                fsrs_card = Card()
                db.add(Flashcard(
                    external_id=external_id,
                    question=question,
                    answer=answer,
                    example="",
                    category="Anki",
                    difficulty=difficulty or "",
                    rarity=rarity or roll_rarity(difficulty),
                    github_url="",
                    media_json=json.dumps(media_data, ensure_ascii=False),
                    fsrs_data=fsrs_card.to_json(),
                    next_due=fsrs_card.due.isoformat(),
                    created_at=now.isoformat(),
                ))
                created += 1
            db.flush()
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        archive.close()

    result = {"created": created, "updated": updated, "skipped": skipped, "audio_files": len(imported_audio_urls), "image_files": len(imported_image_urls), "errors": errors}
    if progress_callback:
        progress_callback({
            "processed": total_notes,
            "total": total_notes,
            "created": created,
            "updated": updated,
            "skipped": skipped,
            "message": f"Обработано карточек: {total_notes} из {total_notes}",
        })
    return result


@router.get("/summary", response_model=FlashcardSummary)
def flashcard_summary(db: Session = Depends(get_db)):
    now = utc_now()
    now_iso = now.isoformat()
    today = now.date().isoformat()

    total = db.query(func.count(Flashcard.id)).scalar() or 0
    due = (
        db.query(func.count(Flashcard.id))
        .filter(Flashcard.next_due <= now_iso)
        .scalar()
        or 0
    )
    reviewed_today = (
        db.query(func.count(FlashcardReview.id))
        .filter(FlashcardReview.reviewed_at.startswith(today))
        .scalar()
        or 0
    )
    reviewed_cards = (
        db.query(func.count(func.distinct(FlashcardReview.flashcard_id))).scalar() or 0
    )

    # FSRS stability is measured in days. A card is considered memorized
    # after reaching 21 days of stability, unless it is already due.
    future_cards = (
        db.query(Flashcard.fsrs_data)
        .filter(Flashcard.next_due > now_iso)
        .all()
    )
    mastered = 0
    for (fsrs_data,) in future_cards:
        try:
            stability = float(json.loads(fsrs_data or "{}").get("stability") or 0)
        except (TypeError, ValueError, json.JSONDecodeError):
            stability = 0
        if stability >= 21:
            mastered += 1

    return FlashcardSummary(
        total=total,
        due=due,
        new=total - reviewed_cards,
        mastered=mastered,
        learning=max(0, total - due - mastered),
        reviewed_today=reviewed_today,
    )




SESSION_SIZE = 20
SESSION_TTL = timedelta(hours=1)
DAILY_NEW_CARD_LIMIT = 20


def _next_flashcard_due(db: Session, now: datetime) -> str | None:
    card = (
        db.query(Flashcard)
        .filter(Flashcard.next_due > now.isoformat())
        .order_by(Flashcard.next_due.asc(), Flashcard.id.asc())
        .first()
    )
    return card.next_due if card else None


def _local_date_value(local_date: str | None, now: datetime) -> str:
    if not local_date:
        return now.date().isoformat()
    try:
        return datetime.strptime(local_date, "%Y-%m-%d").date().isoformat()
    except ValueError:
        raise HTTPException(status_code=422, detail="Некорректная локальная дата")


def _next_local_midnight(local_date: str, utc_offset_minutes: int) -> str:
    day = datetime.strptime(local_date, "%Y-%m-%d").date()
    next_midnight_utc = datetime.combine(day + timedelta(days=1), datetime.min.time(), tzinfo=timezone.utc)
    return (next_midnight_utc - timedelta(minutes=utc_offset_minutes)).isoformat()


def _latest_review_ratings(db: Session) -> dict[int, str]:
    rows = (
        db.query(FlashcardReview.flashcard_id, FlashcardReview.rating, FlashcardReview.id)
        .order_by(FlashcardReview.id.desc())
        .all()
    )
    latest: dict[int, str] = {}
    for card_id, rating, _review_id in rows:
        latest.setdefault(card_id, rating)
    return latest


def _session_next_due(
    db: Session,
    card_ids: list[int],
    now: datetime,
) -> str:
    db.flush()
    ratings: dict[int, str] = {}
    for card_id, rating in db.query(
        FlashcardReview.flashcard_id, FlashcardReview.rating
    ).filter(FlashcardReview.flashcard_id.in_(card_ids))\
     .order_by(FlashcardReview.id.desc()).all():
        ratings.setdefault(card_id, rating)
    cards = db.query(Flashcard).filter(Flashcard.id.in_(card_ids)).all()
    due_by_id = {card.id: card.next_due for card in cards if card.next_due}
    again_due = [
        due_by_id[card_id] for card_id in card_ids
        if ratings.get(card_id) == "again" and card_id in due_by_id
    ]
    if again_due:
        # Забытые карточки определяют ожидание: ждём самую позднюю из них.
        return max(again_due)

    has_new_cards = db.query(Flashcard.id).filter(
        ~Flashcard.id.in_(db.query(FlashcardReview.flashcard_id).distinct())
    ).first() is not None
    # If new cards remain, let the session endpoint apply the user's local-day
    # quota before deciding whether to start now or wait for local midnight.
    if has_new_cards:
        return now.isoformat()

    successful_due = [
        due_by_id[card_id] for card_id in card_ids
        if ratings.get(card_id) in {"good", "easy"} and card_id in due_by_id
    ]
    if successful_due:
        return min(successful_due)
    return _next_flashcard_due(db, now) or now.isoformat()


@router.get("/session")
def get_flashcard_session(
    local_date: str | None = Query(default=None),
    utc_offset_minutes: int = Query(default=0, ge=-840, le=840),
    db: Session = Depends(get_db),
):
    """Return the persisted session, prioritizing forgotten, new, then successful cards."""
    now = utc_now()
    local_day = _local_date_value(local_date, now)
    session = db.get(FlashcardSession, 1)

    if session and not session.completed:
        try:
            started_at = datetime.fromisoformat(session.started_at)
            if started_at.tzinfo is None:
                started_at = started_at.replace(tzinfo=timezone.utc)
        except (TypeError, ValueError):
            started_at = now - SESSION_TTL

        if now >= started_at + SESSION_TTL:
            session.completed = True
            session.completed_at = now.isoformat()
            session.next_session_at = None
            db.commit()
        else:
            card_ids = json.loads(session.card_ids_json or "[]")
            completed_ids = set(json.loads(session.completed_ids_json or "[]"))
            remaining_ids = [card_id for card_id in card_ids if card_id not in completed_ids]
            cards_by_id = {
                card.id: card
                for card in db.query(Flashcard).filter(Flashcard.id.in_(remaining_ids)).all()
            } if remaining_ids else {}
            cards = [cards_by_id[card_id] for card_id in remaining_ids if card_id in cards_by_id]
            if cards:
                return {
                    "active": True,
                    "started_at": session.started_at,
                    "expires_at": (started_at + SESSION_TTL).isoformat(),
                    "next_session_at": None,
                    "remaining": len(cards),
                    "new_cards_today": (
                        db.get(DailyNewCardUsage, local_day).count
                        if db.get(DailyNewCardUsage, local_day) else 0
                    ),
                    "daily_new_limit": DAILY_NEW_CARD_LIMIT,
                    "cards": to_output_many(cards, db),
                }
            session.completed = True
            session.completed_at = now.isoformat()
            session.next_session_at = _session_next_due(
                db, card_ids, now
            )
            db.commit()

    if session and session.completed and session.card_ids_json:
        # Repair timers created by the previous version, which used the earliest
        # due date. If this session contains Again ratings, wait for the latest one.
        previous_card_ids = json.loads(session.card_ids_json or "[]")
        previous_ratings = _latest_review_ratings(db)
        if any(previous_ratings.get(card_id) == "again" for card_id in previous_card_ids):
            corrected_timer = _session_next_due(db, previous_card_ids, now)
            if corrected_timer != session.next_session_at:
                session.next_session_at = corrected_timer
                db.commit()

    if session and session.completed and session.next_session_at:
        try:
            next_session_at = datetime.fromisoformat(session.next_session_at)
            if next_session_at.tzinfo is None:
                next_session_at = next_session_at.replace(tzinfo=timezone.utc)
        except (TypeError, ValueError):
            next_session_at = now
        if now < next_session_at:
            usage = db.get(DailyNewCardUsage, local_day)
            return {
                "active": False,
                "started_at": session.started_at,
                "expires_at": None,
                "next_session_at": session.next_session_at,
                "remaining": 0,
                "new_cards_today": usage.count if usage else 0,
                "daily_new_limit": DAILY_NEW_CARD_LIMIT,
                "cards": [],
            }

    usage = db.get(DailyNewCardUsage, local_day)
    used_new_today = usage.count if usage else 0
    new_slots_today = max(0, DAILY_NEW_CARD_LIMIT - used_new_today)

    due_cards = (
        db.query(Flashcard)
        .filter(Flashcard.next_due <= now.isoformat())
        .order_by(Flashcard.next_due.asc(), Flashcard.id.asc())
        .all()
    )
    latest_ratings = _latest_review_ratings(db)
    forgotten = [card for card in due_cards if latest_ratings.get(card.id) == "again"]
    new_cards = [
        card for card in due_cards
        if card.id not in latest_ratings
    ][:new_slots_today]
    successful_good = [
        card for card in due_cards if latest_ratings.get(card.id) == "good"
    ]
    successful_easy = [
        card for card in due_cards if latest_ratings.get(card.id) == "easy"
    ]

    selected: list[Flashcard] = []
    selected_ids: set[int] = set()
    for group in (forgotten, successful_good, successful_easy, new_cards):
        for card in group:
            if len(selected) >= SESSION_SIZE:
                break
            if card.id not in selected_ids:
                selected.append(card)
                selected_ids.add(card.id)
        if len(selected) >= SESSION_SIZE:
            break

    if not selected:
        has_new_cards = db.query(Flashcard.id).filter(
            ~Flashcard.id.in_(db.query(FlashcardReview.flashcard_id).distinct())
        ).first() is not None
        if has_new_cards and used_new_today >= DAILY_NEW_CARD_LIMIT:
            next_due = _next_local_midnight(local_day, utc_offset_minutes)
            future_success = (
                db.query(Flashcard)
                .filter(Flashcard.next_due > now.isoformat())
                .order_by(Flashcard.next_due.asc(), Flashcard.id.asc())
                .all()
            )
            latest = _latest_review_ratings(db)
            success_due = [
                card.next_due for card in future_success
                if latest.get(card.id) in {"good", "easy"}
            ]
            if success_due:
                next_due = min(next_due, min(success_due))
        else:
            next_due = _next_flashcard_due(db, now)
        if session:
            session.next_session_at = next_due
            db.commit()
        return {
            "active": False,
            "started_at": None,
            "expires_at": None,
            "next_session_at": next_due,
            "remaining": 0,
            "new_cards_today": used_new_today,
            "daily_new_limit": DAILY_NEW_CARD_LIMIT,
            "cards": [],
        }

    selected_new_count = sum(card.id not in latest_ratings for card in selected)
    if selected_new_count:
        if usage is None:
            usage = DailyNewCardUsage(local_date=local_day, count=0)
            db.add(usage)
        usage.count += selected_new_count

    if session is None:
        session = FlashcardSession(
            id=1,
            started_at=now.isoformat(),
            card_ids_json=json.dumps([card.id for card in selected]),
            completed_ids_json="[]",
            completed=False,
            completed_at=None,
            next_session_at=None,
        )
        db.add(session)
    else:
        session.started_at = now.isoformat()
        session.card_ids_json = json.dumps([card.id for card in selected])
        session.completed_ids_json = "[]"
        session.completed = False
        session.completed_at = None
        session.next_session_at = None
    db.commit()
    return {
        "active": True,
        "started_at": session.started_at,
        "expires_at": (now + SESSION_TTL).isoformat(),
        "next_session_at": None,
        "remaining": len(selected),
        "new_cards_today": used_new_today + selected_new_count,
        "daily_new_limit": DAILY_NEW_CARD_LIMIT,
        "cards": to_output_many(selected, db),
    }

@router.get("/due", response_model=list[FlashcardOut])
def due_flashcards(
    limit: int = Query(default=20, ge=1, le=100),
    db: Session = Depends(get_db),
):
    now = utc_now().isoformat()
    cards = (
        db.query(Flashcard)
        .filter(Flashcard.next_due <= now)
        .order_by(Flashcard.next_due.asc(), Flashcard.id.asc())
        .limit(limit)
        .all()
    )
    return to_output_many(cards, db)


@router.get("", response_model=list[FlashcardOut])
def list_flashcards(db: Session = Depends(get_db)):
    cards = db.query(Flashcard).order_by(Flashcard.created_at.desc()).all()
    return to_output_many(cards, db)


@router.post("", response_model=FlashcardOut, status_code=201)
def create_flashcard(payload: FlashcardCreate, db: Session = Depends(get_db)):
    validate_topic(payload.topic_id, db)
    now = utc_now()
    fsrs_card = Card()
    card = Flashcard(
        question=payload.question.strip(),
        answer=payload.answer.strip(),
        example=payload.example.strip(),
        category=payload.category.strip(),
        difficulty=payload.difficulty or "",
        rarity=payload.rarity or roll_rarity(payload.difficulty),
        stage=payload.stage,
        topic_id=payload.topic_id,
        github_url=payload.github_url.strip(),
        fsrs_data=fsrs_card.to_json(),
        next_due=fsrs_card.due.isoformat(),
        created_at=now.isoformat(),
    )
    db.add(card)
    db.commit()
    db.refresh(card)
    return to_output(card, db)


@router.get("/{card_id}", response_model=FlashcardOut)
def get_flashcard(card_id: int, db: Session = Depends(get_db)):
    card = db.get(Flashcard, card_id)
    if card is None:
        raise HTTPException(status_code=404, detail="Карточка не найдена")
    return to_output(card, db)


@router.patch("/{card_id}", response_model=FlashcardOut)
def update_flashcard(
    card_id: int,
    payload: FlashcardUpdate,
    db: Session = Depends(get_db),
):
    card = db.get(Flashcard, card_id)
    if card is None:
        raise HTTPException(status_code=404, detail="Карточка не найдена")
    changes = payload.model_dump(exclude_unset=True)
    if "topic_id" in changes:
        validate_topic(changes["topic_id"], db)
    for key, value in changes.items():
        if key == "rarity" and value is None:
            continue
        if key == "difficulty" and value is None:
            value = ""
        setattr(card, key, value.strip() if isinstance(value, str) else value)
    db.commit()
    db.refresh(card)
    return to_output(card, db)



@router.delete("/all")
def delete_all_flashcards(db: Session = Depends(get_db)):
    deleted = db.query(Flashcard).count()
    db.query(FlashcardReview).delete(synchronize_session=False)
    db.query(Flashcard).delete(synchronize_session=False)
    db.commit()
    return {"deleted": deleted}

@router.delete("/{card_id}", status_code=204)
def delete_flashcard(card_id: int, db: Session = Depends(get_db)):
    card = db.get(Flashcard, card_id)
    if card is None:
        raise HTTPException(status_code=404, detail="Карточка не найдена")
    db.query(FlashcardReview).filter(
        FlashcardReview.flashcard_id == card.id
    ).delete(synchronize_session=False)
    db.delete(card)
    db.commit()
    return Response(status_code=204)


@router.post("/{card_id}/review", response_model=FlashcardOut)
def review_flashcard(
    card_id: int,
    payload: FlashcardReviewIn,
    db: Session = Depends(get_db),
):
    card = db.get(Flashcard, card_id)
    if card is None:
        raise HTTPException(status_code=404, detail="Карточка не найдена")

    now = utc_now()
    session = db.get(FlashcardSession, 1)
    if session and not session.completed:
        try:
            started_at = datetime.fromisoformat(session.started_at)
            if started_at.tzinfo is None:
                started_at = started_at.replace(tzinfo=timezone.utc)
        except (TypeError, ValueError):
            started_at = now - SESSION_TTL
        if now >= started_at + SESSION_TTL:
            session.completed = True
            session.completed_at = now.isoformat()
            session.next_session_at = None
            db.commit()
            raise HTTPException(status_code=409, detail="Учебная сессия истекла. Загружаем новую порцию карточек.")

    if payload.rating == "again":
        difficulty_order = ("very_easy", "easy", "medium", "hard", "very_hard")
        current_difficulty = card.difficulty if card.difficulty in difficulty_order else "very_easy"
        difficulty_index = difficulty_order.index(current_difficulty)
        next_difficulty = difficulty_order[min(difficulty_index + 1, len(difficulty_order) - 1)]
        card.difficulty = next_difficulty

        rolled_rarity = roll_rarity(next_difficulty)
        current_rarity = card.rarity if card.rarity in RARITY_LEVELS else "common"
        card.rarity = RARITY_LEVELS[max(RARITY_LEVELS.index(current_rarity), RARITY_LEVELS.index(rolled_rarity))]

    fsrs_card = Card.from_json(card.fsrs_data)
    updated_card, review_log = scheduler.review_card(
        fsrs_card,
        RATINGS[payload.rating],
        review_datetime=now,
    )
    card.fsrs_data = updated_card.to_json()
    card.next_due = updated_card.due.isoformat()
    db.add(
        FlashcardReview(
            flashcard_id=card.id,
            rating=payload.rating,
            reviewed_at=review_log.review_datetime.isoformat(),
            next_due=updated_card.due.isoformat(),
        )
    )

    if session and not session.completed:
        session_card_ids = json.loads(session.card_ids_json or "[]")
        if card.id in session_card_ids:
            # Every completed review gives the learner a fresh hour to continue.
            session.started_at = now.isoformat()
            completed_ids = set(json.loads(session.completed_ids_json or "[]"))
            completed_ids.add(card.id)
            session.completed_ids_json = json.dumps(sorted(completed_ids))
            if len(completed_ids.intersection(session_card_ids)) >= len(session_card_ids):
                session.completed = True
                session.completed_at = now.isoformat()
                session_cards = db.query(Flashcard).filter(Flashcard.id.in_(session_card_ids)).all()
                session.next_session_at = _session_next_due(
                    db,
                    session_card_ids,
                    now,
                )

    db.commit()
    db.refresh(card)
    return to_output(card, db)
