import { useEffect, useState } from 'react';
import { api, type AdminUser } from './api';
import { Dashboard } from './components/Dashboard';
import { LoginView } from './components/LoginView';

export function App() {
  const [admin, setAdmin] = useState<AdminUser | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    api
      .me()
      .then((res) => setAdmin(res.admin))
      .catch(() => setAdmin(null))
      .finally(() => setChecking(false));
  }, []);

  if (checking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-400 text-sm">
        Checking admin session...
      </div>
    );
  }

  if (!admin) {
    return <LoginView onSuccess={setAdmin} />;
  }

  return (
    <Dashboard
      admin={admin}
      onLogout={async () => {
        await api.logout();
        setAdmin(null);
      }}
    />
  );
}

export default App;
