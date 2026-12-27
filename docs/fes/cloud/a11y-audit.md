# Accessibility audit (partial)

Dec 27, 2026. Slug a11y, thread FESA-39. Scope: `apps/v2`, for people who use a keyboard, a screen reader or low vision, in light and dark mode.

**Status: stopped early, no fixes made.** These 11 findings come from reading the code and computing contrast from the colour tokens. None has been reproduced in a browser. Most of the app is still unaudited (see the end).

Severity: S1 blocks a core task, S2 makes it hard or hides an error or result, S3 has an easy way round, S4 is polish. Paths are relative to `apps/v2`.

| ID | Sev | WCAG | Problem | Where |
|---|---|---|---|---|
| A11Y-1 | S2 | 4.1.3 | Sign-in and sign-up errors are not announced | `components/auth/bits.tsx:195` |
| A11Y-2 | S2 | 3.3.2, 4.1.2 | Sign-in fields have no label; code fields are named "123456" | `components/auth/fields.tsx:14,53,94` |
| A11Y-3 | S2 | 2.1.1, 4.1.2, 2.4.7 | The question form breaks radio button rules and hides text focus | `components/question-form.tsx:226-293,384-388` |
| A11Y-4 | S2 | 1.4.11, 2.4.7 | The default focus outline is half strength | `app/globals.css:1074` |
| A11Y-5 | S2 | 4.1.3, 2.2.1 | Toasts are silent, and Undo lasts 5 seconds | `components/toaster.tsx`, `lib/toasts.ts:18` |
| A11Y-6 | S3 | 1.4.3 | Main button text is 4.26:1 in light mode | `--primary` in `app/globals.css` |
| A11Y-7 | S3 | 1.4.3 | Faded secondary text falls below 4.5:1 | 23 places |
| A11Y-8 | S3 | 1.4.11 | Field borders and switches that are off are nearly invisible | `components/ui/input.tsx:11`, `components/toggle-switch.tsx` |
| A11Y-9 | S3 | 2.4.1, 2.4.3 | No skip link, and focus stays put when the page changes | `lib/view.tsx`, `components/app-shell.tsx` |
| A11Y-10 | S4 | 4.1.3 | The access check's loading state is silent | `components/team/access-gate.tsx:28` |
| A11Y-11 | S4 | 2.3.3 | Most motion library animations ignore the reduced motion setting | no `MotionConfig` in the app |

## Findings

### A11Y-1 Sign-in and sign-up errors are not announced
- What happens: a screen reader user submits a wrong password and hears nothing.
- Reproduce: open the sign-in dialog, submit a wrong password with a screen reader on.
- Evidence: `ErrorNote` has no `role` or `aria-live`, and neither does anything else in `components/auth`. It is used in six places.
- Fix: in `ErrorNote`, wrap `AnimatePresence` in `<div role="alert">`, so the region exists before the text arrives.
- Test: render `ErrorNote` with `message={null}` and expect the alert wrapper.

### A11Y-2 Sign-in fields have no label
- What happens: the placeholder is the only name, and it disappears on typing. The code fields' placeholder is `123456`, so that is what a screen reader reads as the field's name.
- Reproduce: `sign-in-panel.tsx:218,226,262,300,323,329` and `sign-up-panel.tsx:170,178,213`.
- Fix: give `IconField`, `PasswordField` and `CodeField` a required `label` prop, shown as a visible label. `aria-label` alone would fix the name but not the disappearing hint.
- Test: render each field and expect a label tied to the input.

### A11Y-3 The question form breaks radio button rules
- What happens: every radio is its own Tab stop and arrow keys do nothing. The "Something else" text box sits inside an element with `role="radio"`, whose contents assistive tech may flatten, so the box can go missing. Neither text box has a label. Focus on the text answer only changes a border from 6% to 10% ink in light mode.
- Reproduce: in a signed-in chat where the assistant asks a question, Tab through the options, then press the arrow keys. `/debug` does not mount this form.
- Fix: real radio inputs or Base UI's RadioGroup, the "Something else" box as a sibling of its option, labels on both boxes, and the app's `focus-visible:ring-2 ring-ring`.
- Test: assert no input inside `role="radio"`; browser check for arrow keys.

### A11Y-4 The default focus outline is half strength
- What happens: controls with no focus style of their own fall back to `outline-ring/50`. `toggle-switch.tsx`, `squish-button.tsx` and `sidebar-row.tsx` are examples.
- Evidence: 50% ring is 1.92 to 1.98:1 in light and 2.41 to 2.59:1 in dark, and 3:1 is needed. The built CSS does emit the 50% colour for current browsers. Full strength gives 4.05 to 4.42:1 and 5.48 to 6.61:1.
- Fix: `outline-ring` instead of `outline-ring/50`.
- Check in a browser first: Chrome draws `outline-style: auto` its own way and may add contrast.

### A11Y-5 Toasts are silent, and Undo lasts 5 seconds
- What happens: "Something went wrong", copy failures and delete with Undo are never announced. A delete commits after 5 seconds, which is short for reaching Undo by keyboard.
- Fix: `role="status"` on the `Toaster` container, which is always mounted. Pause the timer while the toast has hover or focus, and consider a longer window.
- Test: render `Toaster` with no toasts and expect the status region.

### A11Y-6 Main button text is 4.26:1 in light mode
- Evidence: `#f7f7f4` on `#1a8656` is 4.26:1; hover (`#1f9461`) is 3.58:1. `SquishButton` adds a white glaze that lowers it further. Dark mode passes at 6.85:1.
- Fix: `#177a4f`, already the brand's green text colour, gives 4.97:1. The hover tone needs a darker value too, and `lib/accent.ts` mirrors the swatch.

### A11Y-7 Faded secondary text falls below 4.5:1
- Evidence: `text-muted-foreground` passes at full strength (4.59:1 or better in light, 6.04:1 in dark). At `/70` it is 2.67 to 2.80:1 in light and 3.74 to 4.23:1 in dark, and `/60` is lower. Error text (`#cf2d56`) on the sidebar and card tone is 4.46:1, just short.
- Reproduce: `rg -n 'text-muted-foreground/(40|50|55|60|70)' app components -g '*.tsx'`. The 23 hits include form hints such as `agent-form.tsx:51`, `form-bits.tsx:26` and `step-modal.tsx:235`, plus some icons and a debug screen that may not need a change.
- Fix: drop the suffix wherever the text carries information.

### A11Y-8 Field borders and switches that are off are nearly invisible
- Evidence: field borders are about 1.2:1 in both themes. The off switch track is 1.41:1 in light and about 1.9:1 in dark. 3:1 is needed.
- Fix: a stronger border token for fields and a darker off track. This changes the look, so compare screenshots.

### A11Y-9 No skip link, and focus stays put when the page changes
- What happens: `lib/view.tsx` changes pages with `pushState`. The tab title updates, but focus does not move and nothing is announced.
- Fix: a skip link in `ShellFrame`, and focus on the new page's heading after navigation.

### A11Y-10 The access check's loading state is silent
- Evidence: `aria-label="Loading"` is on a plain `div`, which screen readers generally ignore.
- Fix: `role="status"` with visually hidden text.

### A11Y-11 Most motion library animations ignore the reduced motion setting
- Evidence: some CSS rules and a few components check the setting themselves. There is no `MotionConfig` or `useReducedMotion`, so toasts and the sign-in steps, for example, still slide.
- Fix: `<MotionConfig reducedMotion="user">` in `app/providers.tsx`.

## Not audited yet
- Any signed-in screen in a browser: chat, search, settings, orders, requests, team, agents, integrations.
- Streaming replies, artifacts and the editor, charts, the results map, public and marketing pages.
- The nine optional accent colours and the canvas tints, Windows High Contrast, 400% zoom, target sizes.

## Next step
Reproduce A11Y-1 to A11Y-5 in a browser, fix them in small PRs by area, then audit the rest.
