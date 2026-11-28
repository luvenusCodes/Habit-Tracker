import React, { useEffect, useState } from 'react';
import { GoogleLogin, type CredentialResponse } from '@react-oauth/google';
import {
    getCurrentUser,
    deleteCurrentAccount,
    LoginUserJson,
    loginWithGoogle,
} from '../services/api';
import type { User } from '../types';

export const DeleteAccountPage: React.FC = () => {
    const [profile, setProfile] = useState<User | null>(null);
    const [checkingAuth, setCheckingAuth] = useState<boolean>(true);

    // Inline login state (used if opened in an external browser without a token)
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [authLoading, setAuthLoading] = useState(false);

    // Confirmation & deletion state
    const [confirmText, setConfirmText] = useState('');
    const [deleting, setDeleting] = useState(false);
    const [deleted, setDeleted] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const loadSessionProfile = async () => {
        const token = localStorage.getItem('access_token');
        if (!token) {
            setProfile(null);
            setCheckingAuth(false);
            return;
        }
        try {
            setCheckingAuth(true);
            const me = await getCurrentUser();
            setProfile(me);
        } catch {
            localStorage.removeItem('access_token');
            localStorage.removeItem('username');
            setProfile(null);
        } finally {
            setCheckingAuth(false);
        }
    };

    useEffect(() => {
        loadSessionProfile();
    }, []);

    const handleCredentialLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        setAuthLoading(true);
        setError(null);
        try {
            const res = await LoginUserJson({ username, password });
            localStorage.setItem('access_token', res.access_token);
            localStorage.setItem('username', res.username);
            await loadSessionProfile();
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setAuthLoading(false);
        }
    };

    const handleGoogleSuccess = async (credentialResponse: CredentialResponse) => {
        if (!credentialResponse.credential) {
            setError('Google authentication did not return a valid credential.');
            return;
        }
        setAuthLoading(true);
        setError(null);
        try {
            const res = await loginWithGoogle(credentialResponse.credential);
            localStorage.setItem('access_token', res.access_token);
            localStorage.setItem('username', res.username);
            await loadSessionProfile();
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setAuthLoading(false);
        }
    };

    const handlePermanentDelete = async (e: React.FormEvent) => {
        e.preventDefault();
        if (confirmText.trim() !== 'DELETE') return;

        setDeleting(true);
        setError(null);
        try {
            await deleteCurrentAccount();
            const userKey = profile?.username || localStorage.getItem('username') || 'default';
            localStorage.removeItem('access_token');
            localStorage.removeItem('username');
            localStorage.removeItem(`habit_avatar_${userKey}`);
            setProfile(null);
            setDeleted(true);
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setDeleting(false);
        }
    };

    return (
        <div className="min-h-dvh bg-gray-50 dark:bg-[#0c0d10] text-gray-900 dark:text-white flex items-center justify-center p-4">
            <div className="w-full max-w-md rounded-3xl bg-white dark:bg-[#1e1f26] border border-gray-200 dark:border-white/10 shadow-xl p-6 sm:p-7 space-y-5">
                {/* Brand Header */}
                <div className="flex items-center justify-between border-b border-gray-100 dark:border-white/10 pb-4">
                    <div>
                        <span className="text-[11px] font-bold uppercase tracking-wider text-red-600 dark:text-red-400">
                            Account Management
                        </span>
                        <h1 className="text-xl font-bold tracking-tight mt-0.5">
                            Delete Habit Tracker Account
                        </h1>
                    </div>
                    <a
                        href="/"
                        className="text-xs font-semibold text-indigo-600 dark:text-emerald-400 hover:underline"
                    >
                        Back to App
                    </a>
                </div>

                {error && (
                    <div className="p-3 rounded-2xl text-xs font-medium text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/60">
                        {error}
                    </div>
                )}

                {checkingAuth ? (
                    <p className="text-sm text-center text-gray-500 dark:text-slate-400 py-6">
                        Verifying account session...
                    </p>
                ) : deleted ? (
                    <div className="space-y-4 py-2 text-center">
                        <div className="mx-auto w-12 h-12 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                            </svg>
                        </div>
                        <div className="space-y-1">
                            <h2 className="text-base font-bold">Account Permanently Deleted</h2>
                            <p className="text-xs text-gray-500 dark:text-slate-400 leading-relaxed">
                                Your profile, habits, schedules, completion history, and goals have been permanently erased from our servers.
                            </p>
                        </div>
                        <a
                            href="/"
                            className="inline-block w-full py-2.5 px-4 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition-colors"
                        >
                            Return to Home
                        </a>
                    </div>
                ) : !profile ? (
                    /* Unauthenticated view (e.g. opened from mobile external browser) */
                    <div className="space-y-4">
                        <p className="text-xs text-gray-600 dark:text-slate-300 leading-relaxed">
                            Sign in to verify ownership of the account you want to permanently delete.
                        </p>

                        <div className="flex justify-center">
                            <GoogleLogin
                                onSuccess={handleGoogleSuccess}
                                onError={() => setError('Google authentication failed.')}
                                theme="outline"
                                size="large"
                                shape="pill"
                                text="continue_with"
                                width="320"
                            />
                        </div>

                        <div className="flex items-center gap-3">
                            <span className="h-px flex-1 bg-gray-200 dark:bg-white/10" />
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-gray-400">
                                or sign in with password
                            </span>
                            <span className="h-px flex-1 bg-gray-200 dark:bg-white/10" />
                        </div>

                        <form onSubmit={handleCredentialLogin} className="space-y-3">
                            <input
                                type="text"
                                value={username}
                                onChange={(e) => setUsername(e.target.value)}
                                placeholder="Username"
                                required
                                className="w-full px-3.5 py-2.5 rounded-2xl bg-gray-50 dark:bg-[#272932] border border-gray-200 dark:border-white/10 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                            <input
                                type="password"
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                placeholder="Password"
                                required
                                className="w-full px-3.5 py-2.5 rounded-2xl bg-gray-50 dark:bg-[#272932] border border-gray-200 dark:border-white/10 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                            <button
                                type="submit"
                                disabled={authLoading}
                                className="w-full py-2.5 px-4 rounded-2xl bg-gray-900 dark:bg-white text-white dark:text-gray-950 font-semibold text-sm disabled:opacity-50"
                            >
                                {authLoading ? 'Verifying...' : 'Continue to Deletion'}
                            </button>
                        </form>
                    </div>
                ) : (
                    /* Authenticated Confirmation Form */
                    <form onSubmit={handlePermanentDelete} className="space-y-4">
                        <div className="p-3.5 rounded-2xl bg-gray-50 dark:bg-white/5 border border-gray-200/80 dark:border-white/10">
                            <p className="text-[11px] text-gray-500 dark:text-slate-400">
                                Signed in as
                            </p>
                            <p className="text-sm font-bold text-gray-900 dark:text-white">
                                {profile.username}
                            </p>
                            <p className="text-xs font-medium text-indigo-600 dark:text-emerald-400">
                                {profile.email}
                            </p>
                        </div>

                        <div className="p-3.5 rounded-2xl bg-red-50/80 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 space-y-1.5">
                            <p className="text-xs font-bold text-red-700 dark:text-red-300">
                                This action is permanent and cannot be undone:
                            </p>
                            <ul className="text-[11px] text-red-700/90 dark:text-red-300/90 list-disc pl-4 space-y-0.5">
                                <li>All habits, schedules, and categories will be erased</li>
                                <li>All daily check-ins, streaks, and analytics will be deleted</li>
                                <li>All goals and account settings will be permanently removed</li>
                            </ul>
                        </div>

                        <div>
                            <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 mb-1.5">
                                Type <span className="font-mono text-red-600 dark:text-red-400">DELETE</span> to confirm
                            </label>
                            <input
                                type="text"
                                value={confirmText}
                                onChange={(e) => setConfirmText(e.target.value)}
                                placeholder="DELETE"
                                autoComplete="off"
                                className="w-full px-3.5 py-2.5 rounded-2xl bg-gray-50 dark:bg-[#272932] border border-gray-200 dark:border-white/10 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                            />
                        </div>

                        <div className="flex items-center gap-2.5 pt-1">
                            <a
                                href="/"
                                className="flex-1 py-2.5 px-4 rounded-2xl border border-gray-200 dark:border-white/15 text-center text-sm font-semibold text-gray-700 dark:text-slate-200 hover:bg-gray-100 dark:hover:bg-white/5 transition-colors"
                            >
                                Cancel
                            </a>
                            <button
                                type="submit"
                                disabled={confirmText.trim() !== 'DELETE' || deleting}
                                className="flex-1 py-2.5 px-4 rounded-2xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold transition-colors disabled:opacity-40"
                            >
                                {deleting ? 'Deleting...' : 'Delete Forever'}
                            </button>
                        </div>
                    </form>
                )}
            </div>
        </div>
    );
};