# DevRoadmap

Локальное веб-приложение для развития Backend-компетенций. Roadmap объединяет теорию, задания для закрепления знаний и ссылки на код, подтверждающие практический опыт.

## Запуск

```bash
python -m venv .venv
source .venv/bin/activate       # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload
```

Откройте http://127.0.0.1:8000

Swagger UI: http://127.0.0.1:8000/docs

## Режим запуска и APKG-импорт

Приложение рассчитано на **один процесс Uvicorn (один worker)**. Не запускайте его
с `--workers 2` и выше: состояние многочастной загрузки APKG хранится в памяти
процесса, поэтому запросы одного импорта могут попасть в разные workers.

Для локального запуска используйте:

```bash
uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Для разработки допустим обычный запуск с `--reload`, но не включайте одновременно
несколько workers. Сейчас сервер ограничивает число активных APKG-загрузок тремя
на процесс. Поддержка нескольких workers потребует переноса состояния загрузок
в общее хранилище (например, SQLite).

## Что реализовано

- FastAPI backend
- SQLite через SQLAlchemy
- Начальный roadmap Backend Developer
- Статусы тем: `not_started`, `learning`, `practice`, `verified`
- Задания и критерии выполнения встроены в описание каждой темы Roadmap
- Сохранение заметок и ссылок на файлы или коммиты GitHub для подтверждения выполненной работы
- Дашборд с прогрессом по этапам
- Интерфейс на обычных HTML/CSS/JavaScript без отдельной сборки frontend

## Важно

Проценты отражают состояние учебных пунктов, а не объективную вероятность стать Senior.
Статус `verified` выставляется после проверки результата. Ссылка на конкретный файл или коммит GitHub помогает подтвердить выполненную работу и связать изученную тему с реальным кодом.


## Flashcards (FSRS)

The app includes a small spaced-repetition system powered by FSRS.

Install/update dependencies in the project virtual environment:

\`\`\`bash
uv pip install --python .venv/bin/python -r requirements.txt
\`\`\`

Start the app as usual:

\`\`\`bash
uv run --python .venv/bin/python uvicorn app.main:app --reload
\`\`\`

Open the floating **Повторение** button in the bottom-right corner to study cards.
Create cards with a question, answer, example, category, optional roadmap topic,
stage, and GitHub link. Reviews are scheduled by FSRS; the three review buttons
map to Again, Good, and Easy.

Flashcard API:
- \`GET /api/flashcards\` — list cards
- \`GET /api/flashcards/due\` — cards due now
- \`GET /api/flashcards/summary\` — counts
- \`POST /api/flashcards\` — create a card
- \`PATCH /api/flashcards/{id}\` — edit a card
- \`DELETE /api/flashcards/{id}\` — delete a card and its review history
- \`POST /api/flashcards/{id}/review\` — submit \`again\`, \`good\`, or \`easy\`

Existing SQLite data is preserved. New tables are created automatically on startup.
