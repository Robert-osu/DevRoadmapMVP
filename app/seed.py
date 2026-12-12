import json
from pathlib import Path

from sqlalchemy import inspect, text
from sqlalchemy.orm import Session

from .models import Topic


CURRICULUM_PATH = (
    Path(__file__).resolve().parent.parent
    / "data"
    / "subjects"
    / "backend.json"
)

STAGE_NAMES = {
    "junior": "Junior",
    "middle": "Middle",
    "senior": "Senior",
}


def load_curriculum(path: Path = CURRICULUM_PATH) -> dict:
    with path.open("r", encoding="utf-8") as curriculum_file:
        return json.load(curriculum_file)


def migrate_topic_identity(db: Session) -> None:
    """Add stable subject/topic keys and backfill existing topic rows safely."""
    columns = {column["name"] for column in inspect(db.bind).get_columns("topics")}

    if "subject_id" not in columns:
        db.execute(text(
            "ALTER TABLE topics ADD COLUMN subject_id VARCHAR(80) NOT NULL DEFAULT 'backend'"
        ))
    if "topic_key" not in columns:
        db.execute(text(
            "ALTER TABLE topics ADD COLUMN topic_key VARCHAR(120) NOT NULL DEFAULT ''"
        ))

    curriculum = load_curriculum()
    topic_keys = {}
    for stage_data in curriculum["stages"]:
        stage_name = STAGE_NAMES.get(stage_data["id"])
        if stage_name is None:
            raise ValueError(f"Неизвестный этап обучения: {stage_data['id']}")
        for topic_data in stage_data["topics"]:
            lookup = (stage_name, topic_data["category"], topic_data["title"])
            topic_keys[lookup] = topic_data["id"]

    rows = db.execute(text(
        "SELECT id, stage, category, title, topic_key FROM topics"
    )).mappings().all()

    for row in rows:
        if row["topic_key"]:
            continue
        lookup = (row["stage"], row["category"], row["title"])
        topic_key = topic_keys.get(lookup, f"legacy-{row['id']}")
        db.execute(
            text(
                "UPDATE topics SET subject_id = :subject_id, topic_key = :topic_key "
                "WHERE id = :topic_id"
            ),
            {
                "subject_id": curriculum["id"],
                "topic_key": topic_key,
                "topic_id": row["id"],
            },
        )

    db.execute(text(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_topics_subject_topic_key "
        "ON topics (subject_id, topic_key)"
    ))
    db.commit()


def load_all_curricula() -> list[dict]:
    """Load every user-facing subject curriculum from data/subjects."""
    subjects_dir = Path(__file__).resolve().parent.parent / "data" / "subjects"
    curricula = []
    for curriculum_path in sorted(subjects_dir.glob("*.json")):
        if curriculum_path.name.startswith("_"):
            continue
        with curriculum_path.open("r", encoding="utf-8") as curriculum_file:
            curriculum = json.load(curriculum_file)
        if not isinstance(curriculum, dict) or not curriculum.get("id"):
            raise ValueError(f"Некорректный файл учебного плана: {curriculum_path}")
        curricula.append(curriculum)
    return curricula


def seed_topics(db: Session) -> None:
    """Synchronize every subject without overwriting a learner's progress."""
    for curriculum in load_all_curricula():
        subject_id = curriculum["id"]
        existing_topics = {
            topic.topic_key: topic
            for topic in db.query(Topic).filter(Topic.subject_id == subject_id).all()
        }

        added = 0
        updated = 0

        for stage_data in curriculum["stages"]:
            stage = stage_data.get("id")
            if not isinstance(stage, str) or not stage.strip():
                raise ValueError(f"Некорректный ID этапа обучения: {stage_data.get('id')}")

            for topic_data in stage_data["topics"]:
                topic_key = topic_data["id"]
                topic = existing_topics.get(topic_key)

                curriculum_fields = {
                    "stage": stage,
                    "category": topic_data["category"],
                    "title": topic_data["title"],
                    "description": topic_data["description"],
                    "theory": topic_data["theory"],
                    "practice": topic_data["practice"],
                    "acceptance": topic_data["acceptance"],
                    "order": topic_data["order"],
                }

                if topic is None:
                    db.add(
                        Topic(
                            subject_id=subject_id,
                            topic_key=topic_key,
                            **curriculum_fields,
                        )
                    )
                    added += 1
                    continue

                for field, value in curriculum_fields.items():
                    setattr(topic, field, value)
                updated += 1

        db.commit()
        if added or updated:
            print(
                f"Curriculum '{subject_id}' synchronized: "
                f"{added} added, {updated} updated."
            )
