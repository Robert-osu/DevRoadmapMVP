# DevRoadmap

Локальное веб-приложение для развития Backend-компетенций с практикой на Mine3d.

## Запуск

```bash
python -m venv .venv
source .venv/bin/activate       # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload
```

Откройте http://127.0.0.1:8000

Swagger UI: http://127.0.0.1:8000/docs

## Что реализовано

- FastAPI backend
- SQLite через SQLAlchemy
- Начальный roadmap Backend Developer
- Статусы тем: `not_started`, `learning`, `practice`, `verified`
- Сохранение заметок и GitHub-ссылок к практическим заданиям
- Дашборд с прогрессом по этапам
- Интерфейс на обычных HTML/CSS/JavaScript без отдельной сборки frontend

## Важно

Проценты отражают состояние учебных пунктов, а не объективную вероятность стать Senior.
Статус `verified` выставляется пользователем после выполнения практики и проверки результата.
