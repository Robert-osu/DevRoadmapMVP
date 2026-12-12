from contextlib import asynccontextmanager
import json
import logging
from pathlib import Path
import uuid
from fastapi import Depends, FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.orm import Session
from pydantic import BaseModel, Field, field_validator

from .database import get_db
from .flashcards import router as flashcards_router
from .models import Topic
from .schemas import TopicOut, TopicUpdate
from .startup import initialize_database

BASE_DIR = Path(__file__).resolve().parent
ANKI_MEDIA_DIR = BASE_DIR.parent / "data" / "anki_media"
ANKI_MEDIA_DIR.mkdir(parents=True, exist_ok=True)


@asynccontextmanager
async def lifespan(app: FastAPI):
    initialize_database()
    yield


app = FastAPI(
    title="DevRoadmap API",
    version="0.2.0",
    description="Персональный backend roadmap с практикой на Mine3d",
    lifespan=lifespan,
)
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


logger = logging.getLogger(__name__)


@app.get("/api/subjects")
def list_subjects():
    subjects_dir = BASE_DIR.parent / "data" / "subjects"
    subjects = []
    for curriculum_path in sorted(subjects_dir.glob("*.json")):
        if curriculum_path.name.startswith("_"):
            continue

        try:
            with curriculum_path.open("r", encoding="utf-8") as curriculum_file:
                curriculum = json.load(curriculum_file)
        except json.JSONDecodeError as error:
            logger.exception("Некорректный JSON в файле предмета %s", curriculum_path.name)
            raise HTTPException(
                status_code=500,
                detail=(
                    f"Файл предмета '{curriculum_path.name}' содержит некорректный JSON "
                    f"(строка {error.lineno}, столбец {error.colno})."
                ),
            ) from error
        except (OSError, UnicodeDecodeError) as error:
            logger.exception("Не удалось прочитать файл предмета %s", curriculum_path.name)
            raise HTTPException(
                status_code=500,
                detail=f"Не удалось прочитать файл предмета '{curriculum_path.name}'.",
            ) from error

        if not isinstance(curriculum, dict):
            logger.error("Корень JSON предмета %s должен быть объектом", curriculum_path.name)
            raise HTTPException(
                status_code=500,
                detail=f"Файл предмета '{curriculum_path.name}' должен содержать JSON-объект.",
            )

        if any(
            not isinstance(curriculum.get(field), str) or not curriculum[field].strip()
            for field in ("id", "title")
        ):
            logger.error("В файле предмета %s отсутствует корректное поле id или title", curriculum_path.name)
            raise HTTPException(
                status_code=500,
                detail=f"В файле предмета '{curriculum_path.name}' отсутствует корректное поле id или title.",
            )

        subjects.append({
            "id": curriculum["id"],
            "title": curriculum["title"],
            "description": curriculum.get("description", ""),
            "version": curriculum.get("version", 1),
            "stages": [
                {"id": stage.get("id"), "title": stage.get("title", stage.get("id")), "order": stage.get("order", index)}
                for index, stage in enumerate(curriculum.get("stages", []))
            ],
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
    subjects_dir = BASE_DIR.parent / "data" / "subjects"
    curriculum = {"stages": []}
    for curriculum_path in subjects_dir.glob("*.json"):
        if curriculum_path.name.startswith("_"):
            continue
        candidate = json.loads(curriculum_path.read_text(encoding="utf-8"))
        if candidate.get("id") == subject_id:
            curriculum = candidate
            break
    stages = {}
    for stage_data in sorted(curriculum.get("stages", []), key=lambda item: item.get("order", 0)):
        stage_id = stage_data["id"]
        items = [topic for topic in topics if topic.stage == stage_id]
        stages[stage_id] = {
            "title": stage_data.get("title", stage_id),
            "order": stage_data.get("order", 0),
            "total": len(items),
            "verified": sum(topic.status == "verified" for topic in items),
            "active": sum(topic.status in ("learning", "practice") for topic in items),
        }
    return {
        "total": total,
        "verified": verified,
        "active": active,
        "percent": round(verified / total * 100) if total else 0,
        "stages": stages,
    }
