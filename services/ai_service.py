import json
import logging
import os
import time
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Literal, Optional

from dotenv import load_dotenv
from google import genai
from google.genai import types
from google.genai.errors import APIError
from pydantic import BaseModel, Field

from storage.connection import get_db_connection
from storage.goals_storage import list_user_goals
from storage.occurrences_storage import fetch_habit_analytics

load_dotenv(override=False)
logger = logging.getLogger(__name__)

GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip() or "gemini-2.5-flash"
GEMINI_FALLBACK_MODELS: List[str] = list(
    dict.fromkeys(
        [
            GEMINI_MODEL,
            "gemini-2.5-flash",
            "gemini-2.5-flash-lite",
        ]
    )
)
TRANSIENT_HTTP_CODES = {429, 500, 502, 503, 504}

DayOfWeekLiteral = Literal[
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
]


class AIServiceError(Exception):
    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


# ==========================================
# Stage 1: AI Coach Insights Models
# ==========================================
class CoachInsightsRequest(BaseModel):
    days: Literal[7, 14, 30, 90] = 30


class HabitRecommendation(BaseModel):
    habit_name: str = Field(
        description="Exact name of the habit from the user's analytics data"
    )
    issue_detected: str = Field(
        description="Specific pattern or friction observed in the data"
    )
    actionable_tip: str = Field(
        description="Concrete, realistic schedule or routine adjustment the user can apply immediately"
    )


class CoachInsightsResponse(BaseModel):
    headline: str = Field(
        description="One punchy sentence summarizing overall habit momentum in this timeframe"
    )
    biggest_win: str = Field(
        description="Specific strength or streak achievement backed by the user's actual numbers"
    )
    primary_bottleneck: str = Field(
        description="Main pattern or friction point hurting consistency in this period"
    )
    recommendations: List[HabitRecommendation] = Field(
        description="2 to 3 targeted, data-backed recommendations for specific habits"
    )
    focus_for_tomorrow: str = Field(
        description="One concrete, highest-leverage priority for tomorrow"
    )


# ==========================================
# Stage 2: Natural-Language Habit & Schedule Models
# ==========================================
class ParseHabitRequest(BaseModel):
    prompt: str = Field(..., min_length=3, max_length=500)


class ParsedScheduleSlot(BaseModel):
    day_of_week: DayOfWeekLiteral = Field(
        description="Day of the week for this recurring schedule slot"
    )
    start_time: str = Field(
        description="24-hour start time formatted strictly as HH:MM (e.g., '06:30' or '18:00')"
    )
    end_time: Optional[str] = Field(
        default=None,
        description="24-hour end time formatted strictly as HH:MM if an explicit end time was given, otherwise null",
    )
    duration_minutes: Optional[int] = Field(
        default=None,
        description="Duration in minutes (1 to 1439) if a duration was specified or no end_time was given (default 30)",
    )
    reminder_minutes_before: Optional[int] = Field(
        default=15,
        description="Minutes before start_time to send a reminder (e.g., 0, 5, 10, 15, 30, 60), or null if no reminder",
    )


class ParsedHabitResponse(BaseModel):
    habit_name: str = Field(
        description="Concise, clean title for the habit (e.g., 'Gym Workout', 'Read 20 Pages')"
    )
    description: Optional[str] = Field(
        default=None,
        description="Optional short details extracted from the prompt",
    )
    priority: Literal["High", "Medium", "Low"] = Field(
        default="Medium",
        description="Inferred priority: High if urgent/important/core, Low if optional/casual, otherwise Medium",
    )
    matched_category_id: Optional[int] = Field(
        default=None,
        description="category_id from the user's existing categories list if one clearly matches, otherwise null",
    )
    suggested_category_name: Optional[str] = Field(
        default=None,
        description="Short category name suggestion only if matched_category_id is null and a clear domain applies",
    )
    schedules: List[ParsedScheduleSlot] = Field(
        default_factory=list,
        description="List of recurring weekly schedule slots extracted from the prompt",
    )


# ==========================================
# Stage 3: Smart Friction Nudge & One-Tap Fix Models
# ==========================================
class _NudgeProposalLLM(BaseModel):
    schedule_id: int = Field(
        description="Exact schedule_id from the candidate habit's active_schedules list to adjust"
    )
    nudge_title: str = Field(
        description="Short 4-7 word alert title (e.g., 'Evening Gym keeps getting skipped')"
    )
    reason_summary: str = Field(
        description="One concise sentence explaining the friction pattern seen in the last 14 days"
    )
    proposed_start_time: str = Field(
        description="Recommended new 24-hour start time as HH:MM (e.g., '07:00')"
    )
    proposed_end_time: Optional[str] = Field(
        default=None,
        description="Recommended new 24-hour end time as HH:MM if using end_time, otherwise null",
    )
    proposed_duration_minutes: Optional[int] = Field(
        default=None,
        description="Recommended duration in minutes (1 to 1439) if proposed_end_time is null, otherwise null",
    )
    action_button_label: str = Field(
        description="Short action label (e.g., 'Move Mon 19:00 → 07:30' or 'Shorten to 30 mins')"
    )


class ScheduleNudgeResponse(BaseModel):
    has_nudge: bool
    habit_id: Optional[int] = None
    habit_name: Optional[str] = None
    schedule_id: Optional[int] = None
    day_of_week: Optional[str] = None
    nudge_title: Optional[str] = None
    reason_summary: Optional[str] = None
    proposed_start_time: Optional[str] = None
    proposed_end_time: Optional[str] = None
    proposed_duration_minutes: Optional[int] = None
    action_button_label: Optional[str] = None


# ==========================================
# Gemini Client & Resilient Retry Helper
# ==========================================
def _get_gemini_client() -> genai.Client:
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise AIServiceError(
            "AI service is not configured on the server (missing GEMINI_API_KEY).",
            status_code=503,
        )
    return genai.Client(api_key=api_key)


def _generate_with_retry_and_fallback(
    client: genai.Client,
    *,
    contents: str,
    config: types.GenerateContentConfig,
    operation_label: str,
    attempts_per_model: int = 2,
):
    """
    Calls Gemini with automatic retry + exponential backoff on transient 429/5xx
    overload errors, and automatically falls back across GEMINI_FALLBACK_MODELS.
    """
    last_api_error: Optional[APIError] = None

    for model_idx, model_name in enumerate(GEMINI_FALLBACK_MODELS):
        for attempt in range(1, attempts_per_model + 1):
            try:
                response = client.models.generate_content(
                    model=model_name,
                    contents=contents,
                    config=config,
                )
                if model_idx > 0 or attempt > 1:
                    logger.info(
                        "Gemini %s succeeded on model=%s (attempt %d/%d)",
                        operation_label,
                        model_name,
                        attempt,
                        attempts_per_model,
                    )
                return response
            except APIError as exc:
                last_api_error = exc
                status_code = getattr(exc, "code", None)
                is_transient = status_code in TRANSIENT_HTTP_CODES
                is_not_found = status_code == 404

                if is_transient and attempt < attempts_per_model:
                    backoff_seconds = 1.2 * attempt
                    logger.warning(
                        "Transient Gemini %s error (code=%s) on model=%s attempt %d/%d; retrying in %.1fs",
                        operation_label,
                        status_code,
                        model_name,
                        attempt,
                        attempts_per_model,
                        backoff_seconds,
                    )
                    time.sleep(backoff_seconds)
                    continue

                if is_transient or is_not_found:
                    logger.warning(
                        "Switching fallback model after Gemini %s error (code=%s) on model=%s",
                        operation_label,
                        status_code,
                        model_name,
                    )
                    break

                # Non-retryable client error (e.g., 400/401/403)
                raise

    if last_api_error is not None:
        raise last_api_error
    raise RuntimeError(f"Gemini {operation_label} failed with no response.")


def _format_weekday(iso_date_str: str) -> str:
    try:
        return datetime.strptime(iso_date_str, "%Y-%m-%d").strftime("%A")
    except Exception:
        return ""


def _td_to_hhmm(val: Any) -> Optional[str]:
    if val is None:
        return None
    if isinstance(val, timedelta):
        total_seconds = int(val.total_seconds())
        hours = (total_seconds // 3600) % 24
        minutes = (total_seconds % 3600) // 60
        return f"{hours:02d}:{minutes:02d}"
    s = str(val)
    return s[:5] if len(s) >= 5 else s


def _fetch_user_categories(user_id: int) -> List[Dict[str, Any]]:
    connection = None
    cursor = None
    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True)
        cursor.execute(
            """
            SELECT category_id, category_name, description
            FROM categories
            WHERE user_id = %s AND deleted_at IS NULL
            ORDER BY category_name ASC
            """,
            (user_id,),
        )
        return cursor.fetchall()
    finally:
        if cursor:
            cursor.close()
        if connection and connection.is_connected():
            connection.close()


def _build_coach_context(user_id: int, days: int) -> Dict[str, Any]:
    analytics = fetch_habit_analytics(user_id=user_id, days=days)
    active_goals = list_user_goals(user_id=user_id, status_filter="Active")

    compact_streaks = [
        {
            "habit_name": h["habit_name"],
            "category": h["category_name"],
            "priority": h["priority"],
            "current_streak_days": h["current_streak"],
            "longest_streak_days": h["longest_streak"],
            "total_done": h["total_done"],
            "completion_rate_pct": h["completion_rate"],
        }
        for h in analytics.get("habit_streaks", [])
    ]

    raw_missed_skipped = analytics.get("missed_skipped_occurrences", [])[:15]
    compact_missed_skipped = [
        {
            "habit_name": item["habit_name"],
            "category": item["category_name"],
            "priority": item["priority"],
            "date": item["occurrence_date"],
            "weekday": _format_weekday(item["occurrence_date"]),
            "start_time": item.get("start_time"),
            "end_time": item.get("end_time"),
            "status": item["status"],
            "is_auto_skipped": item["is_auto_skipped"],
        }
        for item in raw_missed_skipped
    ]

    compact_goals = [
        {
            "goal_name": g["goal_name"],
            "progress_percentage": g["progress_percentage"],
            "end_date": g.get("end_date"),
            "linked_habits_count": g.get("linked_habits_count", 0),
        }
        for g in active_goals
    ]

    return {
        "window_days": analytics.get("days", days),
        "date_range": {
            "start_date": analytics.get("start_date"),
            "end_date": analytics.get("end_date"),
        },
        "summary": analytics.get("summary", {}),
        "habit_streaks": compact_streaks,
        "category_breakdown": analytics.get("category_breakdown", []),
        "recent_missed_or_skipped": compact_missed_skipped,
        "active_goals": compact_goals,
    }


def generate_coach_insights(user_id: int, days: int = 30) -> CoachInsightsResponse:
    client = _get_gemini_client()
    context_payload = _build_coach_context(user_id=user_id, days=days)

    summary = context_payload.get("summary", {})
    if summary.get("total_scheduled", 0) == 0 and not context_payload.get("habit_streaks"):
        return CoachInsightsResponse(
            headline="No scheduled habit history yet in this window—ready to build momentum.",
            biggest_win="You have set up your Habit Tracker and are ready to log your first streak.",
            primary_bottleneck="There are zero scheduled occurrences in this timeframe to analyze.",
            recommendations=[
                HabitRecommendation(
                    habit_name="First Daily Habit",
                    issue_detected="No active habit schedules generated in this period",
                    actionable_tip="Create 1–2 small habits with fixed start times and complete them today to kick off your streak.",
                )
            ],
            focus_for_tomorrow="Complete at least one scheduled habit tomorrow morning to start your first streak.",
        )

    system_prompt = (
        "You are an insightful, candid habit and performance coach inside a personal Habit Tracker app. "
        "Analyze the user's real habit metrics, streaks, active goals, and missed/auto-skipped occurrences.\n\n"
        "Strict Rules:\n"
        "1. Ground every observation and number strictly in the JSON payload provided. Never invent or guess stats.\n"
        "2. Pay special attention to `is_auto_skipped: true` entries—these mean an occurrence went unattended for 24 hours "
        "after its scheduled end time. Treat them as schedule-timing, duration, or evening-fatigue friction rather than laziness, "
        "and recommend concrete schedule adjustments (such as shifting time of day or shortening duration).\n"
        "3. Connect habit consistency to `active_goals` where relevant so the user sees how daily execution drives goal progress.\n"
        "4. Keep every field crisp, practical, and scannable on a mobile screen."
    )

    user_prompt = (
        "Analyze this user's habit performance data and return structured coaching insights:\n"
        f"{json.dumps(context_payload, default=str)}"
    )

    try:
        response = _generate_with_retry_and_fallback(
            client,
            contents=user_prompt,
            config=types.GenerateContentConfig(
                system_instruction=system_prompt,
                response_mime_type="application/json",
                response_schema=CoachInsightsResponse,
                temperature=0.4,
            ),
            operation_label="coach_insights",
        )
    except APIError as exc:
        logger.error("Gemini API error during coach insights generation: %s", exc)
        if getattr(exc, "code", None) in (429, 503, 504):
            raise AIServiceError(
                "Google AI is experiencing high traffic right now. Please try again in a few seconds.",
                status_code=503,
            ) from exc
        raise AIServiceError(
            "The AI coach is temporarily unavailable. Please try again in a moment.",
            status_code=502,
        ) from exc
    except Exception as exc:
        logger.exception("Unexpected error calling Gemini API")
        raise AIServiceError(
            "Failed to generate AI coaching insights.",
            status_code=502,
        ) from exc

    if not response.text:
        raise AIServiceError("AI model returned an empty response.", status_code=502)

    try:
        return CoachInsightsResponse.model_validate_json(response.text)
    except Exception as exc:
        logger.error("Failed to validate Gemini JSON output: %s", response.text)
        raise AIServiceError("Received malformed structured output from AI.", status_code=502) from exc


# ==========================================
# Stage 2: Natural-Language Habit Parser
# ==========================================
def parse_habit_from_text(user_id: int, prompt_text: str) -> ParsedHabitResponse:
    client = _get_gemini_client()
    categories = _fetch_user_categories(user_id=user_id)

    system_prompt = (
        "You are a structured habit & schedule parser for a Habit Tracker application. "
        "Extract a clean habit definition and recurring weekly schedule slots from the user's natural-language prompt.\n\n"
        "Rules:\n"
        "1. `habit_name`: Keep it short, clear, and action-oriented (2–5 words). Put extra context into `description`.\n"
        "2. Category matching: Compare the habit against the provided `existing_categories` list. "
        "If an existing category is a strong semantic fit, set `matched_category_id` to its exact integer `category_id` "
        "and leave `suggested_category_name` null. Only populate `suggested_category_name` if no existing category fits.\n"
        "3. Days of week: Expand shorthand like 'weekdays' -> Monday..Friday, 'weekends' -> Saturday, Sunday, "
        "'every day' / 'daily' -> all 7 days.\n"
        "4. Times: Always output 24-hour 'HH:MM' format (e.g., '6:30 AM' -> '06:30', '8 pm' -> '20:00').\n"
        "5. End time vs Duration:\n"
        "   - If the user gives both start and end time (e.g., '6:30 AM to 8:00 AM'), set `end_time` to '08:00' and `duration_minutes` to null.\n"
        "   - If the user gives only a duration (e.g., 'for 45 mins') or no end time, set `end_time` to null and `duration_minutes` to that integer (default 30 if unspecified).\n"
        "6. Reminders: Map reminder phrases to minutes before start (e.g., '30 min reminder' -> 30, '1 hour before' -> 60, "
        "'at start time' -> 0, 'no reminder' -> null). Default to 15 if not mentioned.\n"
        "7. If the user mentions no days or times at all, return an empty `schedules` list."
    )

    user_prompt = (
        f"Existing user categories:\n{json.dumps(categories, default=str)}\n\n"
        f"User prompt:\n{prompt_text.strip()}"
    )

    try:
        response = _generate_with_retry_and_fallback(
            client,
            contents=user_prompt,
            config=types.GenerateContentConfig(
                system_instruction=system_prompt,
                response_mime_type="application/json",
                response_schema=ParsedHabitResponse,
                temperature=0.2,
            ),
            operation_label="habit_parser",
        )
    except APIError as exc:
        logger.error("Gemini API error during habit parsing: %s", exc)
        if getattr(exc, "code", None) in (429, 503, 504):
            raise AIServiceError(
                "Google AI is experiencing high traffic right now. Please try again in a few seconds.",
                status_code=503,
            ) from exc
        raise AIServiceError(
            "AI habit parser is temporarily unavailable. Please try again in a moment.",
            status_code=502,
        ) from exc
    except Exception as exc:
        logger.exception("Unexpected error calling Gemini API for habit parsing")
        raise AIServiceError(
            "Failed to parse habit from text.",
            status_code=502,
        ) from exc

    if not response.text:
        raise AIServiceError("AI model returned an empty response.", status_code=502)

    try:
        parsed = ParsedHabitResponse.model_validate_json(response.text)
    except Exception as exc:
        logger.error("Failed to validate parsed habit JSON: %s", response.text)
        raise AIServiceError("Received malformed structured output from AI.", status_code=502) from exc

    valid_cat_ids = {c["category_id"] for c in categories}
    if parsed.matched_category_id not in valid_cat_ids:
        parsed.matched_category_id = None

    return parsed


# ==========================================
# Stage 3: Smart Friction Nudge & One-Tap Schedule Fix
# ==========================================
def _find_top_friction_habit(user_id: int) -> Optional[Dict[str, Any]]:
    """
    Deterministic SQL Gate: Finds the highest-friction active habit over the past 14 days
    (>= 2 missed/skipped/carried-over occurrences) that has at least 1 active schedule slot.
    Returns None if no friction threshold is met so zero Gemini tokens are spent.
    """
    connection = None
    cursor = None
    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True, buffered=True)
        cutoff = date.today() - timedelta(days=14)

        cursor.execute(
            """
            SELECT
                o.habit_id,
                MAX(o.habit_name_snapshot) AS habit_name,
                COUNT(*) AS friction_count,
                SUM(CASE WHEN o.status = 'Skipped' THEN 1 ELSE 0 END) AS skipped_count,
                SUM(CASE WHEN o.status = 'Not Done' THEN 1 ELSE 0 END) AS missed_count,
                SUM(CASE WHEN o.status = 'Carried Over' THEN 1 ELSE 0 END) AS carried_count
            FROM habit_occurrences o
            JOIN habits h ON o.habit_id = h.habit_id
            WHERE o.user_id = %s
              AND h.deleted_at IS NULL
              AND o.occurrence_date >= %s
              AND o.status IN ('Skipped', 'Not Done', 'Carried Over')
            GROUP BY o.habit_id
            HAVING friction_count >= 2
            ORDER BY friction_count DESC
            LIMIT 1
            """,
            (user_id, cutoff),
        )
        candidate = cursor.fetchone()
        if not candidate:
            return None

        habit_id = candidate["habit_id"]

        # Fetch the habit's active schedule slots
        cursor.execute(
            """
            SELECT schedule_id, day_of_week, start_time, end_time, duration_minutes
            FROM habit_schedule
            WHERE habit_id = %s AND status = 'Active'
            ORDER BY FIELD(day_of_week, 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'),
                     start_time ASC
            """,
            (habit_id,),
        )
        active_schedules = [
            {
                "schedule_id": s["schedule_id"],
                "day_of_week": s["day_of_week"],
                "start_time": _td_to_hhmm(s.get("start_time")),
                "end_time": _td_to_hhmm(s.get("end_time")),
                "duration_minutes": s.get("duration_minutes"),
            }
            for s in cursor.fetchall()
        ]
        if not active_schedules:
            return None

        # Fetch recent friction occurrences for temporal context
        cursor.execute(
            """
            SELECT occurrence_date, start_time, end_time, duration_minutes, status
            FROM habit_occurrences
            WHERE user_id = %s
              AND habit_id = %s
              AND occurrence_date >= %s
              AND status IN ('Skipped', 'Not Done', 'Carried Over')
            ORDER BY occurrence_date DESC
            LIMIT 8
            """,
            (user_id, habit_id, cutoff),
        )
        recent_events = [
            {
                "date": str(ev["occurrence_date"]),
                "weekday": _format_weekday(str(ev["occurrence_date"])),
                "start_time": _td_to_hhmm(ev.get("start_time")),
                "end_time": _td_to_hhmm(ev.get("end_time")),
                "duration_minutes": ev.get("duration_minutes"),
                "status": ev["status"],
            }
            for ev in cursor.fetchall()
        ]

        # Also fetch other active schedules across the week so Gemini avoids obvious collisions
        cursor.execute(
            """
            SELECT s.day_of_week, h.habit_name, s.start_time, s.end_time, s.duration_minutes
            FROM habit_schedule s
            JOIN habits h ON s.habit_id = h.habit_id
            WHERE h.user_id = %s AND h.deleted_at IS NULL AND s.status = 'Active' AND s.habit_id != %s
            """,
            (user_id, habit_id),
        )
        busy_windows = [
            {
                "day_of_week": b["day_of_week"],
                "habit_name": b["habit_name"],
                "start_time": _td_to_hhmm(b.get("start_time")),
                "end_time": _td_to_hhmm(b.get("end_time")),
                "duration_minutes": b.get("duration_minutes"),
            }
            for b in cursor.fetchall()
        ]

        return {
            "habit_id": habit_id,
            "habit_name": candidate["habit_name"],
            "stats_14d": {
                "friction_count": int(candidate["friction_count"]),
                "skipped_count": int(candidate["skipped_count"] or 0),
                "missed_count": int(candidate["missed_count"] or 0),
                "carried_count": int(candidate["carried_count"] or 0),
            },
            "active_schedules": active_schedules,
            "recent_friction_events": recent_events,
            "other_busy_windows": busy_windows,
        }
    finally:
        if cursor:
            cursor.close()
        if connection and connection.is_connected():
            connection.close()


def generate_schedule_nudge(user_id: int) -> ScheduleNudgeResponse:
    """
    Generates a proactive, 1-tap schedule adjustment nudge if a habit has repeated
    friction in the last 14 days. Returns `has_nudge=False` without calling Gemini
    when no friction threshold is crossed.
    """
    friction_data = _find_top_friction_habit(user_id=user_id)
    if not friction_data:
        return ScheduleNudgeResponse(has_nudge=False)

    client = _get_gemini_client()

    system_prompt = (
        "You are a proactive schedule-optimization assistant inside a Habit Tracker app. "
        "The user has repeatedly missed, skipped, or carried over a habit in the past 14 days. "
        "Propose ONE realistic, high-impact adjustment to ONE of that habit's existing `active_schedules` slots.\n\n"
        "Strict Rules:\n"
        "1. `schedule_id` MUST be an exact integer `schedule_id` from `active_schedules`.\n"
        "2. Check `other_busy_windows` on that slot's `day_of_week` and pick a time that does NOT collide with existing habits.\n"
        "3. `proposed_start_time` must be 24-hour 'HH:MM'.\n"
        "4. Either set `proposed_end_time` ('HH:MM') with `proposed_duration_minutes: null`, OR set `proposed_duration_minutes` (1..1439) with `proposed_end_time: null`—never both.\n"
        "5. Keep `nudge_title`, `reason_summary`, and `action_button_label` crisp and encouraging."
    )

    user_prompt = f"Habit friction & schedule context:\n{json.dumps(friction_data, default=str)}"

    try:
        response = _generate_with_retry_and_fallback(
            client,
            contents=user_prompt,
            config=types.GenerateContentConfig(
                system_instruction=system_prompt,
                response_mime_type="application/json",
                response_schema=_NudgeProposalLLM,
                temperature=0.3,
            ),
            operation_label="schedule_nudge",
        )
    except APIError as exc:
        logger.warning("Gemini API unavailable for schedule nudge: %s", exc)
        return ScheduleNudgeResponse(has_nudge=False)
    except Exception:
        logger.exception("Unexpected error generating schedule nudge")
        return ScheduleNudgeResponse(has_nudge=False)

    if not response.text:
        return ScheduleNudgeResponse(has_nudge=False)

    try:
        proposal = _NudgeProposalLLM.model_validate_json(response.text)
    except Exception:
        logger.warning("Malformed schedule nudge JSON from Gemini: %s", response.text)
        return ScheduleNudgeResponse(has_nudge=False)

    schedule_map = {s["schedule_id"]: s for s in friction_data["active_schedules"]}
    target_slot = schedule_map.get(proposal.schedule_id)
    if not target_slot:
        return ScheduleNudgeResponse(has_nudge=False)

    # Normalize mutual exclusivity between proposed_end_time and proposed_duration_minutes
    end_time = proposal.proposed_end_time
    duration = proposal.proposed_duration_minutes
    if end_time and duration is not None:
        duration = None
    elif not end_time and duration is None:
        duration = target_slot.get("duration_minutes") or 30

    return ScheduleNudgeResponse(
        has_nudge=True,
        habit_id=friction_data["habit_id"],
        habit_name=friction_data["habit_name"],
        schedule_id=proposal.schedule_id,
        day_of_week=target_slot["day_of_week"],
        nudge_title=proposal.nudge_title,
        reason_summary=proposal.reason_summary,
        proposed_start_time=proposal.proposed_start_time,
        proposed_end_time=end_time,
        proposed_duration_minutes=duration,
        action_button_label=proposal.action_button_label,
    )