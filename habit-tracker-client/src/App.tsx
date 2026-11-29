import { useState, useEffect, useCallback } from 'react';
import { Login } from './components/Login';
import { Register } from './components/Register';
import { VerifyEmail } from './components/VerifyEmail';
import { ForgotPassword } from './components/ForgotPassword';
import { OccurrenceTracker } from './components/OccurrenceTracker';
import { HabitList } from './components/HabitList';
import { GoalsManager } from './components/GoalsManager';
import AppLayout, { type NavTab } from './components/AppLayout';
import { SettingsManager } from './components/SettingsManager';
import { AnalyticsDashboard } from './components/AnalyticsDashboard';
import { initThemeListener, applyTheme, type ThemePreference } from './utils/theme';
import { fetchUserSettings } from './services/settingsService';
import { getCurrentUser } from './services/api';
import { CategoryManager } from './components/CategoryManager';
import { AuthLayout } from './components/AuthLayout';
import { DeleteAccountPage } from './components/DeleteAccountPage';
import './App.css';

type AuthView = 'login' | 'register' | 'verify-email' | 'forgot-password';

function App() {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() =>
    Boolean(localStorage.getItem('access_token'))
  );
  const [currentView, setCurrentView] = useState<AuthView>('login');
  const [pendingVerificationEmail, setPendingVerificationEmail] = useState<string>('');
  const [username, setUsername] = useState<string | null>(() =>
    localStorage.getItem('username')
  );
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(() => {
    const userKey = localStorage.getItem('username') || 'default';
    return localStorage.getItem(`habit_avatar_${userKey}`);
  });

  const handleLogout = useCallback(() => {
    localStorage.removeItem('access_token');
    localStorage.removeItem('username');
    setIsAuthenticated(false);
    setUsername(null);
    setUserEmail(null);
    setAvatarUrl(null);
    setActiveTab('dashboard');
  }, []);

  const hydrateUserProfile = useCallback(() => {
    getCurrentUser()
      .then((profile) => {
        if (profile?.email) {
          setUserEmail(profile.email);
        }
        if (profile?.username) {
          setUsername(profile.username);
          localStorage.setItem('username', profile.username);
        }
        if (profile?.avatar_url) {
          setAvatarUrl(profile.avatar_url);
          const userKey = profile.username || localStorage.getItem('username') || 'default';
          localStorage.setItem(`habit_avatar_${userKey}`, profile.avatar_url);
        }
      })
      .catch(() => {
        // 401 is handled globally via auth:expired; keep session on transient network errors
      });
  }, []);

  useEffect(() => {
    const cleanup = initThemeListener();
    const token = localStorage.getItem('access_token');
    const storedUsername = localStorage.getItem('username');

    if (token) {
      setIsAuthenticated(true);
      if (storedUsername) setUsername(storedUsername);
      const userKey = storedUsername || 'default';
      setAvatarUrl(localStorage.getItem(`habit_avatar_${userKey}`));

      hydrateUserProfile();

      fetchUserSettings()
        .then((settings) => {
          if (settings?.theme) {
            applyTheme(settings.theme as ThemePreference);
          }
          if (settings?.avatar_url !== undefined) {
            setAvatarUrl(settings.avatar_url);
            if (settings.avatar_url) {
              localStorage.setItem(`habit_avatar_${userKey}`, settings.avatar_url);
            } else {
              localStorage.removeItem(`habit_avatar_${userKey}`);
            }
          }
        })
        .catch(() => {
          // keep cached localstorage theme if request fails
        });
    }

    const onAuthExpired = () => {
      handleLogout();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && localStorage.getItem('access_token')) {
        hydrateUserProfile();
      }
    };

    window.addEventListener('auth:expired', onAuthExpired);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cleanup();
      window.removeEventListener('auth:expired', onAuthExpired);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [handleLogout, hydrateUserProfile]);

  if (window.location.pathname === '/delete-account') {
    return <DeleteAccountPage />;
  }

  if (!isAuthenticated) {
    return (
      <AuthLayout>
        {currentView === 'login' && (
          <Login
            onLoginSuccess={() => {
              const loggedInUser = localStorage.getItem('username');
              setIsAuthenticated(true);
              setUsername(loggedInUser);
              setAvatarUrl(localStorage.getItem(`habit_avatar_${loggedInUser || 'default'}`));
              hydrateUserProfile();
            }}
            onSwitchToRegister={() => setCurrentView('register')}
            onSwitchToForgotPassword={() => setCurrentView('forgot-password')}
            onSwitchToVerifyEmail={() => {
              setPendingVerificationEmail('');
              setCurrentView('verify-email');
            }}
          />
        )}
        {currentView === 'register' && (
          <Register
            onRegisterSuccess={(registeredEmail) => {
              setPendingVerificationEmail(registeredEmail);
              setCurrentView('verify-email');
            }}
            onGoogleAuthSuccess={() => {
              const loggedInUser = localStorage.getItem('username');
              setIsAuthenticated(true);
              setUsername(loggedInUser);
              setAvatarUrl(localStorage.getItem(`habit_avatar_${loggedInUser || 'default'}`));
              hydrateUserProfile();
            }}
            onSwitchToLogin={() => setCurrentView('login')}
          />
        )}
        {currentView === 'verify-email' && (
          <VerifyEmail
            initialEmail={pendingVerificationEmail}
            onVerified={() => setCurrentView('login')}
            onBackToLogin={() => setCurrentView('login')}
          />
        )}
        {currentView === 'forgot-password' && (
          <ForgotPassword
            onResetSuccess={() => setCurrentView('login')}
            onBackToLogin={() => setCurrentView('login')}
          />
        )}
      </AuthLayout>
    );
  }

  return (
    <AppLayout
      activeTab={activeTab}
      onTabChange={setActiveTab}
      username={username}
      userEmail={userEmail}
      avatarUrl={avatarUrl}
      onLogout={handleLogout}
    >
      {activeTab === 'dashboard' && (
        <div className="space-y-8">
          <OccurrenceTracker onNavigateToHabits={() => setActiveTab('habits')} />
        </div>
      )}
      {activeTab === 'habits' && (
        <div>
          <HabitList />
        </div>
      )}
      {activeTab === 'categories' && (
        <CategoryManager />
      )}
      {activeTab === 'goals' && (
        <GoalsManager />
      )}
      {activeTab === 'analytics' && (
        <AnalyticsDashboard />
      )}
      {activeTab === 'settings' && (
        <SettingsManager
          userEmail={userEmail}
          avatarUrl={avatarUrl}
          onAvatarChange={setAvatarUrl}
          onUsernameChange={(newUsername) => setUsername(newUsername)}
          onEmailChange={(newEmail) => setUserEmail(newEmail)}
          onLogout={handleLogout}
        />
      )}
    </AppLayout>
  );
}

export default App;