# Установка GitHub на Windows и публикация ZXSpin Lite

Пошагово, от чистого компьютера до работающего сайта. Два независимых пути —
выберите один:

- **Путь А** — GitHub Desktop, программа с кнопками. Без командной строки.
- **Путь Б** — Git в командной строке. Быстрее, но нужны команды.

Оба дают одинаковый результат. Путь А проще, путь Б короче.

---

## Шаг 0. Забрать файлы проекта

1. В воркспейсе Arena нажмите на `zxspin-lite.zip` → **скачать**.
2. Создайте папку `C:\Projects` (не в OneDrive и не в «Документах» — там бывают
   проблемы с длиной пути и синхронизацией).
3. Распакуйте архив **в** `C:\Projects\zxspin-lite`.

Проверка: в папке должны лежать `index.html`, `js`, `css`, `roms`, `README.md`
и, если включён показ скрытых файлов, ещё `.github`, `.gitignore`, `.nojekyll`.

Показ скрытых: в проводнике **Вид** → отметить **Скрытые элементы** (в Windows 11:
**Вид → Показать → Скрытые элементы**).

> Распаковывать нужно именно архив, а не копировать файлы по одному: файлы на точку
> (.github, .nojekyll) при копировании вручную часто теряются, а без них не заработает
> автопубликация.

---

## Путь А. GitHub Desktop

### А1. Установка

1. Откройте **https://desktop.github.com/** — только официальный сайт.
2. Кнопка **Download for Windows (64-bit)** (нужна Windows 10 64-бит или новее).
3. В браузере: **Сохранить** файл `GitHubDesktopSetup-x64.exe`.
4. Откройте загрузки (Ctrl+J), двойной щелчок по файлу.
5. Установщик без диалогов: ставится в профиль пользователя и сам запускается.
   Если SmartScreen спросит — **Подробнее → Выполнить в любом случае**.
6. GitHub Desktop открылся — установка закончена. Git отдельно ставить **не нужно**,
   он идёт внутри программы.

### А2. Вход в аккаунт

1. **Sign in to GitHub.com** — откроется браузер.
2. Войти в свой аккаунт (или **Create an account**, если его нет — почта, пароль, имя
   пользователя латиницей, подтверждение почты).
3. Нажать **Authorize desktop** — браузер закроется, программа вернётся сама.
4. Программа спросит **Name** и **Email** — это подпись коммитов, впишите свои
   (почта та же, что на GitHub) → **Continue**.
5. Готово, видите окно «Let's get started».

### А3. Добавить проект

1. Меню **File → Add local repository…**
2. **Choose…** → выберите `C:\Projects\zxspin-lite` → **Add repository**.
3. Программа скажет, что это не git-репозиторий, и предложит ссылку
   **create a repository** — нажмите её.
   Если не предложила: **File → New repository…**
4. В окне создания:
   - **Name**: `zxspin-lite`
   - **Local path**: `C:\Projects` (программа добавит имя сама)
   - **Description**: `Эмулятор ZX Spectrum 48K и 128K в браузере`
   - **Git ignore**: `None`
   - **License**: `None`
   - **Initialize this repository with a README**: **снять галочку** — README уже есть.
5. **Create repository**. Программа увидит все файлы проекта как новые.

> Если папку уже сделали репозиторием случайно и файлы не появились — проверьте,
> что путь совпадает: репозиторий должен указывать ровно на `C:\Projects\zxspin-lite`,
> а не на `C:\Projects`.

### А4. Первый коммит

1. Вкладка **Changes** слева. Должно быть ~27 файлов (в том числе `.github`, `.nojekyll`).
2. Снизу в поле **Summary** впишите:
   `ZXSpin Lite 1.0.0 — ZX Spectrum 48K / 128K для браузера`
3. Кнопка **Commit to main**.

### А5. Выложить на GitHub

1. Кнопка **Publish repository** вверху.
2. **Name**: `zxspin-lite`
3. **Description**: `Эмулятор ZX Spectrum 48K и 128K в браузере: экранная клавиатура как на мембране, AY-3-8912, Kempston, PWA-офлайн`
4. **Keep this code private** — **снять галочку** (иначе бесплатный Pages не включится).
5. **Publish repository**.
6. Ссылка на репозиторий появится в **Repository → View on GitHub**.

Дальше — сразу к **шагу 3 (Pages)**.

---

## Путь Б. Git в командной строке

### Б1. Установка

1. Откройте **https://git-scm.com/download/win**.
2. Скачается **64-bit Git for Windows Setup** — запустите.
3. В установщике жмите **Next** на всех экранах, ничего не меняя
   (по умолчанию: Git из командной строки, OpenSSL, Checkout Windows-style,
   MinTTY-терминал). На экране **Adjusting your PATH** оставьте
   `Git from the command line and also from 3rd-party software`.
4. **Install** → **Finish**.

### Б2. Проверка

Откройте **Пуск** → напишите `cmd` → **Командная строка**. Введите:

```bat
git --version
```

Должно ответить что-то вроде `git version 2.4x.x.windows.1`. Если «не является
внутренней или внешней командой» — перезапустите компьютер и проверьте снова.

### Б3. Представиться (один раз)

```bat
git config --global user.name "Ваше Имя"
git config --global user.email "ваша-почта@example.com"
```

Почта — та же, что привязана к GitHub. Проверить: `git config --global --list`.

### Б4. Залить проект

В командной строке, по одной строке:

```bat
cd /d C:\Projects\zxspin-lite
git init
git add .
git commit -m "ZXSpin Lite 1.0.0 — ZX Spectrum 48K / 128K для браузера"
git branch -M main
```

Теперь создайте пустой репозиторий на сайте: GitHub → **+** → **New repository** →
имя `zxspin-lite` → **Public** → **ничего не отмечать** → **Create repository**.
Скопируйте оттуда адрес вида `https://github.com/ЛОГИН/zxspin-lite.git` и выполните:

```bat
git remote add origin https://github.com/ЛОГИН/zxspin-lite.git
git push -u origin main
```

### Б5. Пароль при первом пуше

GitHub не принимает обычный пароль. Нужен **токен**:

1. GitHub → аватар → **Settings** → внизу **Developer settings** →
   **Personal access tokens** → **Tokens (classic)** →
   **Generate new token (classic)**.
2. **Note**: `zxspin-lite`, **Expiration**: 90 days.
3. Галочка **repo** (остальные не нужны) → **Generate token**.
4. Скопируйте строку `ghp_…` — она показывается один раз.
5. В командной строке на запрос:
   - `Username for 'https://github.com':` — ваш логин GitHub;
   - `Password for 'https://…':` — вставьте токен (правый клик в консоли = вставка;
     символы не отображаются, это нормально) → Enter.

Дальше Windows запомнит данные в «Диспетчере учётных данных», повторно не спросит.

Проверка: `git log --oneline` показывает ваш коммит, `git status` — «nothing to commit».

---

## Шаг 3. Включить сайт (GitHub Pages)

Одинаково для обоих путей:

1. В репозитории на github.com: **Settings** → левое меню **Pages**.
2. **Build and deployment → Source**: выбрать **GitHub Actions**.
3. Ничего больше не настраивать — файл `.github/workflows/pages.yml` уже в проекте.
4. Вкладка **Actions**: через минуту появятся два запуска —
   `Check` (проверка синтаксиса) и `Deploy to GitHub Pages` (публикация).
   Ждём зелёные галочки (1–3 минуты).
5. Адрес сайта — в **Settings → Pages** сверху:
   `https://ЛОГИН.github.io/zxspin-lite/`

Откройте: в шапке должно быть `v1.0.0`, экран 128K с меню, клавиатура справа,
FIRE в центре крестовины.

Заодно заполните **About** (шестерёнка справа на главной странице репозитория):
**Description** как выше, **Website** — адрес с Pages, **Topics**:

```
zx-spectrum  spectrum-128  emulator  javascript  canvas  web-audio  pwa
retro-computing  sinclair  ay-3-8912  kempston  html5
```

---

## Шаг 4. Релиз v1.0.0

1. Главная страница репозитория → справа **Releases** → **Create a new release**.
2. **Choose a tag**: `v1.0.0` → **Create new tag on publish**, **Target**: `main`.
3. **Release title**: `ZXSpin Lite 1.0.0 — ZX Spectrum 48K · 128K для браузера`.
4. **Describe this release**: вставьте текст из файла `RELEASE_NOTES.md`
   (раздел «Описание релиза»).
5. **Attach binaries**: перетащите `zxspin-standalone.html` (259 КБ) и
   `zxspin-lite.zip` (1,0 МБ).
6. **Set as the latest release** — отмечено. **Publish release**.

---

## Шаг 5. Проверка

1. Сайт открывается, `v1.0.0`, меню 128K, `↓` в меню ведёт по пунктам, ENTER входит.
2. Нажать букву — звук появляется (браузер включает аудио по первому касанию).
3. Скачать `zxspin-standalone.html` из релиза → двойной щелчок → работает без сервера.
4. Android/планшет: Chrome ⋮ → **Добавить на главный экран** → запускается с иконки,
   в самолётном режиме тоже.

---

## Если что-то не так

| Симптом | Что делать |
|---|---|
| `git` не найден в cmd | Перезапустить компьютер; при установке оставить `Git from the command line` |
| `fatal: not a git repository` | Не выполнен `cd /d C:\Projects\zxspin-lite` — перейдите в папку проекта |
| `Authentication failed` при push | Нужен токен вместо пароля (Б5) или проверьте, что скопировали `ghp_…` целиком |
| `remote origin already exists` | `git remote set-url origin https://github.com/ЛОГИН/zxspin-lite.git` |
| В репозитории нет папки `.github` | Скрытые файлы не попали: в GitHub Desktop проверьте их в **Changes**; через сайт добавьте вручную (**Add file → Create new file**, путь `.github/workflows/pages.yml`) |
| Actions: `Deploy to GitHub Pages` упал | В Settings → Pages не выбран источник **GitHub Actions** |
| Сайт 404 | Пуш не в ветку `main`: `git branch -M main` → `git push -u origin main` |
| Pages не включается | Репозиторий приватный — нужен **Public** |
| Открывается старая версия | Кэш service worker: Ctrl+F5; на планшете закрыть и открыть вкладку |
| 128K не работает офлайн | Один раз открыть сайт с интернетом: `sw.js` дозагрузит `roms/128.rom.js` |
| Токен не копируется | Кнопка копирования рядом со строкой `ghp_…`; токен показывается один раз, иначе создайте новый |

---

## Что дальше (по желанию)

- Правки: изменили файлы → в GitHub Desktop вкладка **Changes** → **Commit to main** →
  **Push origin**. Сайт обновится сам за минуту.
- Через консоль то же самое: `git add .` → `git commit -m "..."` → `git push`.
- Новая версия: поднимите номер в `index.html`, `sw.js`, `manifest.webmanifest`,
  пересоберите `python tools/build-standalone.py` (нужен Python; или соберите
  standalone вручную) и выпустите релиз `v1.0.1`.
