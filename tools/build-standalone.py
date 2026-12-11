#!/usr/bin/env python3
"""Собирает zxspin-standalone.html: один файл со всем внутри.

Запуск из корня репозитория:  python3 tools/build-standalone.py
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS = [
    'roms/48.rom.js',
    'roms/128.rom.js',
    'js/z80.js',
    'js/machine.js',
    'js/sound.js',
    'js/app.js',
]


def inline_scripts(html: str) -> str:
    for rel in SCRIPTS:
        body = (ROOT / rel).read_text(encoding='utf-8')
        pattern = r'<script src="%s\?v=[^"]*"></script>' % re.escape(rel)
        replacement = '<script>\n' + body + '\n</script>'
        html, n = re.subn(pattern, lambda m, r=replacement: r, html)
        if n == 0:
            print(f'  ! не найден тег для {rel}', file=sys.stderr)
    return html


def main() -> int:
    html = (ROOT / 'index.html').read_text(encoding='utf-8')
    css = (ROOT / 'css' / 'app.css').read_text(encoding='utf-8')

    html = re.sub(
        r'<link rel="stylesheet" href="css/app\.css\?v=[^"]*">',
        lambda m: '<style>\n' + css + '\n</style>',
        html,
    )
    html = inline_scripts(html)

    # офлайн-файлу не нужны манифест и service worker
    html = re.sub(r'<link rel="manifest"[^>]*>', '', html)
    html = re.sub(r"if \('serviceWorker' in navigator\) \{.*?\n  \}\n", '', html, flags=re.S)

    out = ROOT / 'zxspin-standalone.html'
    out.write_text(html, encoding='utf-8')

    external = html.count('src="http') + html.count('href="http')
    print(f'готово: {out.name} — {len(html.encode()) / 1024:.0f} КБ, внешних ссылок: {external}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
