import csv
import html
import io
import json
import re
import sqlite3
import tempfile
import zipfile
import hashlib
import uuid
from pathlib import Path
from pathlib import PurePosixPath
from datetime import datetime, timezone
from html.parser import HTMLParser
from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, Response, UploadFile
from fsrs import Card, Rating, Scheduler
from sqlalchemy import func
from sqlalchemy.orm import Session

from .database import get_db
from .models import Flashcard, FlashcardReview, Topic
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
MAX_APKG_SIZE = 50 * 1024 * 1024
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


def to_output(card: Flashcard, db: Session) -> FlashcardOut:
    topic = db.get(Topic, card.topic_id) if card.topic_id else None
    fsrs_card = Card.from_json(card.fsrs_data)
    review_count = (
        db.query(func.count(FlashcardReview.id))
        .filter(FlashcardReview.flashcard_id == card.id)
        .scalar()
    )
    return FlashcardOut(
        id=card.id,
        question=card.question,
        answer=card.answer,
        example=card.example,
        category=card.category,
        difficulty=card.difficulty or None,
        rarity=card.rarity or "common",
        stage=card.stage,
        topic_id=card.topic_id,
        topic_title=topic.title if topic else None,
        github_url=card.github_url,
        media_urls=json.loads(card.media_json or "[]"),
        next_due=fsrs_card.due,
        review_count=review_count or 0,
        created_at=datetime.fromisoformat(card.created_at),
    )


def validate_topic(topic_id: int | None, db: Session) -> None:
    if topic_id is not None and db.get(Topic, topic_id) is None:
        raise HTTPException(status_code=404, detail="Тема roadmap не найдена")



ANKI_COLUMNS = ["Front", "Back", "Tags", "Example", "Category", "Difficulty", "Rarity", "Stage", "Topic", "GitHub", "DevRoadmapID"]
VALID_DIFFICULTIES = set(RARITY_WEIGHTS)
VALID_RARITIES = set(RARITY_LEVELS)


def anki_html(value: str | None) -> str:
    return html.escape(value or "").replace("\r\n", "\n").replace("\r", "\n").replace("\n", "<br>")


class AnkiTextParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag in {"br", "p", "div", "li"}:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in {"p", "div", "li"}:
            self.parts.append("\n")

    def handle_data(self, data):
        self.parts.append(data)


def plain_anki_text(value: str) -> str:
    parser = AnkiTextParser()
    parser.feed(value or "")
    return "".join(parser.parts).replace("\r", "").strip()


def field_value(row: dict[str, str], *names: str) -> str:
    lowered = {str(key).strip().lower(): (value or "").strip() for key, value in row.items() if key}
    for name in names:
        if lowered.get(name.lower()):
            return lowered[name.lower()]
    return ""


def parse_anki_tags(value: str) -> dict[str, str]:
    metadata = {}
    for tag in (value or "").split():
        if "::" in tag:
            key, item = tag.split("::", 1)
            metadata[key.lower()] = item
    return metadata


@router.get("/export/anki")
def export_anki_cards(db: Session = Depends(get_db)):
    output = io.StringIO(newline="")
    output.write("#separator:Tab\n#html:true\n#notetype:Basic\n#deck:DevRoadmap\n#guid column:11\n")
    output.write("#columns:" + "\t".join(ANKI_COLUMNS) + "\n")
    output.write("#tags column:3\n")
    writer = csv.writer(output, delimiter="\t", quotechar='"', lineterminator="\n", quoting=csv.QUOTE_MINIMAL)
    cards = db.query(Flashcard).order_by(Flashcard.id.asc()).all()
    for card in cards:
        topic = db.get(Topic, card.topic_id) if card.topic_id else None
        tags = [
            "devroadmap",
            *([f"difficulty::{card.difficulty}"] if card.difficulty else []),
            f"rarity::{card.rarity or 'common'}",
        ]
        if card.stage:
            tags.append(f"stage::{card.stage.lower()}")
        writer.writerow([
            anki_html(card.question),
            anki_html(card.answer),
            " ".join(tags),
            anki_html(card.example),
            anki_html(card.category),
            card.difficulty or "",
            card.rarity or "common",
            card.stage or "",
            anki_html(topic.title if topic else ""),
            anki_html(card.github_url),
            card.external_id or "",
        ])
    filename = f"devroadmap-anki-{utc_now().date().isoformat()}.txt"
    return Response(
        content=output.getvalue(),
        media_type="text/plain; charset=utf-8",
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
        question = field_value(row, "Front", "Question", "Вопрос")
        answer = field_value(row, "Back", "Answer", "Ответ")
        if html_fields:
            question = plain_anki_text(question)
            answer = plain_anki_text(answer)
        if not question or not answer:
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
        example = field_value(row, "Example")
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


@router.get("/summary", response_model=FlashcardSummary)
def flashcard_summary(db: Session = Depends(get_db)):
    now = utc_now()
    today = now.date().isoformat()
    total = db.query(func.count(Flashcard.id)).scalar() or 0
    due = (
        db.query(func.count(Flashcard.id))
        .filter(Flashcard.next_due <= now.isoformat())
        .scalar()
        or 0
    )
    reviewed_today = (
        db.query(func.count(FlashcardReview.id))
        .filter(FlashcardReview.reviewed_at.startswith(today))
        .scalar()
        or 0
    )
    return FlashcardSummary(
        total=total,
        due=due,
        new=total - (db.query(func.count(func.distinct(FlashcardReview.flashcard_id))).scalar() or 0),
        reviewed_today=reviewed_today,
    )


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
    return [to_output(card, db) for card in cards]


@router.get("", response_model=list[FlashcardOut])
def list_flashcards(db: Session = Depends(get_db)):
    cards = db.query(Flashcard).order_by(Flashcard.created_at.desc()).all()
    return [to_output(card, db) for card in cards]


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
    db.commit()
    db.refresh(card)
    return to_output(card, db)
