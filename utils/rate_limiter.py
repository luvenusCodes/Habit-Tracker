import time
from collections import defaultdict, deque
from threading import Lock
from fastapi import HTTPException, Request, status


class SlidingWindowRateLimiter:
    def __init__(self, max_requests: int, window_seconds: int):
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = Lock()

    def _extract_client_ip(self, request: Request) -> str:
        forwarded_for = request.headers.get("X-Forwarded-For")
        if forwarded_for:
            return forwarded_for.split(",")[0].strip()
        return request.client.host if request.client else "unknown"

    def check_key(self, key: str, custom_detail: str | None = None) -> None:
        now = time.monotonic()
        cutoff = now - self.window_seconds

        with self._lock:
            timestamps = self._hits[key]
            while timestamps and timestamps[0] <= cutoff:
                timestamps.popleft()

            if len(timestamps) >= self.max_requests:
                retry_after = max(1, int(self.window_seconds - (now - timestamps[0])))
                detail_msg = (
                    custom_detail.format(retry_after=retry_after)
                    if custom_detail
                    else f"Too many requests. Please try again in {retry_after} seconds."
                )
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail=detail_msg,
                    headers={"Retry-After": str(retry_after)},
                )

            timestamps.append(now)

    def __call__(self, request: Request) -> None:
        client_ip = self._extract_client_ip(request)
        key = f"{request.url.path}:{client_ip}"
        self.check_key(key)


class UserSlidingWindowRateLimiter(SlidingWindowRateLimiter):
    """
    Rate limiter keyed by authenticated user_id (with client IP fallback),
    preventing a single user from exhausting shared upstream AI quotas.
    """

    def check_user(self, request: Request, user_id: int | None) -> None:
        identity = f"user:{user_id}" if user_id is not None else f"ip:{self._extract_client_ip(request)}"
        key = f"{request.url.path}:{identity}"
        self.check_key(
            key,
            custom_detail="You're requesting AI insights too quickly. Please try again in {retry_after} seconds.",
        )


# Reusable dependency instances
login_rate_limiter = SlidingWindowRateLimiter(max_requests=10, window_seconds=300)   # 10 attempts / 5 min
otp_rate_limiter = SlidingWindowRateLimiter(max_requests=5, window_seconds=600)      # 5 OTP requests / 10 min
ai_rate_limiter = UserSlidingWindowRateLimiter(max_requests=5, window_seconds=60)    # 5 AI requests / 1 min