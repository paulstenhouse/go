import { createFileRoute, Link, Outlet } from '@tanstack/react-router';
import { Button, toast } from '@kardoe/ui';
import { Link2, LogOut } from 'lucide-react';
import { useState } from 'react';
import { getAdminInfo } from '../../server/fns';

export const Route = createFileRoute('/admin/_authed')({
  // Server-side session check for every admin page and client navigation.
  beforeLoad: async () => ({ admin: await getAdminInfo() }),
  component: AdminLayout,
});

function AdminLayout() {
  const [leaving, setLeaving] = useState(false);

  async function logout() {
    setLeaving(true);
    try {
      const res = await fetch('/api/session/logout', { method: 'POST', credentials: 'same-origin' });
      if (!res.ok) throw new Error(String(res.status));
      await res.json().catch(() => null);
      window.location.assign('/admin/login');
    } catch {
      setLeaving(false);
      toast.error('Sign-out failed', 'Please try again.');
    }
  }

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-10 border-b border-border bg-surface/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4">
          <Link to="/admin" className="flex items-center gap-2 font-semibold">
            <span className="flex size-7 items-center justify-center rounded-md bg-accent text-accent-fg">
              <Link2 className="size-4" aria-hidden />
            </span>
            go
          </Link>
          <nav className="flex items-center gap-1 text-sm">
            <Link
              to="/admin"
              className="rounded-md px-2.5 py-1.5 text-muted hover:bg-bg hover:text-fg"
              activeProps={{ className: 'bg-bg text-fg' }}
              activeOptions={{ exact: true, includeSearch: false }}
            >
              Links
            </Link>
          </nav>
          <div className="ml-auto">
            <Button size="sm" variant="ghost" onClick={logout} disabled={leaving}>
              <LogOut className="size-4" aria-hidden />
              Sign out
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
}
