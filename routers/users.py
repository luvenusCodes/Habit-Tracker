import logging
from typing import Optional

import bcrypt
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, EmailStr, Field

from routers.auth import get_current_user
from storage.users_storage import (
    get_user_by_username,
    get_user_settings_from_db,
    update_user_profile_in_db,
    update_user_settings_in_db,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/users", tags=["Users & Settings"])


# Pydantic Schemas
class UserSettingsResponse(BaseModel):
    email_notifications: bool
    push_notifications: bool
    reminder_time: str
    timezone: str
    theme: str
    avatar_url: Optional[str] = None


class UserSettingsUpdate(BaseModel):
    email_notifications: Optional[bool] = None
    push_notifications: Optional[bool] = None
    reminder_time: Optional[str] = None
    timezone: Optional[str] = None
    theme: Optional[str] = None


class UserProfileUpdate(BaseModel):
    username: Optional[str] = Field(default=None, min_length=3, max_length=50)
    email: Optional[EmailStr] = None
    avatar_url: Optional[str] = Field(default=None, max_length=500_000)


class User:
    def __init__(
        self,
        username,
        email,
        user_id=None,
        password_hash=None,
        avatar_url=None,
    ):
        self.user_id = user_id
        self.username = username
        self.email = email
        self.password_hash = password_hash
        self.avatar_url = avatar_url

    def set_password(self, plain_password: str):
        password_bytes = plain_password.encode("utf-8")[:72]
        salt = bcrypt.gensalt()
        self.password_hash = bcrypt.hashpw(password_bytes, salt).decode("utf-8")

    def to_dict(self):
        return {
            "user_id": self.user_id,
            "username": self.username,
            "email": self.email,
            "password_hash": self.password_hash,
            "avatar_url": self.avatar_url,
        }


def _resolve_user_id(current_user: dict) -> Optional[int]:
    user_id = current_user.get("user_id") or current_user.get("id")
    if user_id is not None:
        return int(user_id)

    lookup_name = current_user.get("username") or current_user.get("sub")
    if lookup_name:
        db_user = get_user_by_username(lookup_name)
        if db_user:
            return db_user.get("user_id")

    return None


# Endpoints
@router.get("/settings", response_model=UserSettingsResponse)
def get_user_settings(current_user: dict = Depends(get_current_user)):
    user_id = _resolve_user_id(current_user)
    if not user_id:
        raise HTTPException(status_code=401, detail="Could not resolve user identity")

    try:
        settings = get_user_settings_from_db(user_id)
    except Exception:
        logger.exception("Failed to load settings for user_id=%s", user_id)
        raise HTTPException(status_code=500, detail="Unable to load settings right now.")

    if not settings:
        raise HTTPException(status_code=404, detail="Settings not found")
    return settings


@router.patch("/settings", response_model=UserSettingsResponse)
def update_user_settings(
    settings: UserSettingsUpdate,
    current_user: dict = Depends(get_current_user),
):
    user_id = _resolve_user_id(current_user)
    if not user_id:
        raise HTTPException(status_code=401, detail="Could not resolve user identity")

    update_data = settings.model_dump(exclude_unset=True)
    try:
        updated_settings = update_user_settings_in_db(user_id, update_data)
    except Exception:
        logger.exception("Failed to update settings for user_id=%s", user_id)
        raise HTTPException(status_code=500, detail="Unable to save settings right now.")

    if not updated_settings:
        raise HTTPException(status_code=400, detail="Failed to update settings")
    return updated_settings


@router.patch("/profile")
def update_user_profile(
    profile: UserProfileUpdate,
    current_user: dict = Depends(get_current_user),
):
    user_id = _resolve_user_id(current_user)
    if not user_id:
        raise HTTPException(status_code=401, detail="Could not resolve user identity")

    update_data = profile.model_dump(exclude_unset=True)
    if "username" in update_data and update_data["username"] is not None:
        update_data["username"] = update_data["username"].strip()
    if "email" in update_data and update_data["email"] is not None:
        update_data["email"] = str(update_data["email"]).strip().lower()

    try:
        updated_user = update_user_profile_in_db(user_id, update_data)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Failed to update profile for user_id=%s", user_id)
        if "Duplicate entry" in str(exc) or "1062" in str(exc):
            raise HTTPException(
                status_code=400,
                detail="That username or email address is already in use.",
            )
        raise HTTPException(status_code=500, detail="Unable to update profile right now.")

    if not updated_user:
        raise HTTPException(
            status_code=400,
            detail="That username or email address is already in use.",
        )

    return {
        "message": "Profile updated successfully",
        "username": updated_user.get("username"),
        "email": updated_user.get("email"),
        "avatar_url": updated_user.get("avatar_url"),
    }