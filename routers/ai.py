import asyncio
import logging

from fastapi import APIRouter, Depends, HTTPException, Request

from routers.auth import get_current_user
from services.ai_service import (
    AIServiceError,
    CoachInsightsRequest,
    CoachInsightsResponse,
    ParseHabitRequest,
    ParsedHabitResponse,
    generate_coach_insights,
    parse_habit_from_text,
)
from utils.rate_limiter import ai_rate_limiter
from services.ai_service import ScheduleNudgeResponse, generate_schedule_nudge   

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/ai", tags=["AI Coach"])


def enforce_ai_rate_limit(
    request: Request,
    current_user: dict = Depends(get_current_user),
) -> dict:
    ai_rate_limiter.check_user(request, current_user.get("user_id"))
    return current_user


@router.post("/coach-insights", response_model=CoachInsightsResponse)
async def get_ai_coach_insights(
    payload: CoachInsightsRequest,
    current_user: dict = Depends(enforce_ai_rate_limit),
):
    try:
        insights = await asyncio.to_thread(
            generate_coach_insights,
            current_user["user_id"],
            payload.days,
        )
        return insights
    except AIServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message)
    except Exception:
        logger.exception(
            "Unexpected error generating AI coach insights for user_id=%s",
            current_user.get("user_id"),
        )
        raise HTTPException(
            status_code=500,
            detail="Unable to generate AI coaching insights right now.",
        )


@router.post("/parse-habit", response_model=ParsedHabitResponse)
async def parse_natural_language_habit(
    payload: ParseHabitRequest,
    current_user: dict = Depends(enforce_ai_rate_limit),
):
    try:
        parsed = await asyncio.to_thread(
            parse_habit_from_text,
            current_user["user_id"],
            payload.prompt,
        )
        return parsed
    except AIServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message)
    except Exception:
        logger.exception(
            "Unexpected error parsing habit text for user_id=%s",
            current_user.get("user_id"),
        )
        raise HTTPException(
            status_code=500,
            detail="Unable to parse habit prompt right now.",
        )

@router.get("/schedule-nudge", response_model=ScheduleNudgeResponse)
async def get_ai_schedule_nudge(
    current_user: dict = Depends(get_current_user),
):
    try:
        nudge = await asyncio.to_thread(
            generate_schedule_nudge,
            current_user["user_id"],
        )
        return nudge
    except Exception:
        logger.exception(
            "Unexpected error generating schedule nudge for user_id=%s",
            current_user.get("user_id"),
        )
        return ScheduleNudgeResponse(has_nudge=False)