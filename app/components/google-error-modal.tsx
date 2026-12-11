'use client';

import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

// GoogleErrorModal surfaces a Google OAuth error from the token broker as a
// dismissible modal (Esc / click-outside / Close). When the broker returned a
// grant_url (a root-relative path into the home app's consent route), it's shown
// as the full absolute https:// URL so the user can (re-)authorize this app and
// return.
//
// Usage (server component): catch a GoogleTokenError (see lib/google.ts) and
// pass its fields — a class instance can't cross the server→client boundary, so
// hand over the plain `message` and `grantURL`:
//
//   let err: { message: string; grantURL?: string } | null = null;
//   try { await doGoogleWork(); }
//   catch (e) {
//     if (e instanceof GoogleTokenError) err = { message: e.message, grantURL: e.grantURL };
//     else err = { message: e instanceof Error ? e.message : 'Something went wrong.' };
//   }
//   ...
//   {err ? <GoogleErrorModal message={err.message} grantURL={err.grantURL ?? null} /> : null}
export function GoogleErrorModal({
  message,
  grantURL,
  title = 'Google access needed',
}: {
  message: string;
  // Root-relative consent path from the broker, or null when the failure has no
  // grant_url (e.g. rate-limited / unavailable).
  grantURL: string | null;
  title?: string;
}) {
  const [open, setOpen] = useState(true);
  // Resolve grant_url against this origin on the client to show the full https
  // URL. Kept in state (initialized to the raw path) so the server and first
  // client render match, then upgraded to absolute after mount.
  const [href, setHref] = useState<string | null>(grantURL);
  useEffect(() => {
    if (grantURL) setHref(new URL(grantURL, window.location.origin).toString());
  }, [grantURL]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{message}</DialogDescription>
        </DialogHeader>

        {href ? (
          <div className="rounded-md border border-border bg-muted/40 p-3 text-sm text-foreground">
            <p className="mb-1 font-medium">Authorize this app:</p>
            <a
              href={href}
              className="font-medium break-all underline underline-offset-2"
            >
              {href}
            </a>
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="secondary" onClick={() => setOpen(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
