class ApiError(Exception):
    """An error with an HTTP-like status code and a message that is safe to show to the user."""

    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


class HttpStatusError(Exception):
    """A remote server answered with an error status.

    The URL is deliberately not part of the message: endpoints can be private.
    """

    def __init__(self, service: str, status_code: int, text: str = ''):
        super().__init__(f'{service} responded with status {status_code}')
        self.service = service
        self.status_code = status_code
        self.text = text


class NetworkError(Exception):
    """A request did not produce a response (connection failure, CORS, timeout)."""

    def __init__(self, service: str, reason: str):
        super().__init__(f'{service} request failed: {reason}')
        self.service = service
        self.reason = reason
