"""Resolve the Overpass endpoints to use when recording fixtures.

Order: OVERPASS_URL / OVERPASS_PRIMARY_URL, then .overpass-url in the repo
root; then OVERPASS_SECONDARY_URL, then .overpass-secondary-url; then public
servers.
The resolved URLs may be private: never print them.
"""

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
PUBLIC = (
    'https://overpass-api.de/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
)


def _read(path: Path) -> str | None:
    try:
        return path.read_text(encoding='utf-8').strip() or None
    except OSError:
        return None


def overpass_urls() -> list[str]:
    primary = (
        os.environ.get('OVERPASS_URL')
        or os.environ.get('OVERPASS_PRIMARY_URL')
        or _read(ROOT / '.overpass-url')
    )
    secondary = (
        os.environ.get('OVERPASS_SECONDARY_URL')
        or _read(ROOT / '.overpass-secondary-url')
    )
    urls = [u.strip() for u in (primary, secondary) if u and u.strip()]
    urls.extend(u for u in PUBLIC if u not in urls)
    return urls
