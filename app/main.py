from pathlib import Path
import json
import uuid
from fastapi import Depends, FastAPI, HTTPException
from sqlalchemy import inspect, text
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.orm import Session
from pydantic import BaseModel, Field, field_validator

from .database import Base, SessionLocal, engine, get_db
from . import models
from .flashcards import router as flashcards_router
from .models import Topic
from .schemas import TopicOut, TopicUpdate
from .seed import migrate_topic_identity, seed_topics

BASE_DIR = Path(__file__).resolve().parent
ANKI_MEDIA_DIR = BASE_DIR.parent / "data" / "anki_media"
ANKI_MEDIA_DIR.mkdir(parents=True, exist_ok=True)
Base.metadata.create_all(bind=engine)
flashcard_columns = {column["name"] for column in inspect(engine).get_columns("flashcards")}
with engine.begin() as connection:
    if "difficulty" not in flashcard_columns:
        connection.execute(text("ALTER TABLE flashcards ADD COLUMN difficulty VARCHAR(20) NOT NULL DEFAULT 'medium'"))
    if "rarity" not in flashcard_columns:
        connection.execute(text("ALTER TABLE flashcards ADD COLUMN rarity VARCHAR(20) NOT NULL DEFAULT 'common'"))
    if "external_id" not in flashcard_columns:
        connection.execute(text("ALTER TABLE flashcards ADD COLUMN external_id VARCHAR(36)"))
    if "media_json" not in flashcard_columns:
        connection.execute(text("ALTER TABLE flashcards ADD COLUMN media_json TEXT NOT NULL DEFAULT '[]'"))
    missing_external_ids = connection.execute(text("SELECT id FROM flashcards WHERE external_id IS NULL OR external_id = ''")).scalars().all()
    for card_id in missing_external_ids:
        connection.execute(text("UPDATE flashcards SET external_id = :external_id WHERE id = :card_id"), {"external_id": str(uuid.uuid4()), "card_id": card_id})
    connection.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_flashcards_external_id ON flashcards (external_id)"))
with SessionLocal() as db:
    migrate_topic_identity(db)
    seed_topics(db)

app = FastAPI(title="DevRoadmap API", version="0.2.0", description="Персональный backend roadmap с практикой на Mine3d")
app.mount("/static", StaticFiles(directory=BASE_DIR / "static"), name="static")
app.mount("/anki-media", StaticFiles(directory=ANKI_MEDIA_DIR), name="anki-media")
app.include_router(flashcards_router)


class SubjectCreate(BaseModel):
    title: str = Field(min_length=2, max_length=80)
    description: str = Field(default="", max_length=300)

    @field_validator("title")
    @classmethod
    def clean_title(cls, value: str) -> str:
        value = value.strip()
        if len(value) < 2:
            raise ValueError("Название должно содержать минимум 2 символа")
        return value

    @field_validator("description")
    @classmethod
    def clean_description(cls, value: str) -> str:
        return value.strip()


@app.get("/", include_in_schema=False)
def index():
    return FileResponse(BASE_DIR / "static" / "index.html")


@app.get("/api/health")
def health():
    return {"status": "ok", "service": "devroadmap"}


@app.get("/api/subjects")
def list_subjects():
    subjects_dir = BASE_DIR.parent / "data" / "subjects"
    subjects = []
    for curriculum_path in sorted(subjects_dir.glob("*.json")):
        if curriculum_path.name.startswith("_"):
            continue
        with curriculum_path.open("r", encoding="utf-8") as curriculum_file:
            curriculum = json.load(curriculum_file)
        subjects.append({
            "id": curriculum["id"],
            "title": curriculum["title"],
            "description": curriculum.get("description", ""),
            "version": curriculum.get("version", 1),
        })
    return subjects


@app.post("/api/subjects", status_code=201)
def create_subject(payload: SubjectCreate):
    subjects_dir = BASE_DIR.parent / "data" / "subjects"
    subjects_dir.mkdir(parents=True, exist_ok=True)

    existing_titles = set()
    for curriculum_path in subjects_dir.glob("*.json"):
        if curriculum_path.name.startswith("_"):
            continue
        try:
            with curriculum_path.open("r", encoding="utf-8") as curriculum_file:
                existing_titles.add(json.load(curriculum_file).get("title", "").casefold())
        except (OSError, json.JSONDecodeError):
            continue

    if payload.title.casefold() in existing_titles:
        raise HTTPException(status_code=409, detail="Область с таким названием уже существует")

    subject_id = f"subject-{uuid.uuid4().hex[:10]}"
    curriculum = {
        "id": subject_id,
        "title": payload.title,
        "description": payload.description,
        "version": 1,
        "stages": [],
    }
    curriculum_path = subjects_dir / f"{subject_id}.json"
    with curriculum_path.open("x", encoding="utf-8") as curriculum_file:
        json.dump(curriculum, curriculum_file, ensure_ascii=False, indent=2)
        curriculum_file.write("\n")

    return {
        "id": subject_id,
        "title": payload.title,
        "description": payload.description,
        "version": 1,
    }


@app.get("/api/topics", response_model=list[TopicOut])
def list_topics(subject_id: str = "backend", stage: str | None = None, db: Session = Depends(get_db)):
    query = db.query(Topic).filter(Topic.subject_id == subject_id)
    if stage:
        query = query.filter(Topic.stage == stage)
    return query.order_by(Topic.stage, Topic.order, Topic.id).all()


@app.get("/api/topics/{topic_id}", response_model=TopicOut)
def get_topic(topic_id: int, db: Session = Depends(get_db)):
    topic = db.get(Topic, topic_id)
    if not topic:
        raise HTTPException(status_code=404, detail="Тема не найдена")
    return topic


@app.patch("/api/topics/{topic_id}", response_model=TopicOut)
def update_topic(topic_id: int, payload: TopicUpdate, db: Session = Depends(get_db)):
    topic = db.get(Topic, topic_id)
    if not topic:
        raise HTTPException(status_code=404, detail="Тема не найдена")
    for key, value in payload.model_dump(exclude_unset=True).items():
        setattr(topic, key, value)
    db.commit()
    db.refresh(topic)
    return topic


@app.get("/api/progress")
def progress(subject_id: str = "backend", db: Session = Depends(get_db)):
    topics = db.query(Topic).filter(Topic.subject_id == subject_id).all()
    total = len(topics)
    verified = sum(t.status == "verified" for t in topics)
    active = sum(t.status in ("learning", "practice") for t in topics)
    stages = {}
    for stage in ("Junior", "Middle", "Senior"):
        items = [t for t in topics if t.stage == stage]
        stages[stage] = {
            "total": len(items),
            "verified": sum(t.status == "verified" for t in items),
            "active": sum(t.status in ("learning", "practice") for t in items),
        }
    return {
        "total": total,
        "verified": verified,
        "active": active,
        "percent": round(verified / total * 100) if total else 0,
        "stages": stages,
    }
