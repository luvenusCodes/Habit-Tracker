import os
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from routers.auth import get_current_user
from storage.notifications_storage import (
    evaluate_and_sync_notifications,
    get_active_notifications,
    mark_all_notifications_read,
    mark_notification_read,
    soft_delete_all_notifications,
    soft_delete_notification,
    soft_delete_push_subscription,
    upsert_push_subscription,
)
from utils.web_push import send_push_to_user

router = APIRouter(prefix="/notifications", tags=["Notifications"])


class PushKeys(BaseModel):
    p256dh: str
    auth: str


class PushSubscriptionPayload(BaseModel):
    endpoint: str
    keys: PushKeys


class PushUnsubscribePayload(BaseModel):
    endpoint: str | None = None


@router.get("")
def list_notifications(current_user: dict = Depends(get_current_user)):
    user_id = current_user.get("user_id")
    if not user_id:
        raise HTTPException(status_code=401, detail="Could not resolve user identity.")

    evaluate_and_sync_notifications(user_id)
    items = get_active_notifications(user_id)
    unread_count = sum(1 for item in items if not item["is_read"])

    return {
        "notifications": items,
        "unread_count": unread_count,
    }


@router.patch("/{notification_id}/read")
def read_single_notification(notification_id: int, current_user: dict = Depends(get_current_user)):
    user_id = current_user.get("user_id")
    if not user_id:
        raise HTTPException(status_code=401, detail="Could not resolve user identity.")

    updated = mark_notification_read(user_id, notification_id)
    if not updated:
        raise HTTPException(status_code=404, detail="Notification not found.")
    return {"message": "Notification marked as read."}


@router.patch("/read-all")
def read_all_notifications(current_user: dict = Depends(get_current_user)):
    user_id = current_user.get("user_id")
    if not user_id:
        raise HTTPException(status_code=401, detail="Could not resolve user identity.")

    count = mark_all_notifications_read(user_id)
    return {"message": "All notifications marked as read.", "updated": count}


@router.delete("/{notification_id}")
def dismiss_single_notification(notification_id: int, current_user: dict = Depends(get_current_user)):
    user_id = current_user.get("user_id")
    if not user_id:
        raise HTTPException(status_code=401, detail="Could not resolve user identity.")

    deleted = soft_delete_notification(user_id, notification_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Notification not found.")
    return {"message": "Notification dismissed."}


@router.delete("")
def clear_all_notifications(current_user: dict = Depends(get_current_user)):
    user_id = current_user.get("user_id")
    if not user_id:
        raise HTTPException(status_code=401, detail="Could not resolve user identity.")

    count = soft_delete_all_notifications(user_id)
    return {"message": "All notifications cleared.", "deleted": count}


@router.get("/push/vapid-public-key")
def get_vapid_public_key():
    key = (os.getenv("VAPID_PUBLIC_KEY") or "").strip()
    return {"public_key": key}


@router.post("/push/subscribe")
def subscribe_mobile_push(
    payload: PushSubscriptionPayload,
    request: Request,
    current_user: dict = Depends(get_current_user),
):
    user_id = current_user.get("user_id")
    if not user_id:
        raise HTTPException(status_code=401, detail="Could not resolve user identity.")

    user_agent = request.headers.get("user-agent", "")
    saved = upsert_push_subscription(
        user_id=user_id,
        endpoint=payload.endpoint,
        p256dh=payload.keys.p256dh,
        auth=payload.keys.auth,
        user_agent=user_agent,
    )
    if not saved:
        raise HTTPException(status_code=500, detail="Unable to save push subscription.")

    return {"message": "Mobile push notifications enabled."}


@router.post("/push/unsubscribe")
def unsubscribe_mobile_push(
    payload: PushUnsubscribePayload,
    current_user: dict = Depends(get_current_user),
):
    user_id = current_user.get("user_id")
    if not user_id:
        raise HTTPException(status_code=401, detail="Could not resolve user identity.")

    soft_delete_push_subscription(user_id=user_id, endpoint=payload.endpoint)
    return {"message": "Mobile push notifications disabled."}


@router.post("/push/test")
def trigger_test_push(current_user: dict = Depends(get_current_user)):
    user_id = current_user.get("user_id")
    if not user_id:
        raise HTTPException(status_code=401, detail="Could not resolve user identity.")

    send_push_to_user(
        user_id=user_id,
        title="Habit Tracker Alerts Active",
        body="You'll receive timely habit reminders and 24h alerts right here on your phone.",
        target_tab="dashboard",
    )
    return {"message": "Test push notification dispatched."}