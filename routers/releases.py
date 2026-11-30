import json
import logging
from typing import Any, Dict, List

from fastapi import APIRouter, Depends, HTTPException

from routers.auth import get_current_user
from storage.connection import get_db_connection

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/releses", tags=["Releases & Updates"])

@router.get("/announcements")
def get_user_release_announcements(
    current_user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    user_id = current_user["user_id"]
    connection = None
    cursor = None
    try:
        connection = get_db_connection()
        cursor = connection.cursor(dictionary=True, buffered=True)

        # Auto-enroll user into any newly published releases (idempotent via UNIQUE key)
        cursor.execute(
            """
            INSERT IGNORE INTO user_release_notifications (user_id, release_id)
            SELECT %s, release_id
            FROM app_releases
            WHERE is_published = 1
            """,
            (user_id,),
        )
        connection.commit()

        cursor.execute(
            """
            SELECT
                r.release_id,
                r.version_code,
                r.title,
                r.summary,
                r.feature_highlights,
                r.published_at,
                urn.is_read,
                urn.read_at
            FROM user_release_notifications urn
            JOIN app_releases r ON urn.release_id = r.release_id
            WHERE urn.user_id = %s AND r.is_published = 1
            ORDER BY r.published_at DESC, r.release_id DESC
            LIMIT 10
            """,
            (user_id,),
        )
        rows: List[Dict[str, Any]] = cursor.fetchall()

        items: List[Dict[str, Any]] = []
        unread_count = 0

        for row in rows:
            highlights = row.get("feature_highlights")
            if isinstance(highlights, str):
                try:
                    highlights = json.loads(highlights)
                except Exception:
                    highlights = []

            is_read = bool(row.get("is_read"))
            if not is_read:
                unread_count += 1

            items.append(
                {
                    "release_id": row["release_id"],
                    "version_code": row["version_code"],
                    "title": row["title"],
                    "summary": row["summary"],
                    "feature_highlights": highlights or [],
                    "published_at": str(row["published_at"]) if row.get("published_at") else None,
                    "is_read": is_read,
                    "read_at": str(row["read_at"]) if row.get("read_at") else None,
                }
            )

        return {
            "unread_count": unread_count,
            "announcements": items,
        }

    except Exception:
        if connection:
            connection.rollback()
        logger.exception("Failed to load release announcements for user_id=%s", user_id)
        raise HTTPException(
            status_code=500,
            detail="Unable to load app updates right now.",
        )
    finally:
        if cursor:
            cursor.close()
        if connection and connection.is_connected():
            connection.close()


@router.patch("/{release_id}/read")
def mark_release_read(
    release_id: int,
    current_user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    user_id = current_user["user_id"]
    connection = None
    cursor = None
    try:
        connection = get_db_connection()
        cursor = connection.cursor()
        cursor.execute(
            """
            UPDATE user_release_notifications
            SET is_read = 1, read_at = NOW()
            WHERE user_id = %s AND release_id = %s
            """,
            (user_id, release_id),
        )
        connection.commit()

        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="Release notification not found.")

        return {"message": "Marked as read", "release_id": release_id}

    except HTTPException:
        raise
    except Exception:
        if connection:
            connection.rollback()
        logger.exception(
            "Failed to mark release_id=%s as read for user_id=%s", release_id, user_id
        )
        raise HTTPException(
            status_code=500,
            detail="Unable to update release notification status.",
        )
    finally:
        if cursor:
            cursor.close()
        if connection and connection.is_connected():
            connection.close()

@router.patch("/read-all")
def mark_all_releases_read(
    current_user: dict = Depends(get_current_user),
) -> Dict[str, Any]:
    user_id = current_user["user_id"]
    connection = None
    cursor = None
    try:
        connection = get_db_connection()
        cursor = connection.cursor()
        cursor.execute(
            """
            UPDATE user_release_notifications
            SET is_read = 1, read_at = NOW()
            WHERE user_id = %s AND is_read = 0
            """,
            (user_id,),
        )
        connection.commit()
        return {"message": "All release notifications marked as read", "updated": cursor.rowcount}

    except Exception:
        if connection:
            connection.rollback()
        logger.exception("Failed to mark all releases read for iser_id=%s", user_id)
        raise HTTPException(
            status_code=500,
            detail="Unable to update release notifications.",
        )
    finally:
        if cursor:
            cursor.close()
        if connection and connection.is_connected():
            connection.close()