# Design

How ironbank looks, feels and reads, and how to build screens that fit. Product and technical decisions are in `prompt_enhancement.md` → `## Decisions`; decisions made while building are in `build.md`.

## Where the design system lives

| Part | Where | What it holds |
|---|---|---|
| Guidelines | This file | The rules and the reasons: feel, colour, layout, components, patterns, writing, accessibility |
| Tokens | `client/src/ui/tokens.css` | Every colour, font and radius, light and dark. Nothing else in the app writes a colour value |
| Components | `client/src/ui/base.css`, `client/src/ui/elements.ts` | Plain CSS on native elements, plus `<ib-icon>` and `<ib-illustration>` |
| Colour names | `client/src/ui/colours.ts` | The names people see for the accents and group colours |
| Assets | `client/assets/`, and npm `lucide-static` | Fonts and icons (each with their licences), illustrations, and the paper and ink textures. The icons are Lucide's, but the marigold |
| Gallery | `client/gallery.html`; run `bin/gallery` and open http://localhost:8001/gallery/ | Every component in every state, in both themes and all twelve accents, with the HTML to make it |
| Mock-ups | `design/mockups/index.html`; open the file in a browser | Every screen agreed so far, including screens not built yet, and any awaiting a yes (marked so). Once a screen is built, the app and the gallery are the reference |

**Changing the design:**
- **A colour, radius or font:** change `tokens.css`, and the rule here if the reason changes. `client/test/tokens.test.ts` checks every accent and group colour stays complete.
- **A new component:**
  - its CSS in `base.css`;
  - an example in the gallery, in each state;
  - an entry under Components below.
- **A new screen:** mock it up first, from these components, and agree it before building it.
- **The app's Content Security Policy** allows no inline styles, inline scripts or `data:` URLs. So:
  - styles go in CSS files, never in a `style=""` attribute;
  - textures and images are files;
  - a value that changes at run time (a bar's width) is set through `element.style`.

  The gallery's end-to-end test (`client/e2e/gallery.spec.ts`) fails on any violation.

## Feel

- Calm and plain, with lots of space. Fewer rows per screen, never dense.
- Not a boring finance app: bright colours that pop, friendly rounded shapes, and illustrations.
- A paper diary, lightly: paper with grain, and faint ruling and margin lines in a few places, not everywhere.
- Keyboard-first on a laptop; thumb-first on a phone.

## Typography

| Role | Font | Notes |
|---|---|---|
| Headings | Delius | Handwritten. One weight (regular); never faux-bolded |
| Text | Mona Sans | Variable weight |
| Amounts and codes | Monaspace Radon | Every amount, everywhere: tabular figures, right-aligned in lists. Also recovery codes, pairing codes and fingerprints |

- All three are under the SIL Open Font License and ship with the app (no font CDN), so they work offline. Sources, versions and checksums are in `client/assets/fonts/README.md`.
- Mona Sans and Monaspace reserve their names. They're shipped as the projects' own web font files, unmodified; a subset or any other change would have to be renamed.
- The handwritten font is for screen titles, day headings in lists ("Today, 7 Dec"), section headings in Settings and empty-state headlines. Group names, labels and buttons use Mona Sans.
- Sentence case everywhere. No all-caps labels.
- **Other scripts** come from the device's own fonts. Delius and Mona Sans are Latin only, and Delius also lacks ₹ and most accented letters, so a Hindi name or a "Ł" shows in the phone's or laptop's font. Names and notes take any script.

## Colour

All values are in `tokens.css`; the gallery shows them as swatches.

### Light or dark

- Follows the device by default, and switches live when the device does.
- The user can override it with System, Light or Dark in Settings → Appearance (`data-theme` on `<html>`).
- Each token holds both values in `light-dark()`, so there's one list, not two.

### Base

- **Paper** is the app's background, with a fine grain (about 9% in light, 7% in dark). **Sheet** is a panel raised on the paper. **Soft** is a quiet fill for chips and bar tracks.
- **Ink** is text, and **ink-2** secondary text. **Line** is a border; **rule** is the faint blue diary ruling; **margin** is the red diary margin line.
- **Good** is green, for money in and checks that pass. **Over** is red, for overspending and anything that needs attention.
- **Dark mode** is a warm near-black, like dark kraft paper, with warm white text. Panels get a faint warm edge there, since shadows don't show.

### Accent: the user's choice

Twelve colours, all as bright and saturated as marigold: Chilli, Saffron, **Marigold** (the default), Turmeric, Lime, Parrot, Mint, Peacock, Indigo, Jamun, Bougainvillea and Rani pink. The accent is used for buttons, links, the selected tab and highlights.

Each accent also has:
- **A text shade** for links and accent-coloured text on light paper, deep enough for AA contrast. In dark mode the accent itself is used.
- **A soft tint** for chips, highlight panels and the selected row.
- **Dark text on accent buttons**, since every accent is bright.
- **A partner** (`--acc-pair`) for a chart's second line: a colour at middling lightness, as far from the text shade as the colour checks allow, in light and in dark.

### Group colours

Each budget group has a colour. It shows on the group's entry icons, its marker and its progress bars, and it stays the same whatever the accent.

- **New groups start neutral.**
- **Users choose** a colour when they create or edit a group, from neutral plus 24.
- **How the 24 were made:**
  - They're spaced evenly around the colour wheel (every 15°) at the same perceived lightness and vividness, so none outshines the others and all of them sit with every accent.
  - Each has a strong shade for icons and bars, and a soft tint behind them.
  - Every strong shade has at least 3:1 contrast against both the paper and its own tint, in both themes, as icons and bars need.
- **In code:** the class `g-<name>` (such as `g-violet`) sets `--g` and `--g-bg` for everything inside it.

**Examples:** the mock-ups use Red for Food, Cobalt for Home, Green for Getting around, Amber for Bills and Violet for Long-term.

**Coin yellow** is for illustrations and the coin sticker only, not for groups.

## Diary touches

Faint, and only in these places:
- **Margin line** (`.margin`): a thin red line down the left of list screens (phone) and in the gutter between the sidebar and the content (laptop).
  - It runs only beside content, never under the top bar or through a button or text.
  - Centred screens (Add spend, sign-in, empty states) have none.
- **Ruling:** faint blue lines between rows in lists (`.list`), between heads in a budget group, and between the Books totals.
- **Ruled note** (`.ruled`): the note field in Add spend is written on ruled lines.

## Stamps and stickers

Two kinds, with different jobs.

**Rubber stamps mark a status that's settled or official:**
- **Style:** Delius in a double border, rotated a few degrees, with a worn-ink texture.
- **Colour:** green for good news, red for a warning.
- **Examples:**
  - "Balanced", with the date, on a reconcile that agrees, and on Books when every account matches its statement;
  - "Settled" on a paid-up debt between members;
  - a smaller red "Over" beside an overspent head;
  - a red "Can't verify" on a workspace whose changes don't check out.

**Stickers celebrate small wins:**
- **Style:** a die-cut look, with a white border (warm white in dark mode), a lifted shadow and a slight tilt. Some have a small line icon (a marigold flower, a star) above a few handwritten words.
- **Colour:** the accent, a group tint, or coin yellow.
- **Examples:**
  - "On track" by the Log title;
  - "3 months under on eating out";
  - "Quarter there" on the corner of a long-term group;
  - "Fresh page!" on an empty state.

**Placement:** neither may cover text or a button. A stamp can sit on a panel's edge; a sticker can overlap an illustration. In the app, a sticker sits in the line beside what earned it (a title, a budget head's name, an account's name), tilted, and is smaller on a narrow screen rather than left out.

**Rules:**
- The set of stickers is fixed.
- Users can switch stickers off in Settings. The setting belongs to the user, so it applies on all their devices. Stamps stay, because they carry status.
- No sticker on an error, a warning or a sign-in screen.
- **Motion:** it presses on with a short tilt the first time a device shows it in a place that month; none with reduced motion.
- **Screen readers** read it once, as text ("Sticker: On track"); it never moves focus.

**The set.** Stickers only ever celebrate; nothing is awarded for spending, and nothing scolds:

| Sticker | Earned when |
|---|---|
| On track | Spending so far this period is at or below the expected pace (allocated × days gone ÷ days in the period) |
| Came in under | A head ends a period with money left |
| *N* months under | A head ends 3, 6 or 12 periods in a row with money left |
| Quarter / halfway / three-quarters there | A long-term head reaches 25%, 50% or 75% of its target |
| Goal reached | A long-term head reaches its target |
| All square | Every debt between members in a workspace is settled |
| Loan paid off | The last EMI of a loan is posted |
| Fresh page! | A new workspace, or the first day of a new period |
| First entry | The first spend in a new workspace |
| Backed up | The user makes an export after the monthly reminder |

- A sticker appears where it was earned, such as the head, the Log or Books, and stays until the period ends. Each is worked out from what's recorded, never stored, so deleting what earned one takes it away.
- **Where each goes:** On track, or First entry the month a workspace's first spend comes, by the Log's title; First entry also on that spend's row; Came in under, *N* months under and a target's marks beside the head's name in Budget; Fresh page! by Budget's month on its first day, and on a new workspace's empty Log; Loan paid off on the loan's page and its row in Books.

## Shapes and depth

- Buttons and chips are pills (fully rounded).
- Radii by size: panels 20px, form groups 18px, notices and split cards 16px, entry icons 14px.
- Panels are sheets on paper: a soft shadow in light, plus a faint warm edge in dark.
- Entry icons are line icons in a rounded square, tinted with their group colour.

## Layout

**Phone:**
- **Top bar:** the workspace switcher (avatar and name) and an encryption and sync indicator.
- **Bottom tabs:** Log, Budget, Books, More.
- **Add spend:** a floating pill above the tabs, which opens a full-height sheet.

**Laptop:**
- **Sidebar:** the workspace switcher, then the screens with their number keys, then Settings and the encryption and sync status at the bottom.
- **Content:** one calm column, about 640px wide.

**Signed out or locked** (landing page, sign-up, sign-in, unlocking): no tabs or sidebar; one centred column under the wordmark.

**Where it switches:** the phone layout up to 900px wide, the laptop's sidebar from there; sheets become dialogs from 600px. The frame's CSS is `client/src/ui/layout.css`.

## Components

The gallery shows each in every state, with its HTML.

| Component | How | Use for | Not for |
|---|---|---|---|
| Pill button | `button.pill`, `.quiet`, `.danger`, `.wide` | One main action per screen (`.pill`); the other choices (`.quiet`) | Red (`.danger`) is for one irreversible action only, such as reporting a device lost |
| Link button | `button.link`, `.danger` | Small actions in a row or a field: Show, Change, View | The main action |
| Form group | `.group` holding `.field` (label and input) and `.kv` (label and value) rows | Every form and settings list | Lone inputs on paper |
| Password strength | `.meter` (four segments) and `.strength` (one line) | New passwords, scored by zxcvbn-ts on the device | Passwords being typed to sign in |
| Tick box, choice, segments | `label.check`, `label.choice`, `.seg`: a native input, drawn by the `<i>` after it | Confirming, picking one of a few (roles), switching a view | Long lists |
| Import's check | `.list` of `button.item` rows, each opening a `.row-edit` below it with its kind, budget head and "Keep this row" | Many rows to look over before saving, each changeable | A list that's only read (use `.item` rows) |
| Choosing a file | `label.pill.file` holding a hidden `input type=file`; `.off` while it can't be used | Import's "Choose a file" | Anything that isn't a file |
| Switch | `label.field.switch`: a native checkbox with `role="switch"`, drawn by the `<i>` after it | A setting that shows or hides part of a form: "Paid back in EMIs" | Agreeing to something (use a tick box) |
| Unit picker | `select.unit` beside a number, in a field's `.line` | The unit of the number before it: a rate's period, how often, a tenure | Choosing between things (use chips) |
| Swatches | `.swatches` of `label.sw`; `.groups` for group colours | The accent and group colour pickers | Anything that isn't a colour |
| Code card | `.code`; `.c3` for pairing codes, `.fp` for fingerprints | Recovery codes (groups numbered), pairing codes, fingerprints | Amounts |
| Code input | `input.code-in`, `.long` | Typing a code or a group of one | Ordinary text |
| QR tile | `.qr`: always light, so cameras read it in dark mode too. Joins the gallery with the screens, when `uqr` draws the code | The pairing link on a device waiting for approval | Decoration |
| Notice | `.notice` with a dot: red for something to act on, `.info` (accent) for news or a task, `.quiet` (grey) for a fact this role can't act on | One line of status, with at most one action | Errors that stop a whole screen (use a panel and a stamp) |
| Waiting line | `.wait` | Something that will happen elsewhere: an approval, being let in | Loading (the top bar says "Checking for changes") |
| PIN pad | `.pin` (six dots) and `.keys` (a number pad of round buttons) | The app lock: choosing and entering a PIN | Any other number entry |
| Stamp | `.stamp`, `.warn`, `.over`; `.corner` on a panel's edge | A settled or official status | Decoration |
| Sticker | `.sticker`, `.round`, `.acc`, `.coin`, `.tint` | The fixed set of small wins | Anything else |
| List rows | `.list` of `.item` (people, devices), `.entry` (spends), `.ws` (workspaces) | Lists, with faint ruling between rows | Tables of numbers |
| Account rows | `.list` of `a.entry` with `.ico.neutral`, under a currency (`.day`) and `.sub-h` (Held, Owed); `.list.faded` for closed ones | Books | Entries (use `.entry` with a group colour) |
| Totals | `.totals` | A currency's held and owed totals in Books | One amount (use `.big-amt`) |
| Books' sum | `.panel.sum` with `.eq` (`.total` on the last row); `.ok-line` above it, `.over` in red; the green line's panel carries a `.stamp` | Budget heads plus "Not yet given to a budget head" against the accounts, per currency; and the income check under the Budget's month line, without a stamp | Held and owed (use `.totals`) |
| Budget groups | `section.grp` with a group colour class (`.g-green`), its name in an `h2` with Edit; `.dot` for a group's colour beside its name elsewhere | Budget, and picking a group | Accounts |
| Budget head rows | `a.bhead` with `.what`, `.amt` (`.over`), `.kind`, and a `.bar-m` whose `<i>` width is set through `element.style` (`.full` when over); a `.stamp.over` on a laptop when it's over. Words only a laptop has room for go in `.lap`, and a phone's own in `.ph`: "left of ₹8,000.00" over "Monthly" on a laptop, "left" over "of ₹8,000.00" on a phone | Budget | Entries |
| Month line | `.sum-line` under the Budget's title: what's left of the monthly heads per currency, with `.amt`, and "Day 16 of 31" | The month so far | A head's own figure |
| A target's question | `.panel.asking`, in place of the screen, with `.list.kinds` of the choices and the "Signed in as" line; the side links and tabs go, the switcher stays | An earner answering a target reached or past its month | Anything that can wait (use a notice) |
| Shares | `.split`, one box per member with their part and `.amt` | A budget head's month, by member | Amounts that aren't split |
| Your Home head's row | `a.bhead` with `.what`, `.amt` and `.kind`, and no bar: "₹2,760.00 to hand over", "₹500.00 more than your share" in plain ink, or "All handed over", over "Your 60%" | Your share of a household, in your own Budget's "Households" group | Budget heads with a month's amount |
| Members' lines | `.group` of `.kv.member`: the member, their share under it in `.meta` ("60%, of ₹38,100.00", or what's carried from before), and what they've handed over; a summary `.help` under it | Home's check: "Handed to Home this month" | Amounts that aren't a member's |
| Money to move | `.group` of `.kv.to-move`: the head, with the amount and the account it goes into in `.meta`, and a quiet pill that stays on one line; one `.link` under the group to put the list off | "Long-term money to move" on the Budget | A list nobody acts on row by row |
| Held in | `.group` of `.kv` rows, one per account and what it holds, then a `.total` row; one `.help` line under it, `.help.over` in red when accounts hold more than it's saved | A long-term head's page | Balances that aren't for one head |
| An EMI not recorded | `.notice.info`, one per EMI, oldest first, with a Record it `.link` that fills that EMI in | A loan's page, from the day after an EMI is due | A notification: nothing is assumed paid, and nothing is sent |
| An EMI's split | One `.small-note` under the form's fields: what lowers what's owed and what's interest, then a Change split `.link` that opens two amount fields, the amount at the top then their sum | Recording an EMI | A split asked every time |
| The ratio question | `.panel.asking`, in place of the screen like a target's question, with a `.group` of each member's percentage, "Until then, …" and "Save from January" | An earner setting the shares after someone joins or leaves | Setting the first ratio (use the sheet) |
| Picking | `button.field` for a field that opens a list; `.pick` rows; `.chips .chip` for a chip that opens more | A group or a budget head | A few fixed choices (use chips) |
| Big amount | `.big-amt`, with `.big-sub` for a word after it ("left") | An account's balance on its page | Rows |
| Back link | `a.back`, with the back icon | A page under a tab, back to the tab's screen | The tabs themselves |
| Foot links | `.foot-links` of `button.link` | A page's quieter actions at its foot: Edit, Close, Delete | The main action |
| Member's account rows | `.list` of `a.entry` with a `.face` (`.me` for yours) and a dimmed dash for the amount, under `.sub-h` "Members' accounts Home can use"; stopped ones under Closed | A member's account in a household's Books, which has no balance there | The household's own accounts |
| Label over value | `.group` of `.kvb` (`b` then `span`) | What a sheet explains in a few labelled lines: what Home sees, where a copy came from | Editable fields (use `.field`) |
| Read-only form | `fieldset.bare` around a form's fields, `disabled` | An entry that can't change any more, opened to read | Hiding a form |
| Add | `.pill.fab` above the tabs on a phone; `.pill.add` in the heading row on a laptop | Adding from a list screen | More than one per screen |
| Chips | `.chips` of `label` > native radio + `span` | Picking one of a few, as pills: an account's type | Long lists (use search) |
| Search | `label.search` (icon and input); matches in `<mark>`, underlined in the accent | Finding one of many: a currency, and the Log | Picking from a few (use chips) |
| Add list | `.list.kinds` of `button.item`, each with `.ico.neutral`, its name and a one-line `.meta` | Add: every kind the role may add, the account itself last | Actions on one thing (use foot links) |
| Entry amount | `label.amount-field` with `.cur` and `input.amt-big`, in Monaspace | The first field of a transfer or income | Amounts in a list (use `.amt`) |
| Log rows | `.item.log-row` (a `button` when it opens an entry): `.face`, the entry, then what happened and who, and `.amt`; `.nd` for what's new, `.gone-amt` for a deleted entry's amount, `.tag` for a username | The Log | Lists of things that aren't changes (use `.list`) |
| Filters | `.findbar`: the search, then `select.fchip`s (kind, account, person) | Narrowing the Log | Choosing a value in a form (use a field) |
| Reconcile summary | `.rec-sum`: what the bank says (a date and an amount), the base plus what's ticked, and Apart (`.amt.over` until it's zero) | The top of a reconcile | Totals in Books (use `.totals`) |
| Likely cause | `.cause`, in the accent tint, with one `button.link` action | One cause or note that needs a look: a reconcile's likely cause, an account's correction | Errors (use `.error`) |
| Tick rows | `label.check.tickrow` (native checkbox, the entry and its date, and `.amt`); `.muted` after the statement | Ticking entries off a statement | Settings (use `.check`) |
| Balanced | `.balanced` with a `.stamp` and `.eq` rows | When a reconcile's two figures agree | Other confirmations |
| Accent status | `.next-t` | "Changed since it balanced", in an account's line | Errors or warnings |
| Face and avatar | `.face` (a person, round), `.face.device`, `.avatar` (a workspace, rounded square) | Who or what a row is about | |
| Tag | `.tag` | A small fact about a row: "You", "Username", "This one" | Status (use the row's text colour) |
| Panel | `.panel`; `.matched` for an accent highlight | A block that stands out on the paper | Every block |
| Sheet and dialog | native `<dialog>`, opened with `showModal()` | A focused task over the current screen: a bottom sheet on a phone, a centred dialog on a laptop | Whole flows (use a screen) |
| Icon | `<ib-icon name="…">` | Lucide's line icons (`client/assets/icons/README.md`), 20 by 20, in the text colour | Illustrations |
| Illustration | `<ib-illustration name="…">` | Empty, waiting and success states | More than one per screen |

## Patterns

- **Forms:** labels above values, inside a group. Help goes under the group, not inside it. The main button sits under the form, full width on a phone.
- **Sensitive actions** (viewing the recovery code, changing a role, signing a device out): a "Confirm it's you" sheet asks for the password or a passkey first, then doesn't ask again for 5 minutes.
- **Something that can't be undone:** say what happens, including what isn't affected, before the red button.
- **Errors:** say what went wrong and what to do, in the interface's voice. No apologies. When the problem is the server's, say so and offer the details to pass on.
- **Waiting on someone else:** say who has to do what, and that it's fine to close the app.
- **A workspace that's off** (can't be verified, needs a newer app, gone from the server): its row says so in the workspace list, and its screen explains. The others carry on.
- **Small notices** at the top of a screen: one or two at a time, newest first.
- **Repeats:** a switch under When on Add; on, it shows Every (a number and a unit), the month's last day when the date is one, On a weekend, and Ask me first, with a line saying it back ("Every month on the 13th, from 13 Jan"). What waits for a yes is a card at the top of the Log, on the accent's soft colour, with Confirm and Skip.
- **Between members:** on a household's Books, one line per pair and currency on the accent's soft colour ("You owe Partner ₹1,250.00", with Settle up), then its debts and settlings as Log rows, oldest first; a settled debt carries a small Settled stamp. A pair at zero says it's square on a neutral line.
- **History:** a record's changes on a screen of their own, oldest first, as Log rows: what changed ("Amount ₹340.00 → ₹430.00"), then who and when. Opened by "History" beside who added it, or from a delete's row in the Log. A deleted record's history ends with what Restore brings back, then Restore.

## Keyboard

- `⌘K` (or `Ctrl K`) opens the command palette, anywhere once unlocked, in fields too, but not over a sheet; so do the sidebar's Search row and, on a phone, the search button at the top. It finds actions ("Add spend to Groceries"), places ("Groceries budget head"), views and saved views, and searches the Log for what's typed. Matches are underlined in the accent. Before typing, recent choices show, kept by ID only.
- `N` adds a spend, `P` plans the next period, `I` invites someone (on Members), and `1` to `4` switch screens. Until spends arrive, `N` on Log and Books opens the Add list.
- `/` searches the Log.
- In the palette and dialogs: `↑` `↓` to choose, `Enter` to run, `Esc` to close.
- Every action with a key shows it next to its button or menu item.

## Charts

Starting with a loan's burndown. Drawn as SVG, with no chart library.
- **Lines:** what really happened is solid in the accent's text shade; a plan is dashed in its partner. Grid lines are faint.
- **A chart's colour:** twelve plain dots under the chart, like the accent picker, pick one of the accents for that chart; it starts on yours. Kept on the device, for each loan (agreed 2026-12-14). The picked accent is set on the chart's plot and legend (`data-accent`), so its text shade and partner apply there and links keep yours.
- **Saying what it shows:** the sentence above the chart says what the numbers mean ("12 of 60 EMIs due so far. A ₹50,000.00 part-payment in June brings the last EMI to Jul 2030, five months early."), and one line in the card says what the chart can't show yet. A legend, plus one label on the line itself, so colour is never the only cue. Until step 3 records EMIs, nothing says "paid" or "ahead".
- **The numbers:** pointing at the chart, or the arrow keys once it has focus, shows that EMI's numbers in a tooltip drawn in the SVG (the CSP allows no inline styles). "Show the numbers" opens them all as a table (`.numbers`), today's row marked; on a phone its first two columns stay in view.
- **Size:** drawn for the width it opens at, 600 by 220 on a laptop and 340 by 200 on a phone, scaled to fit.
- **Colours** go through the dataviz palette check, in both themes, before a chart ships.

## Illustrations

- **Style:** line art with a 3px ink stroke and round caps, over a soft blob in the accent's tint. Fills come from the group colours and the coin yellow.
- **The set:** the scales (Books: "Your books balance") and the ironbank safe with a ₹ coin (empty and waiting states).
- **Files:** `client/assets/illustrations`. Parts are coloured by class (`blob`, `ink`, `sheet`, `coin`…), styled in `base.css`, so they follow the theme and accent.

## Writing

- **From the user's side, in plain words:** "Every account matches its statement", "Not yet given to a budget head", "Transfer, not spend". Name things by what they do for people, not how they're built: "Signed-in devices", not "sessions".
- **Sentence case,** active voice, no filler.
- **A button says exactly what happens:** "Report lost and replace keys", not "Confirm". An action keeps its name through the flow.
- **The interface's voice, not a person's:** no "we", no apologies. Errors say what happened and what to do next.
- **Say what's unaffected** when something sounds alarming: "What's saved on this phone is as it was before."
- **Numbers:**
  - Amounts always carry their currency symbol. Rupees use Indian digit grouping (`₹1,23,456.78`).
  - Money in is green with a `+`. Overspent amounts are red with a true minus sign (`−₹300.00`).
  - Codes are shown in groups of four.
- **In examples and mock-ups,** people are roles ("You", "Partner") and amounts are placeholders.

## Accessibility

- AA contrast for all text, including accent text (hence the separate text shades).
- Every field has a label, and status messages are announced.
- Tick boxes, choices and swatches are native inputs, hidden but focusable, so keyboards and screen readers work as usual.
- A visible keyboard focus everywhere: an accent outline, around the whole row in a form group.
- Reduced motion is respected.

## Considered and dropped

- **Three stronger directions:** a bank passbook, a red-bound bahi-khata account book, and iron and chalk. Each was too literal, too dense, or had the wrong handwriting.
- **Other handwritten fonts:** Patrick Hand, Kalam, Caveat, Architects Daughter, Playpen Sans, Shantell Sans, Mali and Gaegu.
- **Other amount fonts:** IBM Plex Mono, JetBrains Mono, Fira Mono and Space Mono.
- **Other text font:** Atkinson Hyperlegible.
- **Drawing our own icons:** Lucide's open-licence set has the same line and weight, and covers what's coming (accounts, loans, charts). Only the marigold stays ours.
- **Fonts for other scripts:** Baloo 2 beside Delius, and Anek or Noto Sans beside Mona Sans. The device's own fonts are good enough, and ship nothing.
- **Heavy ruling,** and a margin line that crossed the top bar and buttons. Stamps came back, used sparingly (see Stamps and stickers).
- **Earlier accent sets:** muted accents (not enough pop), and a set of yellows and oranges only (too narrow).
- **The fonts' npm packages:** they're subsets (Radon's had no ₹), and both fonts reserve their names.
- **Storybook or design-token tooling:** large dependency trees for what one gallery page and one CSS file do.
- **Web components with shadow DOM for the basics:** buttons and fields stay native elements styled by one stylesheet, which the CSP allows and every browser handles the same way.
