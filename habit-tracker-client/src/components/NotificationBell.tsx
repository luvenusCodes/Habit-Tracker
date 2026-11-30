import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
    clearAllNotifications,
    dismissNotification,
    fetchNotifications,
    markAllNotificationsAsRead,
    markNotificationsAsRead,
    type AppNotification,
} from '../services/notificationsService';
import {
    fetchReleaseAnnouncements,
    markAllReleaseAnnouncementsRead,
    markReleaseAnnouncementRead,
    type AppReleaseAnnouncement,
} from '../services/api';
import type { NavTab } from './AppLayout';

interface NotificationBellProps {
    onNavigate: (tab: NavTab) => void;
    align?: 'left' | 'right';
}

interface DesktopCoords {
    top: number;
    left: number;
}

export const NotificationBell: React.FC<NotificationBellProps> = ({
    onNavigate,
    align = 'right',
}) => {
    const [notifications, setNotifications] = useState<AppNotification[]>([]);
    const [releases, setReleases] = useState<AppReleaseAnnouncement[]>([]);
    const [isOpen, setIsOpen] = useState(false);
    const [loading, setLoading] = useState(false);
    const [isMobile, setIsMobile] = useState<boolean>(() =>
        typeof window !== 'undefined' ? window.innerWidth < 768 : false
    );
    const [desktopCoords, setDesktopCoords] = useState<DesktopCoords>({ top: 64, left: 24 });
    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const panelRef = useRef<HTMLDivElement | null>(null);

    const loadAllFeed = async () => {
        try {
            setLoading(true);
            const [notifData, releaseData] = await Promise.all([
                fetchNotifications().catch(() => ({ notifications: [] })),
                fetchReleaseAnnouncements().catch(() => ({ unread_count: 0, announcements: [] })),
            ]);
            setNotifications(notifData.notifications || []);
            setReleases(releaseData.announcements || []);
        } finally {
            setLoading(false);
        }
    };

    const updateDesktopCoords = useCallback(() => {
        if (!triggerRef.current || typeof window === 'undefined') return;
        const rect = triggerRef.current.getBoundingClientRect();
        const panelWidth = 390;
        const margin = 12;

        let computedLeft = align === 'left' ? rect.left : rect.right - panelWidth;
        computedLeft = Math.max(
            margin,
            Math.min(computedLeft, window.innerWidth - panelWidth - margin)
        );

        const computedTop = Math.min(rect.bottom + 10, window.innerHeight - 200);
        setDesktopCoords({ top: computedTop, left: computedLeft });
    }, [align]);

    useEffect(() => {
        const handleResize = () => {
            const mobile = window.innerWidth < 768;
            setIsMobile(mobile);
            if (!mobile && isOpen) {
                updateDesktopCoords();
            }
        };
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, [isOpen, updateDesktopCoords]);

    useEffect(() => {
        loadAllFeed();
        const interval = setInterval(loadAllFeed, 3 * 60 * 1000);
        const onFocus = () => {
            if (document.visibilityState === 'visible') {
                loadAllFeed();
            }
        };
        document.addEventListener('visibilitychange', onFocus);
        return () => {
            clearInterval(interval);
            document.removeEventListener('visibilitychange', onFocus);
        };
    }, []);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            const target = event.target as Node;
            const clickedInsideTrigger = triggerRef.current?.contains(target);
            const clickedInsidePanel = panelRef.current?.contains(target);
            if (!clickedInsideTrigger && !clickedInsidePanel) {
                setIsOpen(false);
            }
        };
        if (isOpen) {
            document.addEventListener('mousedown', handleClickOutside);
            if (!isMobile) {
                updateDesktopCoords();
                window.addEventListener('scroll', updateDesktopCoords, true);
            }
        }
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            window.removeEventListener('scroll', updateDesktopCoords, true);
        };
    }, [isOpen, isMobile, updateDesktopCoords]);

    useEffect(() => {
        if (isOpen && isMobile) {
            const originalOverflow = document.body.style.overflow;
            document.body.style.overflow = 'hidden';
            return () => {
                document.body.style.overflow = originalOverflow;
            };
        }
    }, [isOpen, isMobile]);

    const unreadNotificationsCount = useMemo(
        () => notifications.filter((n) => !n.is_read).length,
        [notifications]
    );

    const unreadReleasesCount = useMemo(
        () => releases.filter((r) => !r.is_read).length,
        [releases]
    );

    const totalUnreadCount = unreadNotificationsCount + unreadReleasesCount;

    const groupedNotifications = useMemo(() => {
        const now = new Date();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const startOfWeek = new Date(startOfToday);
        startOfWeek.setDate(startOfToday.getDate() - 7);

        const today: AppNotification[] = [];
        const thisWeek: AppNotification[] = [];
        const earlier: AppNotification[] = [];

        for (const item of notifications) {
            const created = new Date(item.created_at);
            if (created >= startOfToday) {
                today.push(item);
            } else if (created >= startOfWeek) {
                thisWeek.push(item);
            } else {
                earlier.push(item);
            }
        }

        return [
            { label: 'Today', items: today },
            { label: 'This week', items: thisWeek },
            { label: 'Earlier', items: earlier },
        ].filter((group) => group.items.length > 0);
    }, [notifications]);

    const handleSelect = async (item: AppNotification) => {
        if (!item.is_read) {
            setNotifications((prev) =>
                prev.map((n) =>
                    n.notification_id === item.notification_id ? { ...n, is_read: true } : n
                )
            );
            await markNotificationsAsRead(item.notification_id);
        }
        setIsOpen(false);
        onNavigate(item.target_tab || 'dashboard');
    };

    const handleAcknowledgeRelease = async (releaseId: number) => {
        setReleases((prev) =>
            prev.map((r) => (r.release_id === releaseId ? { ...r, is_read: true } : r))
        );
        await markReleaseAnnouncementRead(releaseId);
    };

    const handleDismiss = async (e: React.MouseEvent, notificationId: number) => {
        e.stopPropagation();
        setNotifications((prev) => prev.filter((n) => n.notification_id !== notificationId));
        await dismissNotification(notificationId);
    };

    const handleMarkAllRead = async () => {
        setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
        setReleases((prev) => prev.map((r) => ({ ...r, is_read: true })));
        await Promise.all([
            unreadNotificationsCount > 0 ? markAllNotificationsAsRead() : Promise.resolve(),
            unreadReleasesCount > 0 ? markAllReleaseAnnouncementsRead() : Promise.resolve(),
        ]);
    };

    const handleClearAll = async () => {
        setNotifications([]);
        await clearAllNotifications();
    };

    const renderCategoryTile = (type: AppNotification['type']) => {
        switch (type) {
            case 'expiring_24h':
            case 'carry_forward':
                return (
                    <div className="w-10 h-10 rounded-2xl bg-amber-500/12 dark:bg-amber-400/12 border border-amber-500/20 flex items-center justify-center shrink-0">
                        <svg className="w-5 h-5 text-amber-600 dark:text-amber-400" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M12 2a10 10 0 1010 10A10.011 10.011 0 0012 2zm1 11h-4a1 1 0 010-2h3V7a1 1 0 012 0v5a1 1 0 01-1 1z" />
                        </svg>
                    </div>
                );
            case 'goal_milestone':
                return (
                    <div className="w-10 h-10 rounded-2xl bg-emerald-500/12 dark:bg-emerald-400/12 border border-emerald-500/20 flex items-center justify-center shrink-0">
                        <svg className="w-5 h-5 text-emerald-600 dark:text-emerald-400" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M12 2l2.39 4.84 5.34.78-3.86 3.76.91 5.32L12 14.19l-4.78 2.51.91-5.32-3.86-3.76 5.34-.78L12 2z" />
                        </svg>
                    </div>
                );
            case 'auto_skipped':
                return (
                    <div className="w-10 h-10 rounded-2xl bg-rose-500/12 dark:bg-rose-400/12 border border-rose-500/20 flex items-center justify-center shrink-0">
                        <svg className="w-5 h-5 text-rose-600 dark:text-rose-400" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z" />
                        </svg>
                    </div>
                );
            default:
                return (
                    <div className="w-10 h-10 rounded-2xl bg-indigo-500/12 dark:bg-emerald-400/12 border border-indigo-500/20 dark:border-emerald-400/20 flex items-center justify-center shrink-0">
                        <svg className="w-5 h-5 text-indigo-600 dark:text-emerald-400" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M12 22a2.5 2.5 0 002.45-2h-4.9A2.5 2.5 0 0012 22zm6-6v-5c0-3.07-1.63-5.64-4.5-6.32V4a1.5 1.5 0 00-3 0v.68C7.64 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z" />
                        </svg>
                    </div>
                );
        }
    };

    const hasAnyContent = notifications.length > 0 || releases.length > 0;

    const panelContent = (
        <div
            ref={panelRef}
            style={
                isMobile
                    ? undefined
                    : {
                        position: 'fixed',
                        top: `${desktopCoords.top}px`,
                        left: `${desktopCoords.left}px`,
                    }
            }
            className={
                isMobile
                    ? 'fixed inset-0 z-120 flex flex-col bg-white dark:bg-[#13151b] overflow-hidden'
                    : 'w-390px max-h-540px bg-white dark:bg-[#191b22] rounded-3xl border border-gray-200 dark:border-white/10 shadow-2xl z-120 flex flex-col overflow-hidden'
            }
        >
            {/* Header */}
            <div className="px-5 pt-4 pb-3.5 border-b border-gray-200/80 dark:border-white/10 bg-white dark:bg-[#191b22] shrink-0">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                        {isMobile && (
                            <button
                                type="button"
                                onClick={() => setIsOpen(false)}
                                aria-label="Close notifications"
                                className="p-1.5 -ml-1.5 rounded-xl text-gray-700 dark:text-slate-200 hover:bg-gray-100 dark:hover:bg-white/10 transition-colors"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        strokeWidth={2.2}
                                        d="M15 19l-7-7 7-7"
                                    />
                                </svg>
                            </button>
                        )}
                        <h3 className="text-lg md:text-base font-bold tracking-tight text-gray-900 dark:text-white">
                            Notifications
                        </h3>
                        {totalUnreadCount > 0 && (
                            <span className="min-w-5.5 h-5 px-2 rounded-full bg-indigo-600 dark:bg-emerald-500 text-white dark:text-gray-950 text-[11px] font-bold flex items-center justify-center">
                                {totalUnreadCount}
                            </span>
                        )}
                    </div>

                    {hasAnyContent && (
                        <div className="flex items-center gap-3">
                            {totalUnreadCount > 0 && (
                                <button
                                    type="button"
                                    onClick={handleMarkAllRead}
                                    className="text-xs font-semibold text-indigo-600 dark:text-emerald-400 hover:underline"
                                >
                                    Mark all read
                                </button>
                            )}
                            {notifications.length > 0 && (
                                <button
                                    type="button"
                                    onClick={handleClearAll}
                                    className="text-xs font-medium text-gray-500 dark:text-slate-400 hover:text-rose-500 transition-colors"
                                >
                                    Clear all
                                </button>
                            )}
                        </div>
                    )}
                </div>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto flex flex-col">
                {loading && !hasAnyContent ? (
                    <div className="flex-1 flex items-center justify-center py-16 text-center text-xs text-gray-500 dark:text-slate-400">
                        Loading notifications...
                    </div>
                ) : !hasAnyContent ? (
                    /* Zen Empty State */
                    <div className="flex-1 min-h-85 px-8 py-12 flex flex-col items-center justify-center text-center bg-white dark:bg-[#13151b] md:dark:bg-[#191b22]">
                        <svg
                            className="w-28 h-28 mb-5 text-slate-300 dark:text-slate-600"
                            viewBox="0 0 120 120"
                            fill="none"
                        >
                            <ellipse cx="60" cy="102" rx="34" ry="6" fill="currentColor" opacity="0.35" />
                            <circle cx="60" cy="100" r="7" fill="currentColor" opacity="0.65" />
                            <circle cx="60" cy="18" r="6" fill="currentColor" opacity="0.7" />
                            <path
                                d="M60 22C39 22 28 36 28 57v21l-7 8c-2 2.2-.4 6 2.6 6h72.8c3 0 4.6-3.8 2.6-6l-7-8V57c0-21-11-35-32-35z"
                                fill="currentColor"
                                opacity="0.25"
                                stroke="currentColor"
                                strokeWidth="3"
                            />
                            <path
                                d="M44 42c4-7 11-11 19-11"
                                stroke="#ffffff"
                                strokeWidth="3.5"
                                strokeLinecap="round"
                                opacity="0.7"
                            />
                            <path
                                d="M46 61c1.5 2.5 4.5 2.5 6 0M68 61c1.5 2.5 4.5 2.5 6 0"
                                stroke="currentColor"
                                strokeWidth="2.6"
                                strokeLinecap="round"
                            />
                            <path
                                d="M55 66c3 2.5 7 2.5 10 0"
                                stroke="currentColor"
                                strokeWidth="2.6"
                                strokeLinecap="round"
                            />
                        </svg>

                        <h4 className="text-base font-bold text-gray-900 dark:text-white">
                            No notifications
                        </h4>
                        <p className="text-xs text-gray-500 dark:text-slate-400 mt-1.5 leading-relaxed max-w-60">
                            It&apos;s a little quiet around these parts right now. Enjoy the zen.
                        </p>
                    </div>
                ) : (
                    <div className="p-3 md:p-2.5 space-y-4">
                        {/* WHAT'S NEW / FEATURE RELEASE ANNOUNCEMENTS */}
                        {releases.length > 0 && (
                            <div className="space-y-2">
                                <div className="px-2 pt-0.5 flex items-center justify-between">
                                    <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 dark:text-emerald-400">
                                        What&apos;s New
                                    </span>
                                    {unreadReleasesCount > 0 && (
                                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-500/15 dark:bg-emerald-400/15 text-indigo-700 dark:text-emerald-300">
                                            {unreadReleasesCount} New
                                        </span>
                                    )}
                                </div>

                                {releases.map((rel) => (
                                    <div
                                        key={rel.release_id}
                                        className={`p-3.5 rounded-2xl border space-y-2 transition-all ${!rel.is_read
                                            ? 'bg-linear-to-br from-indigo-500/12 via-purple-500/8 to-blue-500/10 dark:from-emerald-500/12 dark:via-teal-500/8 dark:to-indigo-500/10 border-indigo-300/70 dark:border-emerald-400/30 shadow-xs'
                                            : 'bg-gray-50/70 dark:bg-white/3 border-gray-200/70 dark:border-white/8 opacity-85'
                                            }`}
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <div className="flex items-center gap-1.5">
                                                <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-indigo-600 dark:bg-emerald-500 text-white dark:text-gray-950">
                                                    {rel.version_code}
                                                </span>
                                                {!rel.is_read && (
                                                    <span className="text-[10px] font-bold text-indigo-600 dark:text-emerald-300">
                                                        • Unread
                                                    </span>
                                                )}
                                            </div>
                                            {!rel.is_read && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleAcknowledgeRelease(rel.release_id)}
                                                    className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-white dark:bg-white/10 text-indigo-700 dark:text-emerald-300 border border-indigo-200 dark:border-white/15 hover:bg-indigo-50 dark:hover:bg-white/15 transition-colors"
                                                >
                                                    Got it ✓
                                                </button>
                                            )}
                                        </div>

                                        <div>
                                            <p className="text-xs sm:text-sm font-extrabold text-gray-900 dark:text-white leading-snug">
                                                {rel.title}
                                            </p>
                                            <p className="text-xs text-gray-600 dark:text-slate-300 mt-1 leading-relaxed">
                                                {rel.summary}
                                            </p>
                                        </div>

                                        {Array.isArray(rel.feature_highlights) &&
                                            rel.feature_highlights.length > 0 && (
                                                <ul className="space-y-1 pt-0.5">
                                                    {rel.feature_highlights.map((feat, i) => (
                                                        <li
                                                            key={i}
                                                            className="flex items-start gap-1.5 text-[11px] text-gray-700 dark:text-slate-300"
                                                        >
                                                            <span className="text-indigo-600 dark:text-emerald-400 font-bold mt-0.5">
                                                                ✓
                                                            </span>
                                                            <span>{feat}</span>
                                                        </li>
                                                    ))}
                                                </ul>
                                            )}
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* CHRONOLOGICAL HABIT NOTIFICATIONS */}
                        {groupedNotifications.map((group) => (
                            <div key={group.label} className="space-y-1.5">
                                <p className="px-2.5 pt-1 text-[11px] font-semibold uppercase tracking-wider text-gray-400 dark:text-slate-500">
                                    {group.label}
                                </p>
                                <div className="space-y-1.5">
                                    {group.items.map((item) => (
                                        <div
                                            key={item.notification_id}
                                            onClick={() => handleSelect(item)}
                                            role="button"
                                            tabIndex={0}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter' || e.key === ' ') {
                                                    handleSelect(item);
                                                }
                                            }}
                                            className={`group p-3 rounded-2xl border flex items-center gap-3 cursor-pointer transition-all ${!item.is_read
                                                ? 'bg-indigo-50/60 dark:bg-emerald-500/6 border-indigo-200/70 dark:border-emerald-400/20'
                                                : 'bg-white dark:bg-white/2 border-gray-200/70 dark:border-white/8 hover:bg-gray-50 dark:hover:bg-white/5'
                                                }`}
                                        >
                                            {renderCategoryTile(item.type)}

                                            <div className="min-w-0 flex-1">
                                                <p className="text-xs font-bold text-gray-900 dark:text-white truncate">
                                                    {item.title}
                                                </p>
                                                <p className="text-xs text-gray-600 dark:text-slate-300 leading-snug line-clamp-2 mt-0.5">
                                                    {item.message}
                                                </p>
                                            </div>

                                            <div className="flex items-center gap-2 shrink-0">
                                                {!item.is_read && (
                                                    <span
                                                        className="w-2 h-2 rounded-full bg-indigo-600 dark:bg-emerald-400"
                                                        aria-label="Unread"
                                                    />
                                                )}
                                                <button
                                                    type="button"
                                                    onClick={(e) => handleDismiss(e, item.notification_id)}
                                                    aria-label="Dismiss notification"
                                                    title="Dismiss"
                                                    className="p-1 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-white hover:bg-gray-200/60 dark:hover:bg-white/10 transition-colors"
                                                >
                                                    <svg
                                                        className="w-3.5 h-3.5"
                                                        fill="none"
                                                        stroke="currentColor"
                                                        viewBox="0 0 24 24"
                                                    >
                                                        <path
                                                            strokeLinecap="round"
                                                            strokeLinejoin="round"
                                                            strokeWidth={2.2}
                                                            d="M6 18L18 6M6 6l12 12"
                                                        />
                                                    </svg>
                                                </button>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );

    return (
        <div className="relative">
            {/* Neumorphic Bell Trigger */}
            <button
                ref={triggerRef}
                type="button"
                onClick={() => {
                    const next = !isOpen;
                    if (next && !isMobile) {
                        updateDesktopCoords();
                    }
                    setIsOpen(next);
                    if (next) loadAllFeed();
                }}
                aria-label="Notifications"
                title="Notifications"
                className="relative w-10 h-10 rounded-2xl bg-linear-to-b from-white to-gray-100 dark:from-[#232631] dark:to-[#181a22] border border-gray-200/90 dark:border-white/10 shadow-[0_3px_10px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.9)] dark:shadow-[0_4px_12px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.08)] flex items-center justify-center hover:scale-[1.03] active:scale-[0.97] transition-all focus:outline-none"
            >
                <svg
                    className="w-5 h-5 text-gray-800 dark:text-slate-100"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                >
                    <path d="M12 2a1.5 1.5 0 011.5 1.5v.68C16.37 4.86 18 7.43 18 10.5v5.1l1.65 1.65a.85.85 0 01-.6 1.45H4.95a.85.85 0 01-.6-1.45L6 15.6v-5.1c0-3.07 1.63-5.64 4.5-6.32V3.5A1.5 1.5 0 0112 2zm-2.4 18h4.8a2.4 2.4 0 01-4.8 0z" />
                </svg>

                {totalUnreadCount > 0 && (
                    <span className="absolute -top-1 -right-1 min-w-4.75 h-4.75 px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center ring-2 ring-white dark:ring-[#13151b] shadow-xs">
                        {totalUnreadCount > 9 ? '9+' : totalUnreadCount}
                    </span>
                )}
            </button>

            {isOpen && createPortal(panelContent, document.body)}
        </div>
    );
};