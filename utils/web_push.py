import json
import logging
import os
from pywebpush import WebPushException, webpush
from storage.connection import get_db_connection

logger = logging.getLogger(__name__)

def _get_vapid_config():
    public_key = (os.getenv("VAPID_PUBLIC_KEY")or "").strip()
    private_key = (os.getenv("VAPID_PRIVATE_KEY")or "").replace("\\n", "\n").strip()
    claims_email = (os.getenv("VAPID_CLAIMS_EMAIL")or "mailto:admin@habittracker.app").strip()
    return public_key, private_key, {"sub": claims_email}

def send_push_to_user(
    user_id: int,
    title: str,
    body: str,
    target_tab: str = "dashboard",
    notification_id: int | None = None,
) -> None:
    """Delivers an off-app Web push notification to all active mobile suscriptions for user_id."""
    public_key, private_key, vapid_claims = _get_vapid_config()
    if not public_key or not private_key:
        logger.debug("VAPID keys not configured; skipping off-app Web Push.")
        return

    connection = None
    cursor = None
    try:
        connection = get_db_connection()
        if not connection:
            return
        cursor = connection.cursor(dictionary=True)

        # Respect user_settings.push_notifications
        cursor.execute(
            "SELECT push_notifications FROM user_settings WHERE user_id = %s",
            (user_id,),
        )
        settings = cursor.fetchone()
        if settings and not bool(settings.get("push_notifications", True)):
            return

        cursor.execute(
            """
            SELECT subscription_id, endpoint, p256dh, auth
            FROM push_subscriptions
            WHERE user_id = %s AND deleted_at IS NULL
            """,
            (user_id,),
        )
        subscriptions = cursor.fetchall() or []
        if not subscriptions:
            return

        payload = json.dumps(
            {
                "title": title,
                "body": body,
                "target_tab": target_tab,
                "notification_id": notification_id,
                "url": f"/?tab={target_tab}",
            }
        )

        stale_ids: list[int] = []
        for sub in subscriptions:
            subscription_info = {
                "endpoint": sub["endpoint"],
                "keys": {
                    "p256dh": sub["p256dh"],
                    "auth": sub["auth"],
                },
            }
            try:
                webpush(
                    subscription_info=subscription_info,
                    data=payload,
                    vapid_private_key=private_key,
                    vapid_claims=vapid_claims,
                    ttl=86400,
                )
            except WebPushException as ex:
                status_code = getattr(getattr(ex, "response", None), "status_code", None)
                if status_code in (404, 410):
                    stale_ids.append(sub["subscription_id"])
                else:
                    logger.warning(
                        "WebPush delivery failed for subscription_id=%s: %s",
                        sub["subscription_id"],
                        ex,
                    )

        if stale_ids:
            placeholders= ", ".join(["%s"] * len(stale_ids))
            cursor.execute(
                f"""
                UPDATE push_subscriptions
                SET deleted_at = CURRENT_TIMESTAMP
                WHERE subscription_id IN ({placeholders})
                """,
                tuple(stale_ids),
            )
            connection.commit()

    except Exception as err:
        logger.error("Unexpected error in send_push_to_user: %s", err)
    finally:
        if cursor:
            cursor.close()
        if connection and connection.is_connected():
            connection.close()