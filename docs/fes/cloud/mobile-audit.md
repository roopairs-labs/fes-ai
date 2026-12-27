# Phones and tablets: what people couldn't do or read

Checked Dec 27, 2026, on `fes/cloud-integration` at 86371b20, which is Release 32.

**What was checked.** Every page behind sign-in, plus sign-in, sign-up, invites, Request access and shared chats: 123 screens, with a made-up team. Each was opened 375, 768 and 1024 wide, in Chromium and in WebKit (Safari's engine), light and dark, with touch on. A script looked for things that were cut off, covered, hard to tap or broken in the middle of a word, and then the pictures were looked at by eye.

**How it is ranked.** First what stops someone, then what they can't read, then what is only awkward. Everything on the list shows in both browsers. Matters of taste are left out.

"Phone" is 375 wide. "Upright tablet" is 768 wide, where the sidebar leaves the page about 450px. Paths start at `apps/v2/`.

## The list

| # | What goes wrong | Where, and how to see it | Fix |
|---|---|---|---|
| 1 | **An old chat opens on a file instead of its messages.** A page made in the chat opened by itself on every visit and covered the whole conversation. So did a document from a reply that broke off | Phone. Have a chat make a web page, then reload. `components/thread/artifacts/html-card.tsx`, `document-card.tsx` | fes-ai#393 by FESA-61 keeps pages closed, and fes-ai#401 keeps documents closed. A file opens by itself only while it's being written |
| 2 | **Next to an open file, the chat is one letter wide.** Messages can't be read and the message box can't be used. A map or a company's profile does the same | Upright tablet. Open any file in a chat. `components/thread/artifacts/artifact-shell.tsx` | fes-ai#398 by FESA-16. The file covers the chat when there's no room for both |
| 3 | **Integrations spells app names one letter per line,** together with "Sign-in not finished". Other names break in the middle | Upright tablet. Start connecting an app and come back. `components/integrations/card-group.tsx`, `more-apps.tsx` | With this page. Two columns only when each card gets 320px |
| 4 | **Names and emails on Team break every ten characters** | Upright tablet. `components/team/person-row.tsx` | With this page. A row stacks when its list is narrow, not when the window is |
| 5 | **"Copy and edit" on Agents runs out of its card** and under the next one | Upright tablet. `components/agents/agents-view.tsx` | With this page. Two columns only when each card gets 288px |
| 6 | **The words in a wide diagram are 4px tall,** and 6px on an upright tablet | Phone and upright tablet. Ask for a flowchart with four steps in a row. `components/thread/mermaid-diagram.tsx` | With this page. In a narrow chat it shrinks to 70% at most, then scrolls sideways |
| 7 | **Formulas in chat are drawn on top of themselves** | Every size. Ask for any formula | fes-ai#361 by FESA-18, live since Release 38 |
| 8 | **A long email hides the word "Email" on Account** and runs off the screen | Phone. `components/settings/account-section.tsx` | With this page. It wraps |
| 9 | **Words in a document's table break in the middle,** as in "temper-ature" | Phone, and next to the chat on a tablet. A table with four or more columns. `app/globals.css` | With this page. A column gets at least 104px, and a wide table scrolls sideways |
| 10 | **Search shows a folder's name and not the chat's** | Phone. A chat in a folder with a long name. `components/search-modal.tsx` | With this page. The folder gets 40% of the row at most |
| 11 | **An agent with a long name makes the page wider than the screen,** so it slides sideways | Phone. `components/agents/agents-view.tsx` | With this page, by the same line as 5 |
| 12 | **A thumb easily misses some controls.** Chat and folder menus, switches, a company's phone number, "Directions" and "All locations" took taps in a strip 16 to 26px tall. Just beside a chat's menu, the chat opened instead | Phone and tablet. `components/thread-row.tsx`, `folder-section.tsx`, `toggle-switch.tsx`, `components/thread/fes/` | fes-ai#419. They take taps in a bigger area and look the same |
| 13 | **The whole screen sits 8px too far to the left** after the first answer, and stays there | Phone. `components/app-shell.tsx` | fes-ai#401 |
| 14 | **A ring chart's total is cut off in the corner of its card,** and the side axis's title covers a number | Phone and upright tablet. Any chart in a chat | fes-ai#346 by FESA-61, live since Release 36 |
| 15 | **A bar chart leaves out most of the names under its bars** when they are long | Phone. Eight kitchens, of which two were named | Open. FESA-61 has it next |
| 16 | **Usage cuts a model's name to "Claude …"** | Phone, for someone who uses their own key. `components/settings/usage/usage-table.tsx` | Open. FESA-40 has the exact change |

## Smaller things, left as they are

- **Links under 24px with room around them.** "Forgot password?" is 16px tall, a store's link on an order 20px, the company names under a brand 20px and 28px apart, and the two buttons on a diagram 22px. 24px is the least that WCAG 2.2 asks for, unless there is room around them. Most other buttons are 28px.
- **The section chips in Settings lose their top line on a phone.** It is only looks. FESA-64 has the change. `components/settings/section-strip.tsx`
- **Two columns of ready-made skills on an upright tablet** leave about 110px for a name, so a long one would end in "…". This is worked out from the code, because the made-up team had none. `components/integrations/store-grid.tsx`

## What couldn't be judged here

- **Typing with a real keyboard on the screen.** It was imitated, 291px tall. The message box, search, renaming a chat, a new order and a new agent stay above it. Three fields end up under it: "What's wrong?" in Request service, the note on a service request, and "Anything else?" in Request access. A phone normally scrolls the field you tap into view, which the imitation doesn't do. These three are worth a try on a real phone.
- **"Change status" on a service request, in dark mode.** It is white on white in WebKit on Linux. Safari draws that menu its own way, so it may be fine there. `components/requests/requests-parts.tsx`
- **Safari itself, a real phone and a real tablet.**
