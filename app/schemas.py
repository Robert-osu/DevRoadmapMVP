from datetime import datetime
from pydantic import BaseModel, ConfigDict, Field
from typing import Literal


class TopicUpdate(BaseModel):
    status: str | None = Field(default=None, pattern="^(not_started|learning|practice|verified)$")
    notes: str | None = None
    github_url: str | None = None


class TopicOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    subject_id: str
    topic_key: str
    stage: str
    category: str
    title: str
    description: str
    theory: str
    practice: str
    acceptance: str
    order: int
    status: str
    notes: str
    github_url: str


class FlashcardCreate(BaseModel):
    question: str = Field(min_length=1, max_length=500)
    answer: str = Field(min_length=1)
    example: str = Field(default="", max_length=5000)
    category: str = Field(default="Общее", min_length=1, max_length=80)
    difficulty: Literal["very_easy", "easy", "medium", "hard", "very_hard"] | None = None
    rarity: Literal["common", "uncommon", "rare", "epic", "legendary", "mythic"] | None = None
    stage: Literal["Junior", "Middle", "Senior"] | None = None
    topic_id: int | None = None
    github_url: str = Field(default="", max_length=500)


class FlashcardUpdate(BaseModel):
    question: str | None = Field(default=None, min_length=1, max_length=500)
    answer: str | None = Field(default=None, min_length=1)
    example: str | None = Field(default=None, max_length=5000)
    category: str | None = Field(default=None, min_length=1, max_length=80)
    difficulty: Literal["very_easy", "easy", "medium", "hard", "very_hard"] | None = None
    rarity: Literal["common", "uncommon", "rare", "epic", "legendary", "mythic"] | None = None
    stage: Literal["Junior", "Middle", "Senior"] | None = None
    topic_id: int | None = None
    github_url: str | None = Field(default=None, max_length=500)


class FlashcardOut(BaseModel):
    id: int
    question: str
    answer: str
    example: str
    category: str
    difficulty: Literal["very_easy", "easy", "medium", "hard", "very_hard"] | None
    rarity: Literal["common", "uncommon", "rare", "epic", "legendary", "mythic"]
    stage: str | None
    topic_id: int | None
    topic_title: str | None
    github_url: str
    media_front_urls: list[str] = Field(default_factory=list)
    media_back_urls: list[str] = Field(default_factory=list)
    question_is_html: bool = False
    answer_is_html: bool = False
    next_due: datetime
    review_count: int
    created_at: datetime


class FlashcardReviewIn(BaseModel):
    rating: Literal["again", "good", "easy"]


class FlashcardSummary(BaseModel):
    total: int
    due: int
    new: int
    mastered: int
    learning: int
    reviewed_today: int
