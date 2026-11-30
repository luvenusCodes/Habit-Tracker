import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';

export type LegalTopic = 'faq' | 'terms' | 'privacy';

interface LegalContentModalProps {
    topic: LegalTopic | null;
    onClose: () => void;
    onSelectTopic?: (topic: LegalTopic) => void;
}

const FAQ_ITEMS = [
    {
        q: 'How does daily habit scheduling work?',
        a: 'When you create a habit and assign weekly schedule slots (e.g., Monday, Wednesday, Friday at 07:00), the app generates daily occurrences for each active slot. You can mark each occurrence as Done, Missed (Not Done), or Skipped.',
    },
    {
        q: 'What happens if I miss a habit? Can I reschedule it?',
        a: 'Yes. Use Carry Forward to move a Pending or Missed occurrence to a future date (up to 3 rollovers per occurrence). If a scheduled habit goes unattended for more than 24 hours past its end time, the app prompts you to resolve it or automatically marks it as Skipped.',
    },
    {
        q: 'Why is an older habit occurrence marked "Locked (6h+)"?',
        a: 'To protect the integrity of your streaks and productivity scores, recorded statuses lock 6 hours after completion or update. You can still inspect the full Audit History of every status transition anytime.',
    },
    {
        q: 'How do Goals link to Habits?',
        a: 'You can link one or more habits to a long-term Goal with a target end date. As you complete linked habit occurrences, your goal progress updates automatically and marks the goal complete once you reach 100%.',
    },
    {
        q: 'How does the AI Habit Coach work?',
        a: 'Optional Google Gemini AI tools summarize your 7–90 day analytics (AI Coach Insights), convert plain-English descriptions into structured habits and schedules (Quick Fill with AI), and detect repeated schedule friction with 1-tap fixes (Smart Coach Nudges).',
    },
    {
        q: 'What happens when I delete a habit or category?',
        a: 'Items are safely archived (soft-deleted) so your historical audit logs and past analytics remain intact without breaking existing goal records.',
    },
];

export const LegalContentModal: React.FC<LegalContentModalProps> = ({
    topic,
    onClose,
    onSelectTopic,
}) => {
    useEffect(() => {
        if (!topic) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        window.addEventListener('keydown', onKeyDown);
        return () => {
            document.body.style.overflow = prevOverflow;
            window.removeEventListener('keydown', onKeyDown);
        };
    }, [topic, onClose]);

    if (!topic) return null;

    const titleMap: Record<LegalTopic, string> = {
        faq: 'Frequently Asked Questions',
        terms: 'Terms of Service',
        privacy: 'User Policy & Privacy',
    };

    return createPortal(
        <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="legal-modal-title"
            className="fixed inset-0 z-140 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
            onClick={onClose}
        >
            <div
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-lg max-h-[85vh] rounded-3xl bg-white dark:bg-[#191b22] border border-gray-200 dark:border-white/12 shadow-2xl flex flex-col overflow-hidden"
            >
                {/* Header */}
                <div className="px-5 pt-4 pb-3 border-b border-gray-200/80 dark:border-white/10 shrink-0">
                    <div className="flex items-center justify-between gap-3">
                        <h3
                            id="legal-modal-title"
                            className="text-base sm:text-lg font-extrabold text-gray-900 dark:text-white tracking-tight"
                        >
                            {titleMap[topic]}
                        </h3>
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Close"
                            className="w-8 h-8 rounded-full bg-gray-100 dark:bg-white/8 text-gray-500 dark:text-slate-300 hover:text-gray-900 dark:hover:text-white flex items-center justify-center transition-colors"
                        >
                            ✕
                        </button>
                    </div>

                    {/* Quick Topic Switcher Pills */}
                    {onSelectTopic && (
                        <div className="flex items-center gap-1.5 mt-3">
                            {(
                                [
                                    { key: 'faq', label: 'FAQ' },
                                    { key: 'terms', label: 'Terms of service' },
                                    { key: 'privacy', label: 'User policy' },
                                ] as { key: LegalTopic; label: string }[]
                            ).map((tab) => (
                                <button
                                    key={tab.key}
                                    type="button"
                                    onClick={() => onSelectTopic(tab.key)}
                                    className={`px-3 py-1 rounded-full text-xs font-semibold transition-colors ${topic === tab.key
                                            ? 'bg-indigo-600 dark:bg-emerald-500 text-white dark:text-gray-950'
                                            : 'bg-gray-100 dark:bg-white/6 text-gray-600 dark:text-slate-300 hover:bg-gray-200/80 dark:hover:bg-white/10'
                                        }`}
                                >
                                    {tab.label}
                                </button>
                            ))}
                        </div>
                    )}
                </div>

                {/* Scrollable Content */}
                <div className="p-5 overflow-y-auto space-y-4 text-xs sm:text-sm text-gray-700 dark:text-slate-300 leading-relaxed">
                    {topic === 'faq' && (
                        <div className="space-y-3">
                            {FAQ_ITEMS.map((item, idx) => (
                                <div
                                    key={idx}
                                    className="p-3.5 rounded-2xl bg-gray-50/80 dark:bg-white/4 border border-gray-200/70 dark:border-white/8 space-y-1"
                                >
                                    <p className="font-bold text-gray-900 dark:text-white">
                                        {item.q}
                                    </p>
                                    <p className="text-xs text-gray-600 dark:text-slate-300 leading-relaxed">
                                        {item.a}
                                    </p>
                                </div>
                            ))}
                        </div>
                    )}

                    {topic === 'terms' && (
                        <div className="space-y-3.5 text-xs sm:text-[13px]">
                            <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-400 dark:text-slate-400">
                                Effective Date: November 30, 2026
                            </p>

                            <div>
                                <h4 className="font-bold text-gray-900 dark:text-white mb-1">
                                    1. Acceptance of Terms
                                </h4>
                                <p>
                                    By creating an account or accessing the Habit &amp; Goal Tracker
                                    application (&ldquo;the Service&rdquo;), you agree to be bound by
                                    these Terms of Service and our User Policy. If you do not agree,
                                    you may not register or use the Service.
                                </p>
                            </div>

                            <div>
                                <h4 className="font-bold text-gray-900 dark:text-white mb-1">
                                    2. Account Security &amp; Acceptable Use
                                </h4>
                                <p>
                                    You are responsible for safeguarding your login credentials and all
                                    activity under your account. You agree to use the Service strictly
                                    for personal productivity and habit tracking, and not to disrupt,
                                    scrape, or abuse the API or AI endpoints.
                                </p>
                            </div>

                            <div>
                                <h4 className="font-bold text-gray-900 dark:text-white mb-1">
                                    3. AI Coaching &amp; Schedule Suggestions
                                </h4>
                                <p>
                                    Optional AI features (Coach Insights, Quick Fill with AI, and Smart
                                    Coach Nudges) provide informational productivity suggestions only
                                    and do not constitute medical, psychological, or professional
                                    advice. You remain responsible for reviewing and confirming any
                                    schedule changes.
                                </p>
                            </div>

                            <div>
                                <h4 className="font-bold text-gray-900 dark:text-white mb-1">
                                    4. Service Availability &amp; Liability
                                </h4>
                                <p>
                                    We regularly release improvements and new features. The Service is
                                    provided &ldquo;as-is&rdquo; and &ldquo;as-available&rdquo; without
                                    warranties of uninterrupted operation. To the fullest extent
                                    permitted by law, the Service operators are not liable for indirect
                                    or consequential damages arising from use of the app.
                                </p>
                            </div>
                        </div>
                    )}

                    {topic === 'privacy' && (
                        <div className="space-y-3.5 text-xs sm:text-[13px]">
                            <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-400 dark:text-slate-400">
                                Effective Date: November 30, 2026
                            </p>

                            <div>
                                <h4 className="font-bold text-gray-900 dark:text-white mb-1">
                                    1. Information We Collect
                                </h4>
                                <p>
                                    We collect your username, email address, securely hashed password
                                    (via bcrypt), optional profile avatar, and the categories, habits,
                                    schedules, daily occurrences, audit histories, goals, and
                                    notification preferences you create.
                                </p>
                            </div>

                            <div>
                                <h4 className="font-bold text-gray-900 dark:text-white mb-1">
                                    2. How Your Data Is Used
                                </h4>
                                <p>
                                    Your data is used solely to authenticate your account, calculate
                                    streaks and goal progress, deliver habit reminders and in-app
                                    feature release announcements, and power optional AI coaching. We
                                    never sell your personal data.
                                </p>
                            </div>

                            <div>
                                <h4 className="font-bold text-gray-900 dark:text-white mb-1">
                                    3. AI Data Processing
                                </h4>
                                <p>
                                    When you use AI features, relevant habit titles, schedule windows,
                                    and aggregated completion metrics are sent securely to the Google
                                    Gemini API solely to generate your response. Passwords and
                                    authentication tokens are never shared with AI providers.
                                </p>
                            </div>

                            <div>
                                <h4 className="font-bold text-gray-900 dark:text-white mb-1">
                                    4. Retention &amp; Account Deletion
                                </h4>
                                <p>
                                    Deleted habits and categories are soft-deleted to preserve audit
                                    integrity. You may permanently delete your account and all
                                    associated records at any time from Settings &rarr; Delete Account.
                                </p>
                            </div>
                        </div>
                    )}
                </div>

                {/* Footer */}
                <div className="px-5 py-3 border-t border-gray-200/80 dark:border-white/10 flex justify-end shrink-0 bg-gray-50/70 dark:bg-black/20">
                    <button
                        type="button"
                        onClick={onClose}
                        className="px-5 py-2 rounded-full text-xs font-bold bg-indigo-600 hover:bg-indigo-700 dark:bg-emerald-500 dark:hover:bg-emerald-400 text-white dark:text-gray-950 transition-colors"
                    >
                        Close
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
};