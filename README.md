# dvor-play-games

Ферма мини-игр для [dvor-play.ru](https://dvor-play.ru/). Платформа — соседний репозиторий; отсюда деплоятся только игры.

```bash
pnpm install
```

## Локальный эмулятор

Поднимает хаб игр, `/play/<slug>` и локальный match-runtime. При изменении исходников игры — rebuild `dist/`, сброс серверных комнат этой игры и reload вкладки в браузере.

```bash
pnpm run dev
```

- Хаб: http://localhost:4444/
- Игра: http://localhost:4444/play/<slug>/ (например `/play/stress-lab/`)
- Порт: `LOCAL_PORT` / `PORT` (по умолчанию `4444`)

Игра должна иметь `scripts.build` в своём `package.json`. Клиент берётся из `games/<name>/dist/`, серверные хуки — из `dist/server/` (lobby/match).

## Деплой

Самый быстрый способ выкатить одну игру — из корня фермы:

```bash
pnpm run deploy stress-lab
```

Имя = папка в `games/`. То же из папки игры: `pnpm run deploy`.

Что делает CLI: `build` → zip `dist/` → `POST …/developer/games/{slug}/release`.

Без новой метки `version` платформа ответит Conflict (`Version already exists`). Чтобы сразу поднять patch и задеплоить:

```bash
pnpm run deploy stress-lab --patch
```

`--patch` (или `-p` / `DVOR_BUMP_PATCH=true`) пишет `0.2.7` → `0.2.8` в `games/<name>/package.json`, затем деплоит.

### Перед деплоем

1. В кабинете https://dvor-play.ru/cabinet/games создай игру с тем же **slug**, что в `package.json` → `dvor.slug`.
2. В корневом `.env` (см. `.env.example`) укажи `DVOR_API_KEY` (кабинет → Профиль → API-ключ).
3. Либо подними `version` вручную, либо используй `--patch`.

### Полезные флаги

| Флаг / переменная | Назначение |
|---|---|
| `--patch` / `-p` | Patch-bump `package.json#version`, затем deploy |
| `DVOR_BUMP_PATCH=true` | То же, что `--patch` |
| `DVOR_API_URL` | API (по умолчанию `https://dvor-play.ru/main-api`) |
| `DVOR_SUBMIT` | `true`/`false` — сразу на модерацию (по умолчанию `true`) |
| `DVOR_VERSION` | Метка версии; иначе `package.json#version` |
| `DVOR_SKIP_BUILD` | `true` — не вызывать build |
| `DVOR_CARD_ONLY` | `true` — только медиа/`card`, без zip |

Пример только карточки:

```bash
DVOR_CARD_ONLY=true pnpm run deploy stress-lab
```

Превью draft: `/draft/<id>/<version>`. После модерации: `/play/<slug>`.

### CI

На `push` в `master`: `pnpm run ci:deploy` — деплоит только игры с изменениями в `games/<name>/`, по `version` из `package.json`. Secret: `DVOR_API_KEY`.
