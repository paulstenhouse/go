import { Button, Dialog, Field, Input, toast } from '@kardoe/ui';
import { Check, Copy, Dices } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { copyText, generateShortCode } from '../lib/format';
import type { LinkRow } from '../worker/links';
import { MAX_NOTES_LENGTH, validateDestinationUrl, validateShortCode } from '../worker/security';

export interface LinkFormValues {
  shortCode: string;
  destinationUrl: string;
  notes: string;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The link being edited; undefined to create one. */
  link?: LinkRow;
  origin: string;
  onSubmit: (values: LinkFormValues) => Promise<void>;
}

/** Create or edit a short link. Validation mirrors the server's. */
export function LinkDialog({ open, onOpenChange, link, origin, onSubmit }: Props) {
  const editing = !!link;
  const [values, setValues] = useState<LinkFormValues>({ shortCode: '', destinationUrl: '', notes: '' });
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    setValues(
      link
        ? { shortCode: link.short_code, destinationUrl: link.destination_url, notes: link.notes ?? '' }
        : { shortCode: generateShortCode(), destinationUrl: '', notes: '' },
    );
    setTouched(false);
    setError(null);
    setCopied(false);
  }, [open, link]);

  const code = validateShortCode(values.shortCode);
  const dest = validateDestinationUrl(values.destinationUrl);
  const notesTooLong = values.notes.length > MAX_NOTES_LENGTH;
  const shortUrl = `${origin}/${values.shortCode}`;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (!code.valid || !dest.valid || notesTooLong) return;
    setPending(true);
    setError(null);
    try {
      await onSubmit(values);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setPending(false);
    }
  }

  async function copy() {
    if (await copyText(shortUrl)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } else {
      toast.error('Could not copy', shortUrl);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content className="sm:max-w-lg">
        <Dialog.Title>{editing ? 'Edit link' : 'New short link'}</Dialog.Title>
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <Field.Root invalid={touched && !dest.valid}>
            <Field.Label>Destination URL</Field.Label>
            <Input
              type="url"
              inputMode="url"
              placeholder="https://example.com/page"
              autoFocus={!editing}
              value={values.destinationUrl}
              onChange={(e) => setValues((v) => ({ ...v, destinationUrl: e.target.value }))}
            />
            {touched && !dest.valid ? <p className="text-xs text-red-600">{dest.error}</p> : null}
          </Field.Root>

          <Field.Root invalid={touched && !code.valid}>
            <Field.Label>Short code</Field.Label>
            <div className="flex gap-2">
              <Input
                value={values.shortCode}
                spellCheck={false}
                autoCapitalize="off"
                autoComplete="off"
                onChange={(e) => setValues((v) => ({ ...v, shortCode: e.target.value }))}
              />
              <Button
                type="button"
                aria-label="Generate a random code"
                title="Generate a random code"
                onClick={() => setValues((v) => ({ ...v, shortCode: generateShortCode() }))}
              >
                <Dices className="size-4" aria-hidden />
              </Button>
            </div>
            {touched && !code.valid ? (
              <p className="text-xs text-red-600">{code.error}</p>
            ) : (
              <div className="flex items-center gap-2 text-xs text-muted">
                <span className="truncate font-mono">{shortUrl}</span>
                <button
                  type="button"
                  onClick={copy}
                  disabled={!code.valid}
                  className="inline-flex shrink-0 items-center gap-1 rounded px-1 text-accent hover:underline disabled:opacity-50"
                >
                  {copied ? <Check className="size-3" aria-hidden /> : <Copy className="size-3" aria-hidden />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
            )}
            <Field.Description>Letters, digits, “-” and “_”. Case-sensitive.</Field.Description>
          </Field.Root>

          <Field.Root invalid={notesTooLong}>
            <Field.Label>Notes</Field.Label>
            {/* @kardoe/ui has no Textarea yet: Field.Control renders one so the label is wired up. */}
            <Field.Control
              render={
                <textarea
                  rows={2}
                  className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-fg placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                  placeholder="Optional: where this link is used"
                />
              }
              value={values.notes}
              onValueChange={(notes) => setValues((v) => ({ ...v, notes: String(notes) }))}
            />
            {notesTooLong ? <p className="text-xs text-red-600">At most {MAX_NOTES_LENGTH} characters.</p> : null}
          </Field.Root>

          {error ? (
            <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          ) : null}

          <div className="flex justify-end gap-2">
            <Dialog.Close render={<Button type="button">Cancel</Button>} />
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? 'Saving…' : editing ? 'Save changes' : 'Create link'}
            </Button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
}
