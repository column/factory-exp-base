# Agent instructions

This is a Column internal app. Read `README.md` for what it does and where its
source lives, and the [web app guide](https://internalapps.column.com/home/documentation/apps/raw)
for the platform contract.

## Dependencies

- **Install with `npm ci`** and keep `package-lock.json` in the source archive
  and in git. Uploads without it are rejected.
- **Pin exact versions** in `package.json` (`"zod": "4.6.7"`, never `^` or
  `~`). After changing dependencies, run `npm install` and ship the updated
  lockfile with the change.
- **Vet every new or bumped package**, including ones a new dependency pulls
  in. The version must be at least a week old
  (`npm view <pkg> time.<version>`) and have no open advisories on osv.dev or in
  `npm audit`. If either check fails or can't be confirmed, stop and ask the
  user. `npm install --before=<date a week ago>` keeps transitive versions in
  the same window.
- **Keep the `overrides` block.** It patches vulnerable transitive
  dependencies. Prefer a package already in `package.json` over adding one.

## UI: use the Column UI kit

Every screen must look like it belongs on dashboard.column.com. The style guide
is the vendored Column UI kit in this repo, not your own taste or stock shadcn:

- **Build from `components/ui/`.** Buttons, inputs, forms (`field`), selects,
  tables (`data-table`, `table`), cards, badges, tabs, dialogs, sheets, charts
  (`chart`), empty states (`empty`), skeletons, and toasts (`sonner`) all exist
  there. Check it before writing any UI element. If something is missing,
  compose it from kit components.
- **Use other libraries only for what the kit lacks.** A focused library is
  fine for maps, code editors, rich text, diagrams, and the like; style its
  surroundings with the tokens below. Never add a general-purpose component
  library or design system (MUI, Chakra, Mantine, Ant, Bootstrap) in place of
  kit components.
- **Never overwrite or restyle files in `components/ui/`**, including with
  `shadcn add --overwrite`. They're synced from the kit.
- **Use the design tokens in `app/globals.css`.** Prefer semantic classes
  (`bg-background`, `text-foreground`, `text-muted-foreground`, `bg-primary`,
  `text-destructive`, `text-success`, `border-border`, `bg-muted`) and the
  Column palette scales (`gray-*`, `blue-*`, …) only when no semantic token
  fits. Chart series use `var(--color-chart-1)` through `--color-chart-5`. Never
  hardcode hex, rgb, or oklch colors, and don't change fonts, radii, or the
  palette.
- **Navigate with the vertical sidebar.** Multi-page apps use the template's
  `components/sidebar.tsx`; add routes there. Never add a horizontal top nav,
  which clashes with the platform navbar. Single-page apps can drop the
  sidebar. Keep the Inter font set in `app/layout.tsx`.
- **Icons come from `lucide-react`.**
- **Copy patterns from the starter.** `app/components/page.tsx` shows the kit's
  common components in use, and `app/page.tsx` shows a dashboard page.
- **Keep it low-noise.** White surfaces, gray borders, blue for the primary
  action, color only where it carries meaning (status, errors, chart series).
  No gradients, decorative shadows, or emoji in the UI.

For a finished app built on the kit, see the internalapps home dashboard:
https://internalapps.column.com/home (https://internalapps-sandbox.column.com/home
in sandbox). Before you finish a UI change, compare it with that dashboard and
the starter pages.
