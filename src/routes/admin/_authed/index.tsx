import { createFileRoute, Link, useNavigate, useRouter } from '@tanstack/react-router';
import { Button, Input, Menu, toast, Tooltip, useConfirm } from '@kardoe/ui';
import { BarChart3, ChevronLeft, ChevronRight, Copy, ExternalLink, MoreHorizontal, Pencil, Plus, RotateCcw, Search, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { LinkDialog, type LinkFormValues } from '../../../components/LinkDialog';
import { copyText, formatDateTime, formatNumber } from '../../../lib/format';
import { createLinkFn, deleteLinkFn, fetchLinks, resetLinkStatsFn, updateLinkFn } from '../../../server/fns';
import type { LinkRow } from '../../../worker/links';

interface LinksSearch {
  page?: number;
  q?: string;
}

export const Route = createFileRoute('/admin/_authed/')({
  validateSearch: (search: Record<string, unknown>): LinksSearch => {
    const page = Number(search.page);
    return {
      page: Number.isSafeInteger(page) && page > 1 ? page : undefined,
      q: typeof search.q === 'string' && search.q.trim() ? search.q.slice(0, 200) : undefined,
    };
  },
  loaderDeps: ({ search }) => ({ page: search.page ?? 1, q: search.q ?? '' }),
  loader: ({ deps }) => fetchLinks({ data: { page: deps.page, search: deps.q } }),
  head: () => ({ meta: [{ title: 'Links · go' }] }),
  component: LinksPage,
});

function LinksPage() {
  const { links, pagination } = Route.useLoaderData();
  const { admin } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const router = useRouter();
  const confirm = useConfirm();
  const [query, setQuery] = useState(search.q ?? '');
  const [dialog, setDialog] = useState<{ open: boolean; link?: LinkRow }>({ open: false });

  // Debounced search: update the URL (and so the loader) 250ms after typing.
  useEffect(() => {
    const q = query.trim();
    if (q === (search.q ?? '')) return;
    const t = setTimeout(() => navigate({ search: { q: q || undefined, page: undefined }, replace: true }), 250);
    return () => clearTimeout(t);
  }, [query, search.q, navigate]);

  const shortUrl = (code: string) => `${admin.origin}/${code}`;

  async function copy(code: string) {
    if (await copyText(shortUrl(code))) toast.success('Copied', shortUrl(code));
    else toast.error('Could not copy', shortUrl(code));
  }

  async function save(values: LinkFormValues) {
    const payload = { shortCode: values.shortCode.trim(), destinationUrl: values.destinationUrl.trim(), notes: values.notes };
    if (dialog.link) {
      await updateLinkFn({ data: { ...payload, id: dialog.link.id } });
      toast.success('Link updated', `/${payload.shortCode}`);
    } else {
      await createLinkFn({ data: payload });
      if (await copyText(shortUrl(payload.shortCode))) toast.success('Link created and copied', shortUrl(payload.shortCode));
      else toast.success('Link created', shortUrl(payload.shortCode));
    }
    await router.invalidate();
  }

  async function remove(link: LinkRow) {
    const ok = await confirm({
      title: `Delete /${link.short_code}?`,
      description: 'The short link stops working immediately and its analytics are deleted. This cannot be undone.',
      confirmLabel: 'Delete link',
    });
    if (!ok) return;
    try {
      await deleteLinkFn({ data: { id: link.id } });
      toast.success('Link deleted', `/${link.short_code}`);
      await router.invalidate();
    } catch (e) {
      toast.error('Delete failed', e instanceof Error ? e.message : undefined);
    }
  }

  async function reset(link: LinkRow) {
    const ok = await confirm({
      title: `Reset stats for /${link.short_code}?`,
      description: 'Sets the click count to zero and deletes all analytics for this link. The link keeps working.',
      confirmLabel: 'Reset stats',
    });
    if (!ok) return;
    try {
      await resetLinkStatsFn({ data: { id: link.id } });
      toast.success('Statistics reset', `/${link.short_code}`);
      await router.invalidate();
    } catch (e) {
      toast.error('Reset failed', e instanceof Error ? e.message : undefined);
    }
  }

  const page = pagination.page;
  const from = pagination.total === 0 ? 0 : (page - 1) * pagination.limit + 1;
  const to = Math.min(page * pagination.limit, pagination.total);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-xl font-semibold">Links</h1>
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input
            type="search"
            aria-label="Search links"
            placeholder="Search code, URL or notes"
            className="pl-8"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <Button variant="primary" onClick={() => setDialog({ open: true })}>
          <Plus className="size-4" aria-hidden />
          New link
        </Button>
      </div>

      <div className="overflow-hidden rounded-lg border border-border bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="border-b border-border bg-bg text-xs uppercase tracking-wide text-muted">
              <tr>
                <th className="px-4 py-2.5 font-medium">Short link</th>
                <th className="px-4 py-2.5 font-medium">Destination</th>
                <th className="px-4 py-2.5 text-right font-medium">Clicks</th>
                <th className="px-4 py-2.5 font-medium">Last click</th>
                <th className="hidden px-4 py-2.5 font-medium xl:table-cell">Created</th>
                <th className="w-12 px-2 py-2.5"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {links.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-muted">
                    {search.q ? `No links match “${search.q}”.` : 'No links yet. Create the first one.'}
                  </td>
                </tr>
              ) : (
                links.map((link) => (
                  <tr key={link.id} className="hover:bg-bg/60">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-1.5">
                        <Link
                          to="/admin/analytics/$code"
                          params={{ code: link.short_code }}
                          className="font-mono font-medium text-fg hover:text-accent"
                        >
                          /{link.short_code}
                        </Link>
                        <Tooltip.Root>
                          <Tooltip.Trigger
                            render={
                              <button
                                type="button"
                                onClick={() => copy(link.short_code)}
                                className="rounded p-1 text-muted hover:bg-bg hover:text-fg"
                                aria-label={`Copy ${shortUrl(link.short_code)}`}
                              />
                            }
                          >
                            <Copy className="size-3.5" aria-hidden />
                          </Tooltip.Trigger>
                          <Tooltip.Content>Copy short URL</Tooltip.Content>
                        </Tooltip.Root>
                      </div>
                      {link.notes ? <div className="mt-0.5 max-w-[14rem] truncate text-xs text-muted" title={link.notes}>{link.notes}</div> : null}
                    </td>
                    <td className="max-w-[18rem] px-4 py-2.5">
                      <a
                        href={link.destination_url}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="block truncate text-muted hover:text-accent hover:underline"
                        title={link.destination_url}
                      >
                        {link.destination_url}
                      </a>
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatNumber(link.click_count ?? 0)}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-muted">{formatDateTime(link.last_clicked, admin.timeZone)}</td>
                    <td className="hidden whitespace-nowrap px-4 py-2.5 text-muted xl:table-cell">{formatDateTime(link.created_at, admin.timeZone)}</td>
                    <td className="px-2 py-2.5 text-right">
                      <Menu.Root>
                        <Menu.Trigger
                          render={<Button size="sm" variant="ghost" aria-label={`Actions for /${link.short_code}`} />}
                        >
                          <MoreHorizontal className="size-4" aria-hidden />
                        </Menu.Trigger>
                        <Menu.Content align="end">
                          <Menu.Item onClick={() => navigate({ to: '/admin/analytics/$code', params: { code: link.short_code } })}>
                            <BarChart3 className="size-4" aria-hidden /> Analytics
                          </Menu.Item>
                          <Menu.Item onClick={() => copy(link.short_code)}>
                            <Copy className="size-4" aria-hidden /> Copy short URL
                          </Menu.Item>
                          <Menu.Item onClick={() => window.open(link.destination_url, '_blank', 'noopener,noreferrer')}>
                            <ExternalLink className="size-4" aria-hidden /> Open destination
                          </Menu.Item>
                          <Menu.Item onClick={() => setDialog({ open: true, link })}>
                            <Pencil className="size-4" aria-hidden /> Edit
                          </Menu.Item>
                          <Menu.Separator />
                          <Menu.Item onClick={() => reset(link)}>
                            <RotateCcw className="size-4" aria-hidden /> Reset stats
                          </Menu.Item>
                          <Menu.Item onClick={() => remove(link)} className="text-red-600">
                            <Trash2 className="size-4" aria-hidden /> Delete
                          </Menu.Item>
                        </Menu.Content>
                      </Menu.Root>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-2.5 text-sm text-muted">
          <span>
            {pagination.total === 0 ? '0 links' : `${from}–${to} of ${formatNumber(pagination.total)}`}
          </span>
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              aria-label="Previous page"
              disabled={page <= 1}
              onClick={() => navigate({ search: (s) => ({ ...s, page: page - 1 > 1 ? page - 1 : undefined }) })}
            >
              <ChevronLeft className="size-4" aria-hidden />
            </Button>
            <span className="px-2 tabular-nums">
              {page} / {Math.max(1, pagination.pages)}
            </span>
            <Button
              size="sm"
              aria-label="Next page"
              disabled={page >= pagination.pages}
              onClick={() => navigate({ search: (s) => ({ ...s, page: page + 1 }) })}
            >
              <ChevronRight className="size-4" aria-hidden />
            </Button>
          </div>
        </div>
      </div>

      <LinkDialog
        open={dialog.open}
        link={dialog.link}
        origin={admin.origin}
        onOpenChange={(open) => setDialog((d) => ({ ...d, open }))}
        onSubmit={save}
      />
    </div>
  );
}
