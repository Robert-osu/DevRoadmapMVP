from pydantic import BaseModel, ConfigDict, Field


class TopicUpdate(BaseModel):
    status: str | None = Field(default=None, pattern="^(not_started|learning|practice|verified)$")
    notes: str | None = None
    github_url: str | None = None


class TopicOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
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
