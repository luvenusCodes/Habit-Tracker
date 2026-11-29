import type { NavTab } from '../components/AppLayout';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000';

const authHeaders = (): HeadersInit => {
    const token = localStorage.getItem('token');
    return {
        'Content-Type': 'application/json',
        ...API_BASE_URL(token ? { Authorization: `Bearer ${token}` } : {})
    };
};

export interface AppNotification {
    notification_id: number;
    occurrence_id: number | null;
    reminder_id: number | null;
    type: 'reminder' | 'expiring-24h' | 'auto_skipped' | 'carry_forward' | 'goal_milestone' | string;
    title: string;
    message: string;
    target_tab: NavTab;
    priority: 'low' | 'normal' | 'high';
    is_read: boolean;
    created_at: string;
}

export interface NotificationsResponse {
    notifications: AppNotification[];
    unread_count: number;
}

export const fetchNotifications = async (): Promise<NotificationsResponse> => {
    const response = await fetch(`${API_BASE_URL}/notifications`, {
        headers: authHeaders(),
    });
    if (!response.ok) {
        return { notifications: [], unread_count: 0 };
    }
    return response.json();
};

export const markNotificationsAsRead = async (notificationId: number): Promise<void> => {
    await fetch(`${API_BASE_URL}/notifications/${notificationId}/read`, {
        method: 'PATCH',
        headers: authHeaders(),
    });
};

export const markAllNotificationsAsRead = async (): Promise<void> => {
    await fetch(`${API_BASE_URL}/notifcations/read-all`, {
        method: 'PATCH',
        headers: authHeaders(),
    });
};

export const dismissNotification = async (notificationId: number): Promise<void> => {
    await fetch(`${API_BASE_URL}/notifications/${notificationId}`, {
        method: 'DELETE',
        headers: authHeaders(),
    });
};

export const clearAllNotifications = async (): Promise<void> => {
    await fetch(`${API_BASE_URL}/notifications`, {
        method: 'DELETE',
        headers: authHeaders(),
    });
};

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
        outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
}

export const isMobileDevice = (): boolean => {
    if (typeof window === 'undefined') return false;
    const coarsePointer = window.matchMedia('(pointer: coarse)').matches;
    const narrowViewport = window.matchMedia('(max-width: 768px)').matches;
    const mobileUA = /Android|iphone|ipad|ipod/i.test(navigator.userAgent);
    return (coarsePointer && narrowViewport) || mobileUA;
};

export const registerMobilePushSubscription = async (): Promise<boolean> => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
        return false;
    }

    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
        return false;
    }

    let vapidPublicKey = (import.meta.env.VITE_VAPID_PUBLIC_KEY || '').trim();
    if (!vapidPublicKey) {
        const keyRes = await fetch(`${API_BASE_URL}/notifications/push/vapid-public-key`, {
            headers: authHeaders(),
        });
        if (keyRes.ok) {
            const data = await keyRes.json();
            vapidPublicKey = (data.public_key || '').trim();
        }
    }

    if (!vapidPublicKey) {
        return false;
    }

    const registration = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;

    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
        subscription = await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
        });
    }

    const subJson = subscription.toJSON();
    if (!subJson.endpoint || !subJson.keys?.p256dh || !subJson.keys?.auth) {
        return false;
    }

    const response = await fetch(`${API_BASE_URL}/notifications/push/subscribe`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
            endpoint: subJson.endpoint,
            keys: {
                p256dh: subJson.keys.p256dh,
                auth: subJson.keys.auth,
            },
        }),
    });

    return response.ok;
};