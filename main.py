import asyncio
import logging
import os
import re
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from routers import ai, releases, auth, categories, goals, habits, notifications, occurrences, schedules, users
from storage.connection import get_db_connection
from storage.notifications_storage import evaluate_notifications_for_all_active_users

load_dotenv(override=False)

logger = logging.getLogger(__name__)

ENVIRONMENT = os.getenv("ENVIRONMENT", "development").lower()
raw_origins = os.getenv(
    "ALLOWED_ORIGINS",
    "http://localhost,http://localhost:5173,http://127.0.0.1,http://127.0.0.1:5173",
)
allowed_origins = [o.strip().rstrip("/") for o in raw_origins.split(",") if o.strip()]

SWEEP_INTERVAL_SECONDS = 900  # 15 minutes


async def _notification_sweep_loop():
    while True:
        try:
            processed = await asyncio.to_thread(evaluate_notifications_for_all_active_users)
            logger.info("Background notification sweep completed for %d user(s).", processed)
        except asyncio.CancelledError:
            break
        except Exception:
            logger.exception("Unhandled error in background notification sweep loop")
        await asyncio.sleep(SWEEP_INTERVAL_SECONDS)


@asynccontextmanager
async def lifespan(app: FastAPI):
    sweep_task = asyncio.create_task(_notification_sweep_loop())
    yield
    sweep_task.cancel()
    try:
        await sweep_task
    except asyncio.CancelledError:
        pass


app = FastAPI(
    title="Habit Tracker API",
    version="1.0.0",
    docs_url=None if ENVIRONMENT == "production" else "/docs",
    redoc_url=None if ENVIRONMENT == "production" else "/redoc",
    lifespan=lifespan,
)

SENSITIVE_DB_PATTERNS = re.compile(
    r"(mysql|sql syntax|1064|1451|1062|foreign key|duplicate entry|traceback|database error)",
    re.IGNORECASE,
)


def _cors_headers_for_request(request: Request) -> dict:
    origin = request.headers.get("origin", "")
    if origin in allowed_origins or (
        ENVIRONMENT != "production" and re.match(r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$", origin)
    ):
        return {
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Credentials": "true",
        }
    return {}


@app.exception_handler(StarletteHTTPException)
async def sanitized_http_exception_handler(request: Request, exc: StarletteHTTPException):
    raw_detail = exc.detail
    status_code = exc.status_code

    if isinstance(raw_detail, str):
        detail = raw_detail
        if SENSITIVE_DB_PATTERNS.search(detail):
            logger.error("Sanitized leaked DB error on %s %s: %s", request.method, request.url.path, detail)
            if "1062" in detail or "duplicate entry" in detail.lower():
                status_code = 400
                detail = "This record already exists."
            elif "1451" in detail or "foreign key" in detail.lower():
                status_code = 400
                detail = "Cannot complete this action because related records exist."
            else:
                status_code = 500
                detail = "An unexpected server error occurred. Please try again."
    else:
        # Preserve structured JSON payloads (e.g., SCHEDULE_COLLISION dict, 422 validation list)
        detail = raw_detail

    return JSONResponse(
        status_code=status_code,
        content={"detail": detail},
        headers=_cors_headers_for_request(request),
    )


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    logger.exception(
        "Unhandled server exception on %s %s",
        request.method,
        request.url.path,
    )
    return JSONResponse(
        status_code=500,
        content={
            "detail": "Something went wrong on our end😞. Please try again in a moment. "
        },
    )


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "geolocation=(), microphone=(), camera=()"
    if ENVIRONMENT == "production":
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return response


cors_kwargs = {
    "allow_origins": allowed_origins,
    "allow_credentials": True,
    "allow_methods": ["*"],
    "allow_headers": ["*"],
}

if ENVIRONMENT != "production":
    cors_kwargs["allow_origin_regex"] = r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$"

app.add_middleware(CORSMiddleware, **cors_kwargs)

app.include_router(auth.router)
app.include_router(habits.router)
app.include_router(categories.router, prefix="/categories", tags=["categories"])
app.include_router(users.router)
app.include_router(schedules.router)
app.include_router(occurrences.router)
app.include_router(goals.router)
app.include_router(notifications.router)
app.include_router(ai.router)
app.include_router(releases.router)

@app.get("/")
def root():
    return {"message": "Habit Tracker Backend API is running!"}


@app.get("/health")
def health_check():
    try:
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute("SELECT 1")
        cursor.fetchone()
        cursor.close()
        conn.close()
        return {"status": "ok", "database": "connected", "environment": ENVIRONMENT}
    except Exception:
        raise HTTPException(status_code=503, detail="Database connection unavailable")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        "main:app",
        host=os.getenv("HOST", "127.0.0.1"),
        port=int(os.getenv("PORT", "8000")),
        reload=(ENVIRONMENT != "production"),
    )