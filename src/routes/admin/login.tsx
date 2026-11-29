import { createFileRoute } from '@tanstack/react-router';
import { Button, Field, Input } from '@kardoe/ui';
import { Link2, LockKeyhole } from 'lucide-react';
import { useState, type FormEvent } from 'react';

export const Route = createFileRoute('/admin/login')({
  validateSearch: (search: Record<string, unknown>): { next?: string } => ({
    next: typeof search.next === 'string' ? search.next : undefined,
  }),
  head: () => ({ meta: [{ title: 'Sign in · go' }] }),
  component: LoginPage,
});

/** Only follow redirects back into the admin UI (mirrors safeNext on the server). */
function safeNext(value: string | undefined): string {
  if (!value || !value.startsWith('/admin') || value.startsWith('//') || value.includes('\\') || value.startsWith('/admin/login')) {
    return '/admin';
  }
  return value;
}

function LoginPage() {
  const { next } = Route.useSearch();
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const res = await fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key }),
        credentials: 'same-origin',
      });
      if (res.ok) {
        await res.json().catch(() => null);
        // Full navigation so the server renders the admin UI with the new cookie.
        window.location.assign(safeNext(next));
        return;
      }
      const body = (await res.json().catch(() => null)) as { error?: string; errorCode?: string; retryAfter?: number } | null;
      if (body?.errorCode === 'RATE_LIMIT_EXCEEDED') {
        const minutes = body.retryAfter ? Math.ceil(body.retryAfter / 60) : null;
        setError(`Too many attempts. Try again${minutes ? ` in about ${minutes} minute${minutes === 1 ? '' : 's'}` : ' later'}.`);
      } else if (body?.errorCode === 'INVALID_ADMIN_KEY') {
        setError('That key is not right.');
      } else {
        setError(body?.error || `Sign-in failed (${res.status}).`);
      }
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-xl border border-border bg-surface p-6 shadow-sm">
        <div className="mb-5 flex items-center gap-2">
          <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-accent-fg">
            <Link2 className="size-4" aria-hidden />
          </span>
          <div>
            <h1 className="text-base font-semibold">go</h1>
            <p className="text-xs text-muted">Short links admin</p>
          </div>
        </div>
        {/* No `name` on the key field and method="post": even a submit before
            hydration can never put the key into a URL. */}
        <form method="post" onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <Field.Root>
            <Field.Label>Admin key</Field.Label>
            <Input
              type="password"
              autoComplete="current-password"
              autoFocus
              required
              value={key}
              onChange={(e) => setKey(e.target.value)}
              aria-invalid={error ? true : undefined}
            />
          </Field.Root>
          {error ? (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          ) : null}
          <Button type="submit" variant="primary" disabled={pending || key === ''}>
            <LockKeyhole className="size-4" aria-hidden />
            {pending ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>
      </div>
    </main>
  );
}
