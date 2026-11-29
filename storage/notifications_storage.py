import logging
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
import mysql.connector

from storage.connection import get_db_connection
from utils.web_push import send_push_to_user

logger = logging.getLogger(__name__)


def _get_user_local_now(timezone_str: str | None) -> datetime:
    tz_name = (timezone_str or "").strip() or "Africa/Nairobi"
    try:
        tz = ZoneInfo(tz_name)
    except ZoneInfoNotFoundError:
        tz = ZoneInfo("UTC")
    return datetime.now(tz).replace(tzinfo=None)


def evaluate_and_sync_notifications(user_id: int) -> None:
    """
    Unified sweep for a user:
      1. Active occurrence_reminders whose minutes_before window before start_time has arrived
      2. Pending occurrences approaching 24h unhandled past scheduled_end_at (18h..24h warning)
      3. Pending occurrences past 24h unhandled past scheduled_end_at -> auto-mark Skipped + notify
      4. Carry-forward limit warning (carry_forward_attempt >= 2)
      5. Daily digest reminder at user_settings.reminder_time
      6. Active goals >= 75% progress

    Dispatches Stage 2 off-app mobile Web Push notifications for every newly
    inserted alert after the database transaction commits.
    """
    connection = None
    cursor = None
    pending_pushes: list[dict] = []

    try:
        connection = get_db_connection()
        if not connection:
            return
        cursor = connection.cursor(dictionary=True, buffered=True)

        # Fetch user preferences
        cursor.execute(
            """
            SELECT email_notifications, push_notifications, reminder_time, timezone
            FROM user_settings
            WHERE user_id = %s
            """,
            (user_id,),
        )
        settings = cursor.fetchone() or {}
        local_now = _get_user_local_now(settings.get("timezone"))
        reminders_enabled = bool(settings.get("push_notifications", True)) or bool(
            settings.get("email_notifications", True)
        )

        def insert_notification(
            *,
            notif_type: str,
            title: str,
            message: str,
            target_tab: str = "dashboard",
            priority: str = "normal",
            dedupe_key: str | None = None,
            occurrence_id: int | None = None,
            reminder_id: int | None = None,
        ):
            cursor.execute(
                """
                INSERT IGNORE INTO notifications (
                    user_id, occurrence_id, reminder_id, type, title, message,
                    target_tab, priority, dedupe_key
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    user_id,
                    occurrence_id,
                    reminder_id,
                    notif_type,
                    title,
                    message,
                    target_tab,
                    priority,
                    dedupe_key,
                ),
            )
            if cursor.rowcount == 1:
                pending_pushes.append(
                    {
                        "title": title,
                        "body": message,
                        "target_tab": target_tab,
                        "notification_id": cursor.lastrowid,
                    }
                )

        # 1. Per-occurrence reminders from occurrence_reminders (anchored on start_time)
        if reminders_enabled:
            cursor.execute(
                """
                SELECT
                    r.reminder_id,
                    r.occurrence_id,
                    r.minutes_before,
                    h.habit_name AS habit_title,
                    ho.occurrence_date,
                    ho.start_time
                FROM occurrence_reminders r
                INNER JOIN habit_occurrences ho ON r.occurrence_id = ho.occurrence_id
                INNER JOIN habits h ON ho.habit_id = h.habit_id
                WHERE h.user_id = %s
                  AND h.deleted_at IS NULL
                  AND r.status = 'Active'
                  AND r.deleted_at IS NULL
                  AND ho.status = 'Pending'
                  AND TIMESTAMP(ho.occurrence_date, COALESCE(ho.start_time, '08:00:00'))
                      - INTERVAL COALESCE(r.minutes_before, 15) MINUTE <= %s
                  AND COALESCE(
                        ho.scheduled_end_at,
                        TIMESTAMP(ho.occurrence_date, COALESCE(ho.end_time, ho.start_time, '08:00:00'))
                      ) + INTERVAL 24 HOUR > %s
                """,
                (user_id, local_now, local_now),
            )
            for row in cursor.fetchall() or []:
                raw_mins = row.get("minutes_before")
                mins = int(raw_mins) if raw_mins is not None else 15

                if mins == 0:
                    msg = f"'{row['habit_title']}' is starting now. Stay consistent!"
                elif mins == 60:
                    msg = f"'{row['habit_title']}' is scheduled in 1 hour. Stay consistent!"
                else:
                    msg = f"'{row['habit_title']}' is scheduled in {mins} minutes. Stay consistent!"

                insert_notification(
                    notif_type="reminder",
                    title="Upcoming Habit Reminder",
                    message=msg,
                    target_tab="dashboard",
                    priority="normal",
                    dedupe_key=f"occ_reminder_{row['reminder_id']}",
                    occurrence_id=row["occurrence_id"],
                    reminder_id=row["reminder_id"],
                )

        # 2 & 3. Pending occurrences nearing 24h unhandled OR past 24h auto-skip (anchored on scheduled_end_at)
        cursor.execute(
            """
            SELECT
                ho.occurrence_id,
                ho.occurrence_date,
                ho.start_time,
                ho.end_time,
                ho.scheduled_end_at,
                ho.carry_forward_attempt,
                h.habit_name AS habit_title
            FROM habit_occurrences ho
            INNER JOIN habits h ON ho.habit_id = h.habit_id
            WHERE h.user_id = %s
              AND h.deleted_at IS NULL
              AND ho.status = 'Pending'
              AND COALESCE(
                    ho.scheduled_end_at,
                    TIMESTAMP(ho.occurrence_date, COALESCE(ho.end_time, ho.start_time, '08:00:00'))
                  ) <= %s - INTERVAL 18 HOUR
            """,
            (user_id, local_now),
        )
        aging_occurrences = cursor.fetchall() or []

        for occ in aging_occurrences:
            end_dt = occ.get("scheduled_end_at")
            if isinstance(end_dt, str):
                end_dt = datetime.fromisoformat(end_dt)
            elif end_dt is None:
                fallback_time = occ.get("end_time") or occ.get("start_time")
                if isinstance(fallback_time, timedelta):
                    total_secs = int(fallback_time.total_seconds())
                    hours, rem = divmod(total_secs, 3600)
                    minutes, seconds = divmod(rem, 60)
                    end_dt = datetime.combine(occ["occurrence_date"], datetime.min.time()).replace(
                        hour=hours, minute=minutes, second=seconds
                    )
                elif fallback_time is not None:
                    end_dt = datetime.combine(occ["occurrence_date"], fallback_time)
                else:
                    end_dt = datetime.combine(occ["occurrence_date"], datetime.min.time()).replace(hour=8)

            elapsed = local_now - end_dt

            if elapsed >= timedelta(hours=24):
                cursor.execute(
                    """
                    UPDATE habit_occurrences
                    SET status = 'Skipped',
                        final_score = 0.00,
                        reason = 'Auto-skipped (unattended > 24h)',
                        status_recorded_at = CURRENT_TIMESTAMP
                    WHERE occurrence_id = %s AND status = 'Pending'
                    """,
                    (occ["occurrence_id"],),
                )
                if cursor.rowcount == 1:
                    cursor.execute(
                        """
                        INSERT INTO occurrence_status_history
                            (occurrence_id, old_status, new_status, changed_by, changed_by_type, reason)
                        VALUES (%s, 'Pending', 'Skipped', %s, 'System', 'Auto-skipped (unattended > 24h)')
                        """,
                        (occ["occurrence_id"], user_id),
                    )
                insert_notification(
                    notif_type="auto_skipped",
                    title="Habit Auto-Skipped",
                    message=f"'{occ['habit_title']}' was automatically marked Skipped 24 hours after its scheduled end.",
                    target_tab="dashboard",
                    priority="normal",
                    dedupe_key=f"auto_skipped_occ_{occ['occurrence_id']}",
                    occurrence_id=occ["occurrence_id"],
                )
            elif elapsed >= timedelta(hours=18):
                hours_left = max(1, 24 - int(elapsed.total_seconds() // 3600))
                insert_notification(
                    notif_type="expiring_24h",
                    title="Action Needed Before Auto-Skip",
                    message=f"'{occ['habit_title']}' will auto-skip in ~{hours_left}h. Check in or carry it forward now.",
                    target_tab="dashboard",
                    priority="high",
                    dedupe_key=f"expiring_24h_occ_{occ['occurrence_id']}",
                    occurrence_id=occ["occurrence_id"],
                )

        # 4. Carry-forward limit warnings (2+ carry forwards)
        cursor.execute(
            """
            SELECT ho.occurrence_id, ho.carry_forward_attempt, h.habit_name AS habit_title
            FROM habit_occurrences ho
            INNER JOIN habits h ON ho.habit_id = h.habit_id
            WHERE h.user_id = %s
              AND h.deleted_at IS NULL
              AND ho.status = 'Pending'
              AND ho.carry_forward_attempt >= 2
            """,
            (user_id,),
        )
        for row in cursor.fetchall() or []:
            insert_notification(
                notif_type="carry_forward",
                title="Final Carry-Forward Warning",
                message=f"'{row['habit_title']}' has been carried forward {row['carry_forward_attempt']} times. Complete it today!",
                target_tab="dashboard",
                priority="high",
                dedupe_key=f"cf_warn_occ_{row['occurrence_id']}",
                occurrence_id=row["occurrence_id"],
            )

        # 5. Daily check-in digest once user's configured reminder_time has passed today
        if reminders_enabled:
            rem_time = settings.get("reminder_time")
            rem_hour, rem_min = 8, 0
            if isinstance(rem_time, timedelta):
                total_secs = int(rem_time.total_seconds())
                rem_hour, rem = divmod(total_secs, 3600)
                rem_min = rem // 60
            elif rem_time is not None:
                rem_hour, rem_min = rem_time.hour, rem_time.minute

            reminder_cutoff = local_now.replace(hour=rem_hour, minute=rem_min, second=0, microsecond=0)
            if local_now >= reminder_cutoff:
                today_date = local_now.date()
                cursor.execute(
                    """
                    SELECT COUNT(*) AS pending_count
                    FROM habit_occurrences ho
                    INNER JOIN habits h ON ho.habit_id = h.habit_id
                    WHERE h.user_id = %s
                      AND h.deleted_at IS NULL
                      AND ho.occurrence_date = %s
                      AND ho.status = 'Pending'
                    """,
                    (user_id, today_date),
                )
                pending_count = (cursor.fetchone() or {}).get("pending_count") or 0
                if pending_count > 0:
                    insert_notification(
                        notif_type="reminder",
                        title="Daily Check-In Reminder",
                        message=f"You have {pending_count} habit{'s' if pending_count > 1 else ''} lined up for today. Keep your streak alive!",
                        target_tab="dashboard",
                        priority="normal",
                        dedupe_key=f"daily_digest_{today_date.isoformat()}",
                    )

        # 6. Active goals >= 75% progress
        try:
            cursor.execute(
                """
                SELECT goal_id, title, current_value, target_value
                FROM goals
                WHERE user_id = %s
                  AND deleted_at IS NULL
                  AND status = 'Active'
                  AND target_value > 0
                  AND (current_value / target_value) >= 0.75
                """,
                (user_id,),
            )
            for g in cursor.fetchall() or []:
                pct = min(100, int(round((g["current_value"] / g["target_value"]) * 100)))
                insert_notification(
                    notif_type="goal_milestone",
                    title="Goal Within Reach",
                    message=f"You're {pct}% of the way to '{g['title']}' — almost there!",
                    target_tab="goals",
                    priority="normal",
                    dedupe_key=f"goal_{g['goal_id']}_75",
                )
        except mysql.connector.Error:
            pass

        connection.commit()

    except mysql.connector.Error as err:
        if connection:
            connection.rollback()
        pending_pushes.clear()
        logger.error("MySQL error in evaluate_and_sync_notifications: %s", err)
    finally:
        if cursor:
            cursor.close()
        if connection and connection.is_connected():
            connection.close()

    # Dispatch off-app mobile Web Push notifications after transaction commit
    for push_item in pending_pushes:
        send_push_to_user(
            user_id=user_id,
            title=push_item["title"],
            body=push_item["body"],
            target_tab=push_item["target_tab"],
            notification_id=push_item["notification_id"],
        )


def evaluate_notifications_for_all_active_users() -> int:
    """
    Runs evaluate_and_sync_notifications across all active users who either
    have active push subscriptions or pending habit occurrences.
    """
    connection = None
    cursor = None
    user_ids: list[int] = []

    try:
        connection = get_db_connection()
        if not connection:
            return 0
        cursor = connection.cursor(dictionary=True, buffered=True)
        cursor.execute(
            """
            SELECT DISTINCT u.user_id
            FROM users u
            WHERE EXISTS (
                SELECT 1 FROM push_subscriptions ps
                WHERE ps.user_id = u.user_id AND ps.deleted_at IS NULL
            )
            OR EXISTS (
                SELECT 1 FROM habit_occurrences ho
                INNER JOIN habits h ON ho.habit_id = h.habit_id
                WHERE h.user_id = u.user_id
                  AND h.deleted_at IS NULL
                  AND ho.status = 'Pending'
            )
            """
        )
        user_ids = [row["user_id"] for row in (cursor.fetchall() or [])]
    except mysql.connector.Error as err:
        logger.error("MySQL error fetching users for background notification sweep: %s", err)
        return 0
    finally:
        if cursor:
            cursor.close()
        if connection and connection.is_connected():
            connection.close()

    for uid in user_ids:
        try:
            evaluate_and_sync_notifications(uid)
        except Exception:
            logger.exception("Background notification sweep failed for user_id=%s", uid)

    return len(user_ids)


def get_active_notifications(user_id: int, limit: int = 50) -> list[dict]:
    connection = None
    cursor = None
    try:
        connection = get_db_connection()
        if not connection:
            return []
        cursor = connection.cursor(dictionary=True, buffered=True)
        cursor.execute(
            """
            SELECT
                notification_id,
                occurrence_id,
                reminder_id,
                type,
                title,
                message,
                target_tab,
                priority,
                is_read,
                created_at
            FROM notifications
            WHERE user_id = %s AND deleted_at IS NULL
            ORDER BY created_at DESC, notification_id DESC
            LIMIT %s
            """,
            (user_id, limit),
        )
        rows = cursor.fetchall() or []
        for row in rows:
            if isinstance(row.get("created_at"), datetime):
                row["created_at"] = row["created_at"].isoformat()
            row["is_read"] = bool(row.get("is_read"))
        return rows
    except mysql.connector.Error as err:
        logger.error("MySQL error in get_active_notifications: %s", err)
        return []
    finally:
        if cursor:
            cursor.close()
        if connection and connection.is_connected():
            connection.close()


def mark_notification_read(user_id: int, notification_id: int) -> bool:
    connection = None
    cursor = None
    try:
        connection = get_db_connection()
        if not connection:
            return False
        cursor = connection.cursor()
        cursor.execute(
            """
            UPDATE notifications
            SET is_read = TRUE, read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
            WHERE notification_id = %s AND user_id = %s AND deleted_at IS NULL
            """,
            (notification_id, user_id),
        )
        connection.commit()
        return cursor.rowcount > 0
    except mysql.connector.Error as err:
        if connection:
            connection.rollback()
        logger.error("MySQL error in mark_notification_read: %s", err)
        return False
    finally:
        if cursor:
            cursor.close()
        if connection and connection.is_connected():
            connection.close()


def mark_all_notifications_read(user_id: int) -> int:
    connection = None
    cursor = None
    try:
        connection = get_db_connection()
        if not connection:
            return 0
        cursor = connection.cursor()
        cursor.execute(
            """
            UPDATE notifications
            SET is_read = TRUE, read_at = CURRENT_TIMESTAMP
            WHERE user_id = %s AND deleted_at IS NULL AND is_read = FALSE
            """,
            (user_id,),
        )
        connection.commit()
        return cursor.rowcount
    except mysql.connector.Error as err:
        if connection:
            connection.rollback()
        logger.error("MySQL error in mark_all_notifications_read: %s", err)
        return 0
    finally:
        if cursor:
            cursor.close()
        if connection and connection.is_connected():
            connection.close()


def soft_delete_notification(user_id: int, notification_id: int) -> bool:
    connection = None
    cursor = None
    try:
        connection = get_db_connection()
        if not connection:
            return False
        cursor = connection.cursor()
        cursor.execute(
            """
            UPDATE notifications
            SET deleted_at = CURRENT_TIMESTAMP
            WHERE notification_id = %s AND user_id = %s AND deleted_at IS NULL
            """,
            (notification_id, user_id),
        )
        connection.commit()
        return cursor.rowcount > 0
    except mysql.connector.Error as err:
        if connection:
            connection.rollback()
        logger.error("MySQL error in soft_delete_notification: %s", err)
        return False
    finally:
        if cursor:
            cursor.close()
        if connection and connection.is_connected():
            connection.close()


def soft_delete_all_notifications(user_id: int) -> int:
    connection = None
    cursor = None
    try:
        connection = get_db_connection()
        if not connection:
            return 0
        cursor = connection.cursor()
        cursor.execute(
            """
            UPDATE notifications
            SET deleted_at = CURRENT_TIMESTAMP
            WHERE user_id = %s AND deleted_at IS NULL
            """,
            (user_id,),
        )
        connection.commit()
        return cursor.rowcount
    except mysql.connector.Error as err:
        if connection:
            connection.rollback()
        logger.error("MySQL error in soft_delete_all_notifications: %s", err)
        return 0
    finally:
        if cursor:
            cursor.close()
        if connection and connection.is_connected():
            connection.close()


def upsert_push_subscription(
    user_id: int,
    endpoint: str,
    p256dh: str,
    auth: str,
    user_agent: str | None = None,
) -> bool:
    connection = None
    cursor = None
    try:
        connection = get_db_connection()
        if not connection:
            return False
        cursor = connection.cursor()
        cursor.execute(
            """
            INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, deleted_at)
            VALUES (%s, %s, %s, %s, %s, NULL)
            ON DUPLICATE KEY UPDATE
                p256dh = VALUES(p256dh),
                auth = VALUES(auth),
                user_agent = VALUES(user_agent),
                deleted_at = NULL,
                updated_at = CURRENT_TIMESTAMP
            """,
            (user_id, endpoint, p256dh, auth, (user_agent or "")[:255]),
        )
        cursor.execute(
            "UPDATE user_settings SET push_notifications = TRUE WHERE user_id = %s",
            (user_id,),
        )
        connection.commit()
        return True
    except mysql.connector.Error as err:
        if connection:
            connection.rollback()
        logger.error("MySQL error in upsert_push_subscription: %s", err)
        return False
    finally:
        if cursor:
            cursor.close()
        if connection and connection.is_connected():
            connection.close()


def soft_delete_push_subscription(user_id: int, endpoint: str | None = None) -> bool:
    connection = None
    cursor = None
    try:
        connection = get_db_connection()
        if not connection:
            return False
        cursor = connection.cursor()
        if endpoint:
            cursor.execute(
                """
                UPDATE push_subscriptions
                SET deleted_at = CURRENT_TIMESTAMP
                WHERE user_id = %s AND endpoint = %s AND deleted_at IS NULL
                """,
                (user_id, endpoint),
            )
        else:
            cursor.execute(
                """
                UPDATE push_subscriptions
                SET deleted_at = CURRENT_TIMESTAMP
                WHERE user_id = %s AND deleted_at IS NULL
                """,
                (user_id,),
            )
        connection.commit()
        return cursor.rowcount > 0
    except mysql.connector.Error as err:
        if connection:
            connection.rollback()
        logger.error("MySQL error in soft_delete_push_subscription: %s", err)
        return False
    finally:
        if cursor:
            cursor.close()
        if connection and connection.is_connected():
            connection.close()