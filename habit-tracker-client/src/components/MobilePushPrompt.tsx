import { useEffect, useState } from 'react';
import { isMobileDevice, registerMobilePushSubscription } from '../services/notificationsService';

const PROMPT_DISMISSED_KEY = 'habit_tracker_mobile_push_prompted';

export const MobilePushPrompt: React.FC = () => {
    const [visible, setVisible] = useState(false);
    const [subscribing, setSubscribing] = useState(false);

    useEffect(() => {
        if (!isMobileDevice()) return;
        if (!('Notification' in window) || !('serviceWorker' in navigator)) return;

        // If already granted, silently ensure subscription is synced
        if (Notification.permission === 'granted') {
            registerMobilePushSubscription().catch(() => { });
            return;
        }

        // Only prompt if permission is still 'default' and user hasn't dismissed recently
        if (Notification.permission === 'default' && !localStorage.getItem(PROMPT_DISMISSED_KEY)) {
            const timer = setTimeout(() => setVisible(true), 1200);
            return () => clearTimeout(timer);
        }
    }, []);

    if (!visible) return null;

    const handleAllow = async () => {
        try {
            setSubscribing(true);
            await registerMobilePushSubscription();
        } finally {
            localStorage.setItem(PROMPT_DISMISSED_KEY, '1');
            setSubscribing(false);
            setVisible(false);
        }
    };

    const handleLater = () => {
        localStorage.setItem(PROMPT_DISMISSED_KEY, '1');
        setVisible(false);
    };

    return (
        <div className="md:hidden fixed inset-x-3 bottom-24 z-45 animate-fade-in">
            <div className="p-4 rounded-3xl bg-white dark:bg-[#191b22] border border-gray-200 dark:border-white/12 shadow-[0_18px_40px_rgba(0,0,0,0.35)] flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-2xl bg-indigo-500/12 dark:bg-emerald-400/12 border border-indigo-500/20 dark:border-emerald-400/20 flex items-center justify-center shrink-0">
                    <svg
                        className="w-5 h-5 text-indigo-600 dark:text-emerald-400"
                        viewBox="0 0 24 24"
                        fill="currentColor"
                    >
                        <path d="M12 22a2.5 2.5 0 002.45-2h-4.9A2.5 2.5 0 0012 22zm6-6v-5c0-3.07-1.63-5.64-4.5-6.32V4a1.5 1.5 0 00-3 0v.68C7.64 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z" />
                    </svg>
                </div>

                <div className="min-w-0 flex-1">
                    <h4 className="text-xs font-bold text-gray-900 dark:text-white">
                        Turn on mobile reminders?
                    </h4>
                    <p className="text-[11px] text-gray-600 dark:text-slate-300 mt-0.5 leading-relaxed">
                        Get habit reminders and 24-hour auto-skip alerts on your lock screen even when the app is closed.
                    </p>

                    <div className="mt-3 flex items-center gap-2">
                        <button
                            type="button"
                            disabled={subscribing}
                            onClick={handleAllow}
                            className="px-3.5 py-1.5 rounded-xl bg-indigo-600 dark:bg-emerald-500 text-white dark:text-gray-950 text-xs font-bold hover:opacity-95 disabled:opacity-60 transition-opacity"
                        >
                            {subscribing ? 'Enabling...' : 'Allow Notifications'}
                        </button>
                        <button
                            type="button"
                            disabled={subscribing}
                            onClick={handleLater}
                            className="px-3 py-1.5 rounded-xl text-xs font-medium text-gray-500 dark:text-slate-400 hover:bg-gray-100 dark:hover:bg-white/8 transition-colors"
                        >
                            Not now
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};