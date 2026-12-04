from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Query, Response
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


def roll_rarity(difficulty: str) -> str:
    import random

    weights = RARITY_WEIGHTS.get(difficulty, RARITY_WEIGHTS["medium"])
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
        difficulty=card.difficulty or "medium",
        rarity=card.rarity or "common",
        stage=card.stage,
        topic_id=card.topic_id,
        topic_title=topic.title if topic else None,
        github_url=card.github_url,
        next_due=fsrs_card.due,
        review_count=review_count or 0,
        created_at=datetime.fromisoformat(card.created_at),
    )


def validate_topic(topic_id: int | None, db: Session) -> None:
    if topic_id is not None and db.get(Topic, topic_id) is None:
        raise HTTPException(status_code=404, detail="Тема roadmap не найдена")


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
        difficulty=payload.difficulty,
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
