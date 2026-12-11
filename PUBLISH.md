# Публикация на GitHub — все поля готовы

Скопируйте значения из этой страницы в поля GitHub. Поменяйте только `ВАШ_АККАУНТ`
на свой логин.

---

## 1. New repository

| Поле | Значение |
|---|---|
| **Repository name** | `zxspin-lite` |
| **Description** | `Эмулятор ZX Spectrum 48K и 128K в браузере: экранная клавиатура как на мембране, AY-3-8912, Kempston, PWA-офлайн` |
| **Public / Private** | **Public** (бесплатный GitHub Pages — только для публичных) |
| **Add a README file** | **не отмечать** |
| **Add .gitignore** | **не отмечать** |
| **Choose a license** | **не отмечать** |

Всё это уже лежит в проекте — иначе будет конфликт при первом пуше.

**Topics** (Settings → справа, шестерёнка рядом с About) — вставить списком:

```
zx-spectrum
spectrum-128
emulator
javascript
canvas
web-audio
pwa
retro-computing
sinclair
ay-3-8912
kempston
html5
```

**Website** (там же): `https://ВАШ_АККАУНТ.github.io/zxspin-lite/` — заполнить после
первой успешной публикации (шаг 3).

Остальные галочки в About: **Releases — включить**, **Packages — выключить**,
**Environments — выключить** (не нужны).

---

## 2. Загрузка файлов

**Через сайт:** **Add file → Upload files**, перетащить содержимое папки `zxspin-lite`
(не саму папку): `index.html`, `css`, `js`, `roms`, `img`, `tools`, `.github`,
`README.md`, `LICENSE`, `NOTICE.md`, `PUBLISH.md`, `CHANGELOG.md`, `RELEASE_NOTES.md`,
`manifest.webmanifest`, `sw.js`, `.nojekyll`, `.gitignore`, `zxspin-standalone.html`.

Сообщение коммита:

```
ZXSpin Lite 1.0.0 — ZX Spectrum 48K / 128K для браузера
```

Важно: проводник не показывает файлы на точку (`.github`, `.nojekyll`, `.gitignore`) —
включите показ скрытых. Иначе не будет ни автопубликации, ни `.nojekyll`.

**Через git** (скрытые файлы попадут сами):

```bash
cd путь/к/zxspin-lite
git init
git add .
git commit -m "ZXSpin Lite 1.0.0 — ZX Spectrum 48K / 128K для браузера"
git branch -M main
git remote add origin https://github.com/ВАШ_АККАУНТ/zxspin-lite.git
git push -u origin main
```

При первом пуше вместо пароля — **Personal Access Token**:
Settings → Developer settings → Personal access tokens → Tokens (classic) →
Generate new token → галочка `repo` → скопировать.

---

## 3. GitHub Pages

**Settings → Pages → Build and deployment → Source: `GitHub Actions`.**

Ничего больше выбирать не нужно: workflow `.github/workflows/pages.yml` уже в проекте
и запустится сам. Проверить — вкладка **Actions**, должно быть два зелёных прогона:

- `Check` — синтаксис JS и сборка standalone;
- `Deploy to GitHub Pages` — публикация.

Адрес сайта — в **Settings → Pages** сверху:

```
https://ВАШ_АККАУНТ.github.io/zxspin-lite/
```

---

## 4. Releases → Draft a new release

| Поле | Значение |
|---|---|
| **Choose a tag** | `v1.0.0` → **Create new tag on publish** |
| **Target** | `main` |
| **Release title** | `ZXSpin Lite 1.0.0 — ZX Spectrum 48K · 128K для браузера` |
| **Previous tag** | `Auto` |
| **Set as the latest release** | **отметить** |
| **Set as a pre-release** | не отмечать |

**Describe this release** — вставить текст из файла `RELEASE_NOTES.md`,
раздел «Описание релиза» (начинается со слов «Полноценный эмулятор ZX Spectrum…»).

**Attach binaries** — прикрепить два файла:

- `zxspin-standalone.html` — 259 КБ, запуск двойным щелчком;
- `zxspin-lite.zip` — 1,0 МБ, весь проект.

**Publish release.**

---

## 5. Финальная проверка

1. `https://ВАШ_АККАУНТ.github.io/zxspin-lite/` — в шапке `v1.0.0`, меню 128K, FIRE в центре крестовины.
2. Нажать любую букву — звук появляется (браузер включает аудио по первому касанию).
3. Android: Chrome ⋮ → **Добавить на главный экран** → запуск с иконки, работает в самолётном режиме.
4. Скачать `zxspin-standalone.html` из релиза, открыть локально — та же версия, консоль чистая.

---

## Если что-то не так

| Симптом | Причина и решение |
|---|---|
| Actions упал на `Deploy to GitHub Pages` | В Settings → Pages не выбран источник **GitHub Actions** |
| Сайт отдаёт 404 | Пуш не в `main` → `git branch -M main`, затем `git push -u origin main` |
| Нет папки `.github` в репозитории | Скрытые файлы не попали при загрузке через сайт → добавьте через git или вручную: **Add file → Create new file**, путь `.github/workflows/pages.yml` |
| Открывается старая версия | Кэш service worker → Ctrl+F5, на планшете закрыть вкладку и открыть заново |
| 128K не работает офлайн после установки | `roms/128.rom.js` не закешировался → один раз открыть сайт с интернетом; `sw.js` уже включает этот файл |
| Pages не включается | Репозиторий приватный — Pages бесплатен только для публичных |

---

## Про ПЗУ Spectrum

`roms/*.rom` и `roms/*.rom.js` — ПЗУ Amstrad. Распространение в составе эмуляторов
разрешено официально; условия в `NOTICE.md`: не менять копирайт-сообщения внутри ПЗУ,
не продавать отдельно. Если держать ПЗУ в публичном репозитории не хотите — уберите
`roms/` и собирайте их локально, но тогда офлайн-версия «из коробки» работать не будет.
