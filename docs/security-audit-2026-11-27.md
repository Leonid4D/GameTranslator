# Аудит кибербезопасности GameTranslator

**Дата:** 27.11.2026 · **Объект:** `C:\Users\leonid\Desktop\Проекты\game-translator`
**Область:** backend `server.js`, фронтенд (`assets/*.js`, `index.html`, `about.html`), вендорные библиотеки, деплой-конфиги (Netlify, Render, GitHub Pages, CI), зависимости, работа с секретами и git-история.

> **Статус:** критические и высокие уязвимости устранены в рабочем дереве. Изменения **не закоммичены** — их можно проверить и откатить (§6). Тесты: было 84 → стало 96, все проходят. Сборка Netlify проходит.

---

## 1. Сводка

| ID | Уровень | Находка | Статус |
|---|---|---|---|
| H-1 | **Высокий** | Обход всех лимитов по IP подделкой `X-Forwarded-For` (`trust proxy: true`) → неограниченный расход LLM-ключа | исправлено |
| H-2 | **Высокий** | CORS отражал **любой** Origin → любой сайт мог звать API из браузера жертвы | исправлено |
| M-1 | Средний | Платный доступ и тариф проверяются **только на клиенте** (localStorage + `userTier` в теле запроса) | частично (см. §4) |
| M-2 | Средний | Платежи без rate-лимита и идемпотентности | лимит добавлен |
| M-3 | Средний | DOMPurify 3.2.4 — 22 известных advisory (XSS-байпасы), актуальная 3.5.0 | обновлено |
| M-4 | Средний | SSRF через DNS-rebinding + gzip-бомба в `/api/proxy-translate` | исправлено |
| M-5 | Средний | Недоверенный HTML от LLM рендерился с широким allow-list (формы, `<style>`, inline-стили) | ужесточено |
| L-1 | Низкий | Map лимитеров растёт бесконечно (DoS по памяти) | исправлено |
| L-2 | Низкий | Open redirect на `confirmation_url` от API | исправлено |
| L-3 | Низкий | CSV/Excel-инъекция формул в экспорте | исправлено |
| L-4 | Низкий | `chatToken` утекал в JSON-экспорт | исправлено |
| L-5 | Низкий | Бэкапы и source-map'ы публиковались на Netlify | исправлено |
| L-6 | Низкий | На GitHub Pages не было CSP (заголовки `_headers` там не работают) | исправлено (meta-CSP) |
| L-7 | Низкий | iframe перевода: `sandbox="allow-same-origin"` без необходимости | исправлено |
| L-8 | Низкий | CRLF/мусор в `targetLang` уходил в заголовок `Accept-Language` | исправлено |
| L-9 | Низкий | Глоссарий не ограничен по размеру → раздувание счёта за токены | исправлено |
| L-10 | Низкий | CI не проверял уязвимости, без `permissions`, без таймаута | исправлено |
| L-11 | Низкий | `.gitignore` не покрывал `*.bak-*` / `.tmp-*` | исправлено |
| L-12 | Низкий | `render.yaml`: `npm install` без `NODE_ENV`, без `LLM_DAILY_LIMIT`, `FRONTEND_ORIGIN` без пути | исправлено |
| L-13 | Низкий | `/api/health` раскрывает флаги сервисов и модель | принято (нужно для healthcheck) |

Формальные CVE в прод-зависимостях: **нет** (`npm audit --omit=dev` — 0). Единственные две moderate-записи — `nodemon`/`minimatch`, только dev. Секретов в git и в истории git **нет**.

---

## 2. Подробно: что было и что сделано

### H-1. Подделка IP → обход всех лимитов (High, исправлено)

**Было:** `server.js` — `app.set('trust proxy', true)`. Render и Netlify добавляют свой адрес в конец `X-Forwarded-For`, а Express при `true` берёт **левый** (клиентский) элемент. Значит `req.ip` полностью управлялся клиентом: каждая новая строка в заголовке — «новый IP».

**Последствия:** обход `RATE_LIMIT_MAX` (40/мин), лимита чата (12/мин + 150/сутки), `proxyLimiter`. Плюс неудачные попытки не мешали бы перебирать токены чата. Основной ущерб — **неограниченный расход платного LLM/Tavily-ключа** чужими людьми.

**Доказательство (локальный инстанс, до фикса):**
```
без XFF:            200=40 429=2      ← лимит работает
с ротацией XFF:     200=42 429=0      ← лимита нет
```

**Исправлено:**
- `TRUST_PROXY` (по умолчанию `1` — один доверенный прокси-хоп); `true` разрешён только как явный небезопасный opt-in и печатает предупреждение при старте;
- `render.yaml`: `TRUST_PROXY=1`, `.env.example` документирует переменную;
- `isProductionLike()` теперь распознаёт Render/Netlify/Vercel/CF/Lambda и без `NODE_ENV` (важно для fail-closed чата).

**Проверка после фикса:** 42 запроса с подменой клиентской части XFF → `200=40 429=2`, как без заголовка.

### H-2. CORS: отражался любой Origin (High, исправлено)

**Было:** `origin: config.corsOrigins.length > 0 ? config.corsOrigins : true`. Пустой `CORS_ORIGINS` (дефолт в `.env.example`, и на Netlify он не задан) означал «отражай любой Origin».

**Доказательство:** на живом сайте `GET https://game-translator-leonid.netlify.app/api/health` с `Origin: https://evil.example` → `Access-Control-Allow-Origin: https://evil.example`. Локально то же.

**Последствия:** любой сайт мог дёргать API из браузера посетителя: расходовать квоты/ключ, использовать заодно и IP жертвы (обход per-IP лимитов), создавать платежи.

**Исправлено:** белый список. По умолчанию — `FRONTEND_ORIGIN` + `https://leonid4d.github.io` + `https://game-translator-leonid.netlify.app`; произвольный `localhost` разрешён только вне production; `CORS_ORIGINS=*` — явный (не рекомендуемый) opt-in. Домены нормализуются до origin, поэтому путь в `FRONTEND_ORIGIN` не ломает сравнение.

**Проверка:** `Origin: https://evil.example` → ACAO отсутствует; `Origin: https://leonid4d.github.io` → ACAO есть; запрос без Origin (curl/healthcheck) работает.

### M-3. DOMPurify 3.2.4 → 3.5.0 (исправлено)

Вендорный `assets/vendor/purify.min.js` был версии 3.2.4, у которой 22 advisory, включая XSS-bypass и mXSS (CVE-2025-15599, CVE-2026-0540/65913/65914, CVE-2026-41239/41240, CVE-2026-49458/49459 и др.). Прямая эксплуатация в текущем коде не подтверждена (конфигурация простая), но санитайзер стоит на пути недоверенного вывода LLM — обновление обязательно как «защита в глубину».

**Сделано:** файл заменён на официальный `dompurify@3.5.0` из npm (SHA-256 сверен с tarball), в `index.html` обновлён cache-busting `?v=1.3.0`, добавлен тест-пин версии (`≥ 3.5.0`).

### M-4. SSRF: DNS-rebinding и gzip-бомба (исправлено)

`/api/proxy-translate` уже имел хорошую защиту (`assertPublicUrl`: только http(s), только 80/443, блок приватных диапазонов, ручная обработка редиректов). Осталось два окна:
1. **TOCTOU / DNS-rebinding:** проверка DNS и фактическое соединение — два разных запроса, между ними DNS может ответить другим адресом.
2. **Сжатие:** `maxContentLength` считается по сырому потоку, gzip-бомба раздувает память до проверки.

**Исправлено:** `safeLookup` — валидирующий DNS-lookup в момент соединения (`isPrivateIp` на каждый адрес); `decompress: false` + `Accept-Encoding: identity` + отказ на неизвестный `Content-Encoding` + проверка распакованного размера (8 МБ).

### M-5. Рендер ответа LLM: ужесточён allow-list (исправлено)

`DOMPurify.sanitize(html, { USE_PROFILES: { html: true } })` пропускал `<form>`, `<input>`, `<button>`, `<dialog>`, `<style>`, `<template>` и атрибут `style`. JS не исполнялся (`javascript:`/`on*` режутся), но prompt injection через вики/веб-контент мог подменить интерфейс (фейковый «продлите Premium» на весь экран) или утащить данные картинкой.

**Исправлено:** `FORBID_TAGS`/`FORBID_ATTR` (формы, стили, встраиваемое, `srcset`), «запасной» самописный санитайзер заменён на fail-closed (текст вместо HTML — у него был обход через TAB в схеме URL).

### L-1 … L-13, кратко

- **Лимитеры:** Map растёт без очистки → добавлена чистка протухших ключей и предел 10 000 записей.
- **Платежи:** добавлен `paymentLimiter` (10/мин на IP). *Идемпотентность оставлена на потом — до включения реальных ключей ЮKassa её нужно добавить.*
- **Open redirect:** `confirmation_url` пускается только `https` + домены `yoomoney.ru`/`yookassa.ru`/`yoomoney.com`.
- **CSV:** ячейка, начинающаяся с `= + - @ TAB CR`, получает апостроф (Excel-инъекция формул).
- **JSON-экспорт:** `chatToken` вырезается.
- **Netlify:** `netlify/build.js` не копирует `*.bak*`, `*.map`, dot-файлы. Проверено: в `netlify-site/` таких файлов нет.
- **GitHub Pages:** в `index.html` и `about.html` добавлен `<meta http-equiv="Content-Security-Policy">` (копия политики из `_headers`, без `frame-ancestors`, который в meta не работает). Политика проверена в браузере: валидна, блокирует inline-скрипты и `eval`, JSON-LD (`application/ld+json`) не блокирует.
- **iframe перевода:** `sandbox="allow-same-origin allow-popups"` → `sandbox="allow-popups"` (не даёт контенту чужой страницы доступ к origin сайта в случае обхода санитайзера).
- **`targetLang`:** `^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$`, `url` — только строка. CRLF больше не уходит в заголовок.
- **Глоссарий:** ≤ 50 записей, термин ≤ 120, перевод ≤ 300 символов, нестроковые значения и служебные ключи (`__proto__`) отбрасываются.
- **Тело запроса:** >256 КБ → корректный 413 вместо 500.
- **HSTS:** отдаётся в production-подобном окружении.
- **CI:** `permissions: contents: read`, `timeout-minutes: 15`, шаг `npm audit --omit=dev --audit-level=high`.
- **`.gitignore`:** `*.bak-*`, `.tmp-*` — бэкапы больше не попадут в коммит.
- **`render.yaml`:** `npm ci --omit=dev`, `NODE_ENV=production`, `TRUST_PROXY=1`, `LLM_DAILY_LIMIT=1000`, `CHAT_SIGNING_KEY` (sync:false), канонический `FRONTEND_ORIGIN`, оба origin в `CORS_ORIGINS`.
- **`package.json`:** `engines.node >= 20.18.1` (cheerio/undici требуют этого).
- **`check-tavily.js`:** больше не печатает фрагменты ключа, только длину.

---

## 3. Что осталось непроверенным / ограничения

- **Динамические проверки на живом проде не выполнялись** (кроме подтверждения CORS сторонним аудитом) — это был бы нагрузочный тест против боевого сервиса.
- **Browser-проверка CSP на этой машине искажена антивирусом:** Kaspersky подменяет `<meta http-equiv="Content-Security-Policy">` своим (видно в DOM), поэтому «как политика выглядит в браузере» проверено отдельно, на чистом `about:blank`: политика парсится без ошибок, inline-скрипт и `eval` блокируются, JSON-LD проходит. На машине без Kaspersky meta-CSP будет ровно та, что в файлах.
- **Render-инстанс** на момент аудита спал/закрывал соединение — живые заголовки Render не сняты, выводы по `render.yaml` статические.
- Устаревший `marked 15.0.7` (актуальный 18.3.0) **не обновлял**: известных CVE нет, а мажорное обновление меняет поведение парсера — лучше отдельной задачей.
- `nodemon`/`minimatch` (moderate, только dev) — не трогал, чтобы не менять lockfile; можно добавить `overrides.minimatch: ^11.0.1` отдельно.

---

## 4. Важно: что НЕ закрыто (нужно решение, а не правка)

### 4.1. Платные функции бесплатны (архитектурное)

Тариф живёт в `localStorage.userTierLevel`, проверяется только в браузере (`hasAccess`), а `/api/proxy-translate` доверяет полю `userTier` из тела запроса. Любой ставит `localStorage.userTierLevel='3'` или отправляет `userTier: 2` — и «Premium» открыт. Демо-активация при ошибке оплаты — из этой же серии (сейчас исправлено: демо включается **только** при ответе сервера 503 «платежи не настроены»).

**Чтобы закрыть по-настоящему**, нужен серверный слой подписок:
1. ЮKassa → webhook на сервер (`payment.succeeded`) с проверкой подписи/статуса;
2. серверное хранилище entitlements (БД/Redis) по аккаунту;
3. аккаунт-аутентификация (хотя бы e-mail magic-link или OAuth) — сейчас её нет вообще;
4. API выдаёт подписанный entitlement-токен (как уже сделано для `chatToken`), клиент его только показывает.

Это отдельный проект; в рамках аудита я сделал то, что не требует смены архитектуры (валидирую URL оплаты, не включаю тариф по сетевой ошибке, не отправляю `userTier` из клиента в платёж).

### 4.2. Лимиты в serverless

`rateLimit`, суточные квоты чата и дневной бюджет LLM — `Map` в памяти процесса. На Netlify/Render несколько инстансов → счётчики раздельные; рестарт их сбрасывает. Сейчас это компенсируется `LLM_DAILY_LIMIT` (страховка бюджета) и лимитами платформы, но строгая защита требует внешнего хранилища (Upstash Redis / Redis / платформенный rate limiter).

### 4.3. Два «прода»

Сайт публикуется и на Netlify, и на GitHub Pages. GitHub Pages не умеет отдавать заголовки безопасности — теперь там хотя бы meta-CSP. Лучше определиться с одним каноническим доменом (в `index.html` canonical — Netlify) и второй выключить/редиректить.

---

## 5. Что нужно сделать вам (инфраструктура)

1. **Передеплой Netlify** — в переменных окружения задать: `LLM_API_KEY`, `TAVILY_API_KEY`, `CHAT_SIGNING_KEY` (≥32 случайных символа), `LLM_DAILY_LIMIT=1000`. `CORS_ORIGINS` теперь необязателен (есть дефолтный белый список), но можно указать явно домен сайта.
2. **Передеплой Render** — Blueprint подхватит новый `render.yaml` (`npm ci --omit=dev`, `NODE_ENV=production`, `TRUST_PROXY=1`, `LLM_DAILY_LIMIT=1000`); `CHAT_SIGNING_KEY` и ключи API ввести в дашборде (sync:false). **Проверьте `FRONTEND_ORIGIN`**: я поставил канонический `https://game-translator-leonid.netlify.app`; если оплата должна возвращать на GitHub Pages, верните `https://leonid4d.github.io/GameTranslator` (именно с путём — без него `return_url` ведёт на 404).
3. **Ключи ротировать не нужно** — `Keys.env` не в git и не в истории git (проверено полным поиском по истории: `sk-`, `tvly-`, `AIza`, `ghp_`, `AKIA`, `PRIVATE KEY`). Но если файл куда-то пересылался — лучше перевыпустить.
4. **Перед включением оплаты:** добавить идемпотентность платежей (`Idempotence-Key`), серверный webhook и entitlements (§4.1), закрепить версию `yookassa-api-sdk` (сторонний пакет, 0.1.1).
5. **Бэкапы в корне** (`index.html.bak-2026…`, `README.md.bak-2026…`, `package.json.bak-2026…`, `LICENSE.bak-2026…`, `assets/style.css.bak-2026…`, «Отмена теста.txt») я **не удалял** — по вашему правилу удаление только с разрешения. Они теперь в `.gitignore`. Скажите — уберу.
6. **Опционально:** обновить `marked` до 18.x, добавить `overrides.minimatch`, подключить Dependabot, вынести лимиты в Redis.

---

## 6. Изменённые файлы и откат

**Изменено (не закоммичено):**

| Файл | Что |
|---|---|
| `server.js` | trust proxy, CORS-белый список, HSTS, лимитер платежей, SSRF-lookup, gzip, CSP для proxy-HTML, санитизация `targetLang`/глоссария, чистка Map, 413, логи старта |
| `assets/app.js` | строгий DOMPurify + fail-closed fallback, валидация `confirmation_url`, демо только на 503, CSV-инъекция, `chatToken` вне экспорта, `escapeHtml` для фич |
| `index.html` | meta-CSP, `?v=1.3.0` для DOMPurify, iframe sandbox, `rel="noopener noreferrer"` |
| `about.html` | meta-CSP |
| `assets/vendor/purify.min.js` | DOMPurify 3.5.0 (официальный tarball) |
| `_headers` | `connect-src` + 127.0.0.1 для локальной разработки |
| `render.yaml`, `netlify.toml`, `netlify/build.js`, `.env.example`, `.gitignore`, `package.json`, `.github/workflows/ci.yml`, `check-tavily.js` | инфраструктура/документация (см. §2) |

**Добавлено:** `tests/security.test.js` (12 регрессионных тестов: CORS, trust proxy, лимит платежей, валидация proxy, глоссарий, meta-CSP, sandbox, версия DOMPurify, фильтр сборки).

**Резервные копии** (можно удалить после проверки):
`server.js.bak-sec-20261127-154021`, `assets/app.js.bak-sec-20261127-154021`, `index.html.bak-sec-20261127-154021`, `about.html.bak-sec-20261127-154021`, `.env.example.bak-sec-20261127-154021`, `assets/vendor/purify.min.js.bak-sec-20261127-154021`.

**Полный откат:**
```powershell
git checkout -- server.js assets/app.js assets/vendor/purify.min.js index.html about.html `
  _headers render.yaml netlify.toml netlify/build.js .env.example .gitignore package.json `
  .github/workflows/ci.yml check-tavily.js
Remove-Item tests/security.test.js
```
**Откат одного файла:** `Copy-Item server.js.bak-sec-20261127-154021 server.js -Force`.

---

## 7. Как проверить самому

```powershell
npm run check      # синтаксис
npm test           # 96 тестов, включая tests/security.test.js
npm run build      # сборка Netlify без бэкапов/карт

# CORS (должно НЕ быть заголовка):
curl.exe -i -H "Origin: https://evil.example" https://<ваш-api>/api/health

# Лимит по IP (после 40 запросов/мин — 429, подмена XFF не помогает):
curl.exe -i "https://<ваш-api>/api/translate?game=A&object=B&targetLangs=ru"

# Безопасность заголовков прод-API: HSTS, no-store, nosniff
curl.exe -I https://<ваш-api>/api/health
```

---

## 8. Приложение: чем ещё занимался аудит

- `npm audit` (весь набор и `--omit=dev`), OSV-проверка установленных версий, сверка SHA-256 вендорных `marked`/`DOMPurify` с официальными npm-tarball — подмены нет.
- Полный поиск секретов по git-истории (все ревизии) — совпадений нет; `Keys.env` не отслеживается, в историю не попадал.
- Проверка фронтенда: все `innerHTML`-вставки просмотрены — данные либо экранируются, либо идут через DOMPurify; чат рендерится только `textContent`; `eval`/`new Function`/`document.write`/`postMessage`-обработчиков нет; inline-обработчиков и inline-скриптов в HTML нет (кроме JSON-LD).
- Живой прод: подтверждён открытый CORS на Netlify, `yookassa:false`, `dailyLlmLimit:1000`, CSP-заголовки Netlify на статике корректны, `.bak`-файл стилей был публично доступен (теперь фильтруется сборкой).
- Браузерная проверка: страница грузится, JS работает, поиск через mock-бэкенд отрисовал таблицу; CSP-политика проверена отдельно на `about:blank` (блокирует inline-скрипт и `eval`, не блокирует JSON-LD).
