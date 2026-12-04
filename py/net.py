"""HTTP layer. Uses fetch() under Pyodide and urllib elsewhere (tests, tooling)."""

import json as _json
import sys
from urllib.parse import urlencode

from errors import HttpStatusError, NetworkError

IN_BROWSER = sys.platform == 'emscripten'


class Response:
    __slots__ = ('service', 'status_code', 'text')

    def __init__(self, service: str, status_code: int, text: str):
        self.service = service
        self.status_code = status_code
        self.text = text

    @property
    def is_success(self) -> bool:
        return 200 <= self.status_code < 300

    def json(self):
        return _json.loads(self.text)

    def raise_for_status(self) -> None:
        if not self.is_success:
            raise HttpStatusError(self.service, self.status_code, self.text)


async def _request_browser(method, url, body, headers, timeout) -> tuple[int, str]:
    from js import AbortSignal  # type: ignore
    from pyodide.http import pyfetch  # type: ignore

    kwargs = {'method': method, 'headers': headers, 'signal': AbortSignal.timeout(int(timeout * 1000))}
    if body is not None:
        kwargs['body'] = body
    r = await pyfetch(url, **kwargs)
    return r.status, await r.string()


def _request_urllib(method, url, body, headers, timeout) -> tuple[int, str]:
    from urllib.error import HTTPError
    from urllib.request import Request, urlopen

    data = body.encode() if isinstance(body, str) else body
    req = Request(url, data=data, headers={'User-Agent': 'osm-relatify-js (tests)', **headers}, method=method)  # noqa: S310
    try:
        with urlopen(req, timeout=timeout) as r:  # noqa: S310
            return r.status, r.read().decode()
    except HTTPError as e:
        return e.code, e.read().decode(errors='replace')


async def _default_transport(method, url, body, headers, timeout) -> tuple[int, str]:
    if IN_BROWSER:
        return await _request_browser(method, url, body, headers, timeout)
    import asyncio

    return await asyncio.to_thread(_request_urllib, method, url, body, headers, timeout)


# Tests replace this to record or replay traffic.
transport = _default_transport


async def request(
    service: str,
    method: str,
    url: str,
    *,
    params: dict | None = None,
    form: dict | None = None,
    content: str | None = None,
    headers: dict | None = None,
    timeout: float = 30,
) -> Response:
    headers = dict(headers or {})
    if params:
        url = f'{url}?{urlencode(params)}'
    body = content
    if form is not None:
        body = urlencode(form)
        headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'

    try:
        status_code, text = await transport(method, url, body, headers, timeout)
    except Exception as e:
        # Never include the exception text verbatim: it may contain the URL.
        raise NetworkError(service, type(e).__name__) from None
    return Response(service, status_code, text)
