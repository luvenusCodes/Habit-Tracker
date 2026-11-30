import { useState } from 'react';
import type { Category, ParsedScheduleSlot } from '../types';
import type { HabitCreatePayload } from '../services/api';
import {
    createHabit,
    createCategory,
    createHabitSchedule,
    parseHabitFromText,
    ScheduleCollisionError,
} from '../services/api';

interface HabitFormProps {
    categories: Category[];
    onHabitCreated: () => void;
    onCategoryCreated: () => Promise<void>;
}

interface PendingCollisionItem {
    habitId: number;
    habitName: string;
    slot: ParsedScheduleSlot;
    message: string;
}

const formatReminderTag = (minutes?: number | null): string | null => {
    if (minutes === null || minutes === undefined) return null;
    if (minutes === 0) return 'At start';
    if (minutes === 60) return '1h before';
    return `${minutes}m before`;
};

export const HabitForm = ({ categories, onHabitCreated, onCategoryCreated }: HabitFormProps) => {
    const [habitName, setHabitName] = useState('');
    const [description, setDescription] = useState('');
    const [priority, setPriority] = useState<'High' | 'Medium' | 'Low'>('Medium');
    const [categoryId, setCategoryId] = useState<string>('');

    // Natural-Language AI Quick-Fill state
    const [aiPrompt, setAiPrompt] = useState('');
    const [aiParsing, setAiParsing] = useState(false);
    const [aiSuggestedCategory, setAiSuggestedCategory] = useState<string | null>(null);
    const [draftSchedules, setDraftSchedules] = useState<ParsedScheduleSlot[]>([]);
    const [scheduleWarning, setScheduleWarning] = useState<string | null>(null);

    // Interactive collision resolution queue
    const [collisionQueue, setCollisionQueue] = useState<PendingCollisionItem[]>([]);
    const [reschedulingIndex, setReschedulingIndex] = useState<number | null>(null);
    const [editStartTime, setEditStartTime] = useState('08:00');
    const [editEndTime, setEditEndTime] = useState('');
    const [editDuration, setEditDuration] = useState<number>(30);
    const [resolvingCollision, setResolvingCollision] = useState(false);

    // Inline quick category creation state
    const [isAddingCategory, setIsAddingCategory] = useState(false);
    const [newCategoryName, setNewCategoryName] = useState('');
    const [categorySaving, setCategorySaving] = useState(false);

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const handleAiQuickFill = async () => {
        if (!aiPrompt.trim()) return;
        setAiParsing(true);
        setError(null);
        setScheduleWarning(null);
        setCollisionQueue([]);
        setAiSuggestedCategory(null);

        try {
            const parsed = await parseHabitFromText(aiPrompt.trim());
            setHabitName(parsed.habit_name || '');
            setDescription(parsed.description || '');
            setPriority(parsed.priority || 'Medium');

            if (parsed.matched_category_id) {
                setCategoryId(String(parsed.matched_category_id));
                setIsAddingCategory(false);
            } else if (parsed.suggested_category_name) {
                setCategoryId('');
                setAiSuggestedCategory(parsed.suggested_category_name);
            } else {
                setCategoryId('');
            }

            setDraftSchedules(parsed.schedules || []);
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setAiParsing(false);
        }
    };

    const handleAcceptSuggestedCategory = async () => {
        if (!aiSuggestedCategory) return;
        setCategorySaving(true);
        setError(null);
        try {
            const created = await createCategory({ category_name: aiSuggestedCategory });
            await onCategoryCreated();
            if (created?.category_id) {
                setCategoryId(String(created.category_id));
            }
            setAiSuggestedCategory(null);
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setCategorySaving(false);
        }
    };

    const handleRemoveDraftSlot = (indexToRemove: number) => {
        setDraftSchedules((prev) => prev.filter((_, idx) => idx !== indexToRemove));
    };

    const handleQuickCreateCategory = async () => {
        if (!newCategoryName.trim()) return;
        setCategorySaving(true);
        setError(null);
        try {
            const created = await createCategory({ category_name: newCategoryName.trim() });
            await onCategoryCreated();
            if (created?.category_id) {
                setCategoryId(String(created.category_id));
            }
            setNewCategoryName('');
            setIsAddingCategory(false);
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setCategorySaving(false);
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!habitName.trim()) return;

        setLoading(true);
        setError(null);
        setScheduleWarning(null);
        setCollisionQueue([]);
        setReschedulingIndex(null);

        try {
            const trimmedName = habitName.trim();
            const payload: HabitCreatePayload = {
                habit_name: trimmedName,
                description: description.trim() || undefined,
                priority,
                category_id: categoryId ? Number(categoryId) : undefined,
            };

            const createdHabit = await createHabit(payload);
            const createdHabitId = createdHabit?.habit_id;

            const collisions: PendingCollisionItem[] = [];
            const otherErrors: string[] = [];

            if (createdHabitId && draftSchedules.length > 0) {
                for (const slot of draftSchedules) {
                    try {
                        await createHabitSchedule({
                            habit_id: createdHabitId,
                            day_of_week: slot.day_of_week,
                            start_time: `${slot.start_time}:00`,
                            end_time: slot.end_time ? `${slot.end_time}:00` : null,
                            duration_minutes: slot.end_time ? null : (slot.duration_minutes ?? 30),
                            reminder_minutes_before:
                                slot.reminder_minutes_before === undefined
                                    ? 15
                                    : slot.reminder_minutes_before,
                            status: 'Active',
                            allow_overlap: false,
                        });
                    } catch (slotErr) {
                        if (slotErr instanceof ScheduleCollisionError) {
                            collisions.push({
                                habitId: createdHabitId,
                                habitName: trimmedName,
                                slot,
                                message: slotErr.message,
                            });
                        } else {
                            otherErrors.push(`${slot.day_of_week}: ${(slotErr as Error).message}`);
                        }
                    }
                }
            }

            setHabitName('');
            setDescription('');
            setPriority('Medium');
            setAiPrompt('');
            setAiSuggestedCategory(null);
            setDraftSchedules([]);

            if (otherErrors.length > 0) {
                setScheduleWarning(
                    `Habit created, but some slots could not be added: ${otherErrors.join('; ')}.`
                );
            }

            if (collisions.length > 0) {
                setCollisionQueue(collisions);
            } else {
                onHabitCreated();
            }
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setLoading(false);
        }
    };

    const startRescheduleCollision = (idx: number) => {
        const target = collisionQueue[idx];
        if (!target) return;
        setReschedulingIndex(idx);
        setEditStartTime(target.slot.start_time);
        setEditEndTime(target.slot.end_time || '');
        setEditDuration(target.slot.duration_minutes ?? 30);
    };

    const handleResolveCollision = async (
        idx: number,
        allowOverlap: boolean,
        overrideSlot?: ParsedScheduleSlot
    ) => {
        const item = collisionQueue[idx];
        if (!item) return;
        const slotToSave = overrideSlot ?? item.slot;

        setResolvingCollision(true);
        setError(null);
        try {
            await createHabitSchedule({
                habit_id: item.habitId,
                day_of_week: slotToSave.day_of_week,
                start_time: `${slotToSave.start_time}:00`,
                end_time: slotToSave.end_time ? `${slotToSave.end_time}:00` : null,
                duration_minutes: slotToSave.end_time ? null : (slotToSave.duration_minutes ?? 30),
                reminder_minutes_before:
                    slotToSave.reminder_minutes_before === undefined
                        ? 15
                        : slotToSave.reminder_minutes_before,
                status: 'Active',
                allow_overlap: allowOverlap,
            });

            const remaining = collisionQueue.filter((_, i) => i !== idx);
            setCollisionQueue(remaining);
            setReschedulingIndex(null);
            if (remaining.length === 0) {
                onHabitCreated();
            }
        } catch (err) {
            if (err instanceof ScheduleCollisionError) {
                setCollisionQueue((prev) =>
                    prev.map((entry, i) =>
                        i === idx ? { ...entry, slot: slotToSave, message: err.message } : entry
                    )
                );
            } else {
                setError((err as Error).message);
            }
        } finally {
            setResolvingCollision(false);
        }
    };

    const handleDismissCollision = (idx: number) => {
        const remaining = collisionQueue.filter((_, i) => i !== idx);
        setCollisionQueue(remaining);
        setReschedulingIndex(null);
        if (remaining.length === 0) {
            onHabitCreated();
        }
    };

    return (
        <div className="w-full p-4 sm:p-6 bg-white dark:bg-gray-800 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-700 transition-colors">
            <h3 className="text-lg sm:text-xl font-bold mb-4 text-gray-900 dark:text-white tracking-tight">
                Create New Habit
            </h3>

            {/* AI Natural-Language Quick Fill Bar */}
            <div className="mb-5 p-3.5 rounded-2xl bg-indigo-50/70 dark:bg-indigo-500/10 border border-indigo-200/80 dark:border-indigo-400/20 space-y-2">
                <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M13 10V3L4 14h7v7l9-11h-7z"
                            />
                        </svg>
                        Quick Fill with AI
                    </span>
                    <span className="text-[11px] text-gray-500 dark:text-slate-400">
                        Describe habit, days &amp; times in plain English
                    </span>
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                    <input
                        type="text"
                        value={aiPrompt}
                        onChange={(e) => setAiPrompt(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                handleAiQuickFill();
                            }
                        }}
                        placeholder="e.g., Gym Mon, Wed, Fri 6:30 AM to 8:00 AM with 30m reminder"
                        className="flex-1 px-3.5 py-2 bg-white dark:bg-gray-800 border border-indigo-200 dark:border-indigo-400/25 rounded-xl text-xs sm:text-sm text-gray-900 dark:text-white dark:placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                    <button
                        type="button"
                        disabled={aiParsing || aiPrompt.trim().length < 3}
                        onClick={handleAiQuickFill}
                        className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors shrink-0 cursor-pointer"
                    >
                        {aiParsing ? 'Parsing...' : 'Auto-Fill Form'}
                    </button>
                </div>
            </div>

            {error && (
                <div className="p-3 mb-4 text-sm text-red-700 dark:text-red-300 bg-red-100 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-xl">
                    {error}
                </div>
            )}

            {scheduleWarning && (
                <div className="p-3 mb-4 text-xs text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-xl">
                    {scheduleWarning}
                </div>
            )}

            {/* Interactive Schedule Collision Resolution Cards */}
            {collisionQueue.length > 0 && (
                <div className="mb-4 space-y-2.5">
                    {collisionQueue.map((item, idx) => {
                        const isEditingThis = reschedulingIndex === idx;
                        return (
                            <div
                                key={`${item.habitId}-${item.slot.day_of_week}-${idx}`}
                                className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-900/35 border border-amber-300 dark:border-amber-700 text-xs text-amber-950 dark:text-amber-100 space-y-2.5"
                            >
                                <div className="flex items-start justify-between gap-2">
                                    <div>
                                        <p className="font-bold text-amber-900 dark:text-amber-200">
                                            Schedule Collision Detected ({item.habitName})
                                        </p>
                                        <p className="mt-0.5 text-amber-800 dark:text-amber-200/90">
                                            {item.message} Would you like to reschedule or keep it?
                                        </p>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => handleDismissCollision(idx)}
                                        className="text-amber-700 dark:text-amber-300 hover:underline shrink-0"
                                    >
                                        Skip slot
                                    </button>
                                </div>

                                {isEditingThis ? (
                                    <div className="flex flex-wrap items-end gap-2 pt-1">
                                        <div>
                                            <label className="block text-[11px] font-semibold mb-1">
                                                New Start ({item.slot.day_of_week})
                                            </label>
                                            <input
                                                type="time"
                                                value={editStartTime}
                                                onChange={(e) => setEditStartTime(e.target.value)}
                                                className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-gray-800 border border-amber-300 dark:border-amber-700 text-gray-900 dark:text-white"
                                            />
                                        </div>

                                        {item.slot.end_time ? (
                                            <div>
                                                <label className="block text-[11px] font-semibold mb-1">
                                                    New End
                                                </label>
                                                <input
                                                    type="time"
                                                    value={editEndTime}
                                                    onChange={(e) => setEditEndTime(e.target.value)}
                                                    className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-gray-800 border border-amber-300 dark:border-amber-700 text-gray-900 dark:text-white"
                                                />
                                            </div>
                                        ) : (
                                            <div>
                                                <label className="block text-[11px] font-semibold mb-1">
                                                    Duration (mins)
                                                </label>
                                                <input
                                                    type="number"
                                                    min={1}
                                                    max={1439}
                                                    value={editDuration}
                                                    onChange={(e) => setEditDuration(Number(e.target.value))}
                                                    className="w-24 px-2.5 py-1.5 rounded-lg bg-white dark:bg-gray-800 border border-amber-300 dark:border-amber-700 text-gray-900 dark:text-white"
                                                />
                                            </div>
                                        )}

                                        <button
                                            type="button"
                                            disabled={resolvingCollision}
                                            onClick={() =>
                                                handleResolveCollision(idx, false, {
                                                    ...item.slot,
                                                    start_time: editStartTime,
                                                    end_time: item.slot.end_time ? editEndTime : null,
                                                    duration_minutes: item.slot.end_time
                                                        ? null
                                                        : editDuration,
                                                })
                                            }
                                            className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold"
                                        >
                                            {resolvingCollision ? 'Saving...' : 'Save New Time'}
                                        </button>
                                        <button
                                            type="button"
                                            disabled={resolvingCollision}
                                            onClick={() => setReschedulingIndex(null)}
                                            className="px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 font-medium"
                                        >
                                            Cancel
                                        </button>
                                    </div>
                                ) : (
                                    <div className="flex items-center justify-end gap-2">
                                        <button
                                            type="button"
                                            disabled={resolvingCollision}
                                            onClick={() => startRescheduleCollision(idx)}
                                            className="px-3 py-1.5 rounded-lg border border-amber-400 dark:border-amber-600 text-amber-900 dark:text-amber-100 hover:bg-amber-100 dark:hover:bg-amber-900/50 font-semibold"
                                        >
                                            Reschedule
                                        </button>
                                        <button
                                            type="button"
                                            disabled={resolvingCollision}
                                            onClick={() => handleResolveCollision(idx, true)}
                                            className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold"
                                        >
                                            {resolvingCollision ? 'Saving...' : 'Keep Anyway'}
                                        </button>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                            Habit Name
                        </label>
                        <input
                            type="text"
                            value={habitName}
                            onChange={(e) => setHabitName(e.target.value)}
                            placeholder="e.g., Morning Jog"
                            required
                            className="w-full px-4 py-2.5 sm:py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm text-gray-900 dark:text-white dark:placeholder-gray-400"
                        />
                    </div>

                    <div>
                        <div className="flex items-center justify-between mb-1">
                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                                Category
                            </label>
                            <button
                                type="button"
                                onClick={() => setIsAddingCategory((prev) => !prev)}
                                className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                            >
                                {isAddingCategory ? 'Cancel' : '+ New'}
                            </button>
                        </div>

                        {isAddingCategory ? (
                            <div className="flex items-center gap-1.5">
                                <input
                                    type="text"
                                    value={newCategoryName}
                                    onChange={(e) => setNewCategoryName(e.target.value)}
                                    placeholder="Category name"
                                    className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm text-gray-900 dark:text-white dark:placeholder-gray-400"
                                />
                                <button
                                    type="button"
                                    disabled={categorySaving || !newCategoryName.trim()}
                                    onClick={handleQuickCreateCategory}
                                    className="px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium rounded-xl disabled:opacity-50 shrink-0"
                                >
                                    {categorySaving ? '...' : 'Add'}
                                </button>
                            </div>
                        ) : (
                            <select
                                value={categoryId}
                                onChange={(e) => setCategoryId(e.target.value)}
                                className="w-full px-4 py-2.5 sm:py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm text-gray-900 dark:text-white"
                            >
                                <option value="">Default / Unassigned</option>
                                {categories.map((cat) => (
                                    <option key={cat.category_id} value={cat.category_id}>
                                        {cat.category_name}
                                    </option>
                                ))}
                            </select>
                        )}

                        {aiSuggestedCategory && !categoryId && (
                            <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-900/30 px-2.5 py-1 rounded-lg">
                                <span>Suggested: <strong>{aiSuggestedCategory}</strong></span>
                                <button
                                    type="button"
                                    disabled={categorySaving}
                                    onClick={handleAcceptSuggestedCategory}
                                    className="font-semibold underline hover:no-underline shrink-0"
                                >
                                    {categorySaving ? 'Creating...' : 'Create & Select'}
                                </button>
                            </div>
                        )}
                    </div>

                    <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                            Priority
                        </label>
                        <select
                            value={priority}
                            onChange={(e) => setPriority(e.target.value as 'High' | 'Medium' | 'Low')}
                            className="w-full px-4 py-2.5 sm:py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm text-gray-900 dark:text-white"
                        >
                            <option value="High">High</option>
                            <option value="Medium">Medium</option>
                            <option value="Low">Low</option>
                        </select>
                    </div>
                </div>

                <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        Description (optional)
                    </label>
                    <textarea
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="e.g., Run 3 Kilometers around the neighborhood"
                        rows={2}
                        className="w-full px-4 py-2.5 sm:py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm text-gray-900 dark:text-white dark:placeholder-gray-400"
                    />
                </div>

                {/* Extracted Weekly Schedule Preview (Human-in-the-Loop) */}
                {draftSchedules.length > 0 && (
                    <div className="p-3.5 rounded-xl bg-gray-50 dark:bg-gray-700/50 border border-gray-200 dark:border-gray-600 space-y-2">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-300">
                                Detected Weekly Schedule ({draftSchedules.length} {draftSchedules.length === 1 ? 'slot' : 'slots'})
                            </span>
                            <button
                                type="button"
                                onClick={() => setDraftSchedules([])}
                                className="text-[11px] text-gray-500 dark:text-gray-400 hover:underline"
                            >
                                Clear slots
                            </button>
                        </div>

                        <div className="flex flex-wrap gap-2">
                            {draftSchedules.map((slot, idx) => {
                                const reminderLabel = formatReminderTag(slot.reminder_minutes_before);
                                return (
                                    <span
                                        key={`${slot.day_of_week}-${slot.start_time}-${idx}`}
                                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 text-xs text-gray-800 dark:text-gray-200"
                                    >
                                        <strong className="text-indigo-600 dark:text-indigo-400">
                                            {slot.day_of_week.slice(0, 3)}
                                        </strong>
                                        <span>
                                            {slot.start_time}
                                            {slot.end_time
                                                ? `–${slot.end_time}`
                                                : ` (${slot.duration_minutes ?? 30}m)`}
                                        </span>
                                        {reminderLabel && (
                                            <span className="text-[10px] px-1.5 py-0.2 bg-indigo-50 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 rounded">
                                                {reminderLabel}
                                            </span>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => handleRemoveDraftSlot(idx)}
                                            aria-label={`Remove ${slot.day_of_week} slot`}
                                            className="ml-0.5 text-gray-400 hover:text-red-500 font-bold"
                                        >
                                            ×
                                        </button>
                                    </span>
                                );
                            })}
                        </div>
                    </div>
                )}

                <div className="flex justify-end pt-1">
                    <button
                        type="submit"
                        disabled={loading}
                        className="w-full sm:w-auto py-2.5 px-6 bg-indigo-600 hover:bg-indigo-700 text-white font-medium rounded-xl transition-colors shadow-sm disabled:opacity-50 text-sm cursor-pointer"
                    >
                        {loading
                            ? 'Saving Habit...'
                            : draftSchedules.length > 0
                                ? `Add Habit & ${draftSchedules.length} Schedule${draftSchedules.length === 1 ? '' : 's'}`
                                : 'Add Habit'}
                    </button>
                </div>
            </form>
        </div>
    );
};