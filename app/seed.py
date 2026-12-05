import json
from pathlib import Path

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


def seed_topics(db: Session):
    if db.query(Topic).count() > 0:
        return

    with CURRICULUM_PATH.open("r", encoding="utf-8") as curriculum_file:
        curriculum = json.load(curriculum_file)

    for stage_data in curriculum["stages"]:
        stage = STAGE_NAMES.get(stage_data["id"])
        if stage is None:
            raise ValueError(f"Неизвестный этап обучения: {stage_data['id']}")

        for topic_data in stage_data["topics"]:
            db.add(
                Topic(
                    stage=stage,
                    category=topic_data["category"],
                    title=topic_data["title"],
                    description=topic_data["description"],
                    theory=topic_data["theory"],
                    practice=topic_data["practice"],
                    acceptance=topic_data["acceptance"],
                    order=topic_data["order"],
                )
            )

    db.commit()
