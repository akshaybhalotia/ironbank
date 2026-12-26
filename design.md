# Design

This file tells how Tallybound looks, feels and reads, and how to build screens that agree with this design. The product and technical decisions are in `prompt_enhancement.md` → `## Decisions`. The decisions that we made during the build are in `build.md`.

## Where the design system lives

| Part | Where | What it holds |
|---|---|---|
| Guidelines | This file | The rules and their causes: feel, color, layout, components, patterns, writing, accessibility |
| Tokens | `client/src/ui/tokens.css` | All the colors, fonts and radii, for light and dark. No other part of the app writes a color value |
| Components | `client/src/ui/base.css`, `client/src/ui/elements.ts` | Plain CSS on native elements, plus `<ib-icon>`, `<ib-illustration>` and `<ib-logo>` |
| Color names | `client/src/ui/colours.ts` | The names of the accents and the group colors that persons see |
| Assets | `client/assets/`, and npm `lucide-static` | Fonts and icons (each with its licenses), illustrations, and the paper and ink textures. All the icons are from Lucide, but not the marigold |
| Gallery | `client/gallery.html`. Run `bin/gallery` and open http://localhost:8001/gallery/ | All the components in all their states, in the two themes and all twelve accents, with the HTML for each |
| Mock-ups | `design/mockups/index.html`. Open the file in a browser | All the screens that have agreement up to this time. This includes screens that are not built at this time. Also the screens that wait for a yes (with a mark that tells this). After a screen is built, the app and the gallery are the reference |

**Changing the design:**
- **A color, radius or font:** change `tokens.css`. If the cause changes, also change the rule here. `client/test/tokens.test.ts` makes sure that each accent and group color stays complete.
- **A new component:**
  - Its CSS, in `base.css`
  - An example in the gallery, in each state
  - An entry under Components below.
- **A new screen:** make a mock-up of it first, from these components. Get agreement for it before you build it.
- **The app's Content Security Policy** does not permit inline styles, inline scripts or `data:` URLs. Thus:
  - Styles are in CSS files, and not at any time in a `style=""` attribute.
  - Textures and images are files.
  - The code sets a value that changes at run time (the width of a bar) through `element.style`.

  The end-to-end test of the gallery (`client/e2e/gallery.spec.ts`) fails if it finds a violation.

## Feel

- The design is calm and plain, with much space. It has fewer rows on each screen, and it is not dense at any time.
- It is not a boring finance app. It has bright colors that pop, friendly rounded shapes, and illustrations.
- It is a little like a paper diary: paper with grain, and faint ruling and margin lines in some places, but not in all places.
- Keyboard-first on a laptop, and thumb-first on a phone.

## Typography

| Role | Font | Notes |
|---|---|---|
| Headings | Delius | Handwritten. One weight (regular). Not faux-bolded |
| Text | Mona Sans | Variable weight |
| Amounts and codes | Monaspace Radon | All amounts, in all places: tabular figures, aligned on the right in lists. Also recovery codes, pairing codes and fingerprints |

- The three fonts use the SIL Open Font License, and they ship with the app (no font CDN). Thus, they work offline. Their sources, versions and checksums are in `client/assets/fonts/README.md`.
- Mona Sans and Monaspace reserve their names. The app ships them as the web font files of their projects, with no changes. If a person makes a subset or a different change, that font must have a new name.
- The handwritten font is for screen titles, day headings in lists ("Today, 7 Dec"), section headings in Settings, and the headlines of empty states. Group names, labels and buttons use Mona Sans.
- All text uses sentence case. No label is in all capitals.
- **Other scripts** come from the fonts of the device. Delius and Mona Sans have only Latin letters. Also, Delius does not have ₹ and most accented letters. Thus, a Hindi name or a "Ł" shows in the font of the phone or the laptop. Names and notes can use all scripts.

## Color

All the values are in `tokens.css`. The gallery shows them as swatches.

### Light or dark

- By default, the theme follows the device. When the device changes its theme, the app changes its theme immediately.
- The user can change this with System, Light or Dark in Settings → Appearance (`data-theme` on `<html>`).
- Each token holds the two values in `light-dark()`. Thus, there is one list, not two.

### Base

- **Paper** is the background of the app, with a fine grain (approximately 9% in light, 7% in dark). **Sheet** is a panel that is raised on the paper. **Soft** is a quiet fill for chips and bar tracks.
- **Ink** is for text, and **ink-2** is for secondary text. **Line** is a border. The token **rule** is the faint blue diary ruling. The token **margin** is the red diary margin line.
- **Good** is green, for money that comes in and for checks that pass. **Over** is red, for overspending and for all the items that the user must look at.
- **Dark mode** is a warm color that is almost black, the color of dark kraft paper, with warm white text. In dark mode, panels get a faint warm edge, because shadows do not show.

### Accent: the user's choice

There are twelve colors, and all of them are as bright and saturated as marigold: Chilli, Saffron, **Marigold** (the default), Turmeric, Lime, Parrot, Mint, Peacock, Indigo, Jamun, Bougainvillea and Rani pink. The app uses the accent for buttons, links, the selected tab and highlights.

Each accent also has:
- **A text shade** for links and for text in the accent color on light paper. Its depth is sufficient for AA contrast. In dark mode, the app uses the accent color.
- **A soft tint** for chips, highlight panels and the selected row.
- **Dark text on accent buttons**, because all the accents are bright.
- **A partner** (`--acc-pair`) for the second line of a chart. It is a color at moderate lightness, in light and in dark. It is as far from the text shade as the color checks permit.

### Group colors

Each budget group has a color. The color shows on the entry icons, the marker and the progress bars of the group. It stays the same for all accents.

- **New groups start neutral.**
- **Users select** a color when they create or edit a group. They select from neutral plus 24 colors.
- **How the 24 were made:**
  - They have equal distances around the color wheel (each 15°), at the same perceived lightness and vividness. Thus, no color is stronger than the others, and all of them look correct with all the accents.
  - Each color has a strong shade for icons and bars, and a soft tint behind them.
  - Each strong shade has a minimum contrast of 3:1 against the paper and against its tint, in the two themes. Icons and bars must have this contrast.
- **In code:** the class `g-<name>` (such as `g-violet`) sets `--g` and `--g-bg` for all the items in it.

**Examples:** the mock-ups use Red for Food, Cobalt for Home, Green for Getting around, Amber for Bills and Violet for Long-term.

**Coin yellow** is only for illustrations and the coin sticker, not for groups.

## Diary touches

These touches are faint, and they are only in these places:
- **Margin line** (`.margin`): a thin red line along the left side of list screens (phone), and in the gutter between the sidebar and the content (laptop).
  - It is only adjacent to content. It does not go under the top bar, or through a button or text.
  - Centered screens (Add spend, sign-in, empty states) do not have a margin line.
- **Ruling:** faint blue lines between rows in lists (`.list`), between heads in a budget group, and between the Books totals.
- **Ruled note** (`.ruled`): the text of the note field in Add spend is on ruled lines.

## Stamps and stickers

There are two kinds, and they have different functions.

**Rubber stamps mark a status that is settled or official:**
- **Style:** Delius in a double border, turned by some degrees, with a worn-ink texture.
- **Color:** green for good news, red for a warning.
- **Examples:**
  - "Balanced", with the date, on a reconcile that agrees, and on Books when all the accounts agree with their statements
  - "Settled" on a debt between members that is paid
  - A smaller red "Over" adjacent to an overspent head
  - A red "Can't verify" on a workspace whose changes do not pass the checks.

**Stickers are celebrations of small wins:**
- **Style:** a die-cut look, with a white border (warm white in dark mode), a lifted shadow and a small tilt. Some stickers have a small line icon (a marigold flower, a star) above some handwritten words.
- **Color:** the accent, a group tint, or coin yellow.
- **Examples:**
  - "On track" next to the Log title
  - "3 months under on eating out"
  - "Quarter there" on the corner of a long-term group
  - "Fresh page!" on an empty state.

**Placement:** a stamp and a sticker must not cover text or a button. A stamp can be on the edge of a panel. A sticker can overlap an illustration. In the app, a sticker is tilted, in the line next to the item that earned it (a title, the name of a budget head, the name of an account). On a narrow screen, the sticker is smaller, but the app does not remove it.

**Rules:**
- The set of stickers does not change.
- Users can stop the stickers in Settings. The setting is for the user, thus it applies on all the devices of the user. Stamps stay, because they show a status.
- No sticker shows on an error, a warning or a sign-in screen.
- **Motion:** the first time in a month that a device shows a sticker in a place, the sticker shows a short press-and-tilt motion. With reduced motion, there is no motion.
- **Screen readers** read a sticker one time, as text ("Sticker: On track"). A sticker does not move the focus at any time.

**The set.** Stickers are only celebrations. No sticker is given for spending, and no sticker tells the user that they did badly:

| Sticker | Earned when |
|---|---|
| On track | The spend in this period up to today is at or below the expected rate (allocated × days gone ÷ days in the period) |
| Came in under | A head ends a period with money left |
| *N* months under | A head ends 3, 6 or 12 periods in a row with money left |
| Quarter / halfway / three-quarters there | A long-term head gets to 25%, 50% or 75% of its target |
| Goal reached | A long-term head gets to its target |
| All square | All the debts between members in a workspace are settled |
| Loan paid off | The last EMI of a loan is posted |
| Fresh page! | A new workspace, or the first day of a new period |
| First entry | The first spend in a new workspace |
| Backed up | The user makes an export after the monthly reminder |

- A sticker shows where it was earned, for example on the head, the Log or Books. It stays until the period ends. The app calculates each sticker from the records, and does not keep stickers. Thus, if a person deletes the item that earned a sticker, the app removes the sticker.
- **Where each goes:**
  - On track goes next to the title of the Log. In the month when the first spend of a workspace comes, First entry goes there in its place.
  - First entry also goes on the row of that spend.
  - Came in under, *N* months under and the marks of a target go next to the name of the head in Budget.
  - Fresh page! goes next to the month of Budget on its first day, and on the empty Log of a new workspace.
  - Loan paid off goes on the page of the loan and on its row in Books.

## Shapes and depth

- Buttons and chips are pills (fully rounded).
- The radii change with the size: panels 20px, form groups 18px, notices and split cards 16px, entry icons 14px.
- Panels are sheets on paper: a soft shadow in light, plus a faint warm edge in dark.
- Entry icons are line icons in a rounded square, in the tint of their group color.

## Layout

**Phone:**
- **Top bar:** the workspace switcher (avatar and name) and an encryption and sync indicator.
- **Bottom tabs:** Log, Budget, Books, More.
- **Add spend:** a pill that floats above the tabs. It opens a full-height sheet.

**Laptop:**
- **Sidebar:** the workspace switcher, then the screens with their number keys, then Settings and the encryption and sync status at the bottom.
- **Content:** one calm column, approximately 640px wide.

**Signed out or locked** (landing page, sign-up, sign-in, unlocking): no tabs or sidebar, and one centered column under the wordmark.

**Where it switches:** the phone layout is for widths up to 900px, and the laptop sidebar is for widths from 900px. Sheets become dialogs from 600px. The CSS for the frame is `client/src/ui/layout.css`.

## Components

The gallery shows each component in all its states, with its HTML.

| Component | How | Use for | Not for |
|---|---|---|---|
| Pill button | `button.pill`, `.quiet`, `.danger`, `.wide` | One main action on each screen (`.pill`), and the other selections (`.quiet`) | Red (`.danger`) is only for one action that the user cannot undo, for example to report a device lost |
| Link button | `button.link`, `.danger` | Small actions in a row or a field: Show, Change, View | The main action |
| Form group | `.group` that holds `.field` (label and input) and `.kv` (label and value) rows | All forms and settings lists | An input alone on paper |
| Password strength | `.meter` (four segments) and `.strength` (one line) | New passwords. zxcvbn-ts on the device gives them a score | Passwords that a user types to sign in |
| Tick box, choice, segments | `label.check`, `label.choice`, `.seg`: a native input, which the `<i>` after it draws | To confirm, to select one of a small number of items (roles), to change a view | Long lists |
| Import's check | `.list` of `button.item` rows. Each row opens a `.row-edit` below it, with its kind, budget head and "Keep this row" | Many rows that a user must examine before the user saves them. The user can change each row | A list that a user only reads (use `.item` rows) |
| Choosing a file | `label.pill.file` that holds a hidden `input type=file`. `.off` when the user cannot use it | Import's "Choose a file" | Items that are not files |
| Switch | `label.field.switch`: a native checkbox with `role="switch"`, which the `<i>` after it draws | A setting that shows or hides a part of a form: "Paid in EMIs" | To agree to a condition (use a tick box) |
| Unit picker | `select.unit` next to a number, in the `.line` of a field | The unit of the number before it: the period of a rate, how often, a tenure | To select between items (use chips) |
| Swatches | `.swatches` of `label.sw`, and `.groups` for group colors | The pickers for the accent and the group color | Items that are not colors |
| Code card | `.code`, with `.c3` for pairing codes and `.fp` for fingerprints | Recovery codes (with numbered groups), pairing codes, fingerprints | Amounts |
| Code input | `input.code-in`, `.long` | To type a code, or one group of a code | Usual text |
| QR tile | `.qr`: always light, thus cameras can also read it in dark mode. It comes into the gallery with the screens, when `uqr` draws the code | The pairing link on a device that waits for approval | Decoration |
| Notice | `.notice` with a dot: red when an action from the user is necessary, `.info` (accent) for news or a task, `.quiet` (gray) for a fact that this role can do nothing about | One line of status, with a maximum of one action | Errors that stop a full screen (use a panel and a stamp) |
| Waiting line | `.wait` | An event that will occur in a different place: an approval, or when a person lets the user in | Loading (the top bar shows "Checking for changes") |
| PIN pad | `.pin` (six dots) and `.keys` (a number pad of round buttons) | The app lock: to select a PIN and to enter it | To type other numbers |
| Stamp | `.stamp`, `.warn`, `.over`, and `.corner` on the edge of a panel | A settled or official status | Decoration |
| Sticker | `.sticker`, `.round`, `.acc`, `.coin`, `.tint` | The set of stickers for small wins, which does not change | All other items |
| List rows | `.list` of `.item` (persons, devices), `.entry` (spends), `.ws` (workspaces) | Lists, with faint ruling between rows | Tables of numbers |
| Account rows | `.list` of `a.entry` with `.ico.neutral`, under a currency (`.day`) and `.sub-h` (Held, Owed). `.list.faded` for closed accounts | Books | Entries (use `.entry` with a group color) |
| Totals | `.totals` | The held and owed totals of a currency in Books | One amount (use `.big-amt`) |
| Books' sum | `.panel.sum` with `.eq` (`.total` on the last row). `.ok-line` above it, and `.over` in red. The panel of the green line has a `.stamp` | Budget heads plus "Not yet given to a budget head" against the accounts, for each currency. Also the income check under the month line of the Budget, without a stamp | Held and owed (use `.totals`) |
| Budget groups | `section.grp` with a group color class (`.g-green`), and its name in an `h2` with Edit. `.dot` shows the color of a group next to its name in other places | Budget, and to select a group | Accounts |
| Budget head rows | `a.bhead` with `.what`, `.amt` (`.over`), `.kind`, and a `.bar-m`. The code sets the width of its `<i>` through `element.style` (`.full` when over). A `.stamp.over` shows on a laptop when the head is over. The words for which only a laptop has space go in `.lap`, and the words for a phone go in `.ph`: "left of ₹8,000.00" over "Monthly" on a laptop, "left" over "of ₹8,000.00" on a phone | Budget | Entries |
| Month line | `.sum-line` under the title of the Budget: the money that is left in the monthly heads for each currency, with `.amt`, and "Day 16 of 31" | The month up to today | The figure of one head |
| A target's question | `.panel.asking`, in place of the screen, with `.list.kinds` of the selections and the "Signed in as" line. The side links and tabs do not show, but the switcher stays | An earner who answers about a target that is reached or past its month | Items that can wait (use a notice) |
| Shares | `.split`, one box for each member, with the part of the member and `.amt` | The month of a budget head, for each member | Amounts that are not split |
| Your Home head's row | `a.bhead` with `.what`, `.amt` and `.kind`, and no bar: "₹2,760.00 to give", "₹500.00 more than your share" in plain ink, or "All given", over "Your 60%" | Your share of a household, in the "Households" group of your Budget | Budget heads with an amount for each month |
| Members' lines | `.group` of `.kv.member`: the member, the share of the member under it in `.meta` ("60%, of ₹38,100.00", or the amount that carries from before), and the money that the member gave. A summary `.help` under it | The check of Home: "Handed to Home this month" | Amounts that are not for one member |
| Money to move | `.group` of `.kv.to-move`: the head, with the amount and the account for it in `.meta`, and a quiet pill that stays on one line. One `.link` under the group to move the list to a later time | "Long-term money to move" on the Budget | A list in which no person does a step for each row |
| Held in | `.group` of `.kv` rows, one for each account and the amount that it holds, then a `.total` row. One `.help` line under it, and `.help.over` in red when the accounts hold more than the head saved | The page of a long-term head | Balances that are not for one head |
| An EMI not recorded | `.notice.info`, one for each EMI, oldest first, with a Record it `.link` that fills the form with that EMI | The page of a loan, from the day after an EMI is due | A notification: the app does not think that an EMI is paid, and it sends nothing |
| An EMI's split | One `.small-note` under the fields of the form: the part that decreases the amount owed and the part that is interest. Then a Change split `.link` that opens two amount fields, with the amount at the top and then their sum | To record an EMI | A split that the app asks for each time |
| The ratio question | `.panel.asking`, in place of the screen, as a target's question does, with a `.group` of the percentage of each member, "Until then, …" and "Add to January's draft" (`client/src/ui/screens/budget.ts:2806`) | An earner who sets the shares after a person joins or leaves | To set the first ratio (use the sheet) |
| Picking | `button.field` for a field that opens a list, `.pick` rows, and `.chips .chip` for a chip that opens more | A group or a budget head | A small number of selections that do not change (use chips) |
| Big amount | `.big-amt`, with `.big-sub` for a word after it ("left") | The balance of an account on its page | Rows |
| Back link | `a.back`, with the back icon | A page under a tab, back to the screen of the tab | The tabs |
| Foot links | `.foot-links` of `button.link` | The quieter actions of a page, at its foot: Edit, Close, Delete | The main action |
| Member's account rows | `.list` of `a.entry` with a `.face` (`.me` for yours) and a dimmed dash for the amount, under `.sub-h` "Members' accounts Home can use". Stopped accounts go under Closed | The account of a member in the Books of a household, where it has no balance | The accounts of the household |
| Label over value | `.group` of `.kvb` (`b` then `span`) | Information that a sheet gives in a small number of labeled lines: what Home sees, where a copy came from | Fields that a user can edit (use `.field`) |
| Read-only form | `fieldset.bare` around the fields of a form, `disabled` | An entry that a user cannot change again, which the user opens to read | To hide a form |
| Add | `.pill.fab` above the tabs on a phone, and `.pill.add` in the heading row on a laptop | To add from a list screen | More than one on each screen |
| Chips | `.chips` of `label` > native radio + `span` | To select one of a small number of items, as pills: the type of an account | Long lists (use search) |
| Search | `label.search` (icon and input). Matches are in `<mark>`, underlined in the accent | To find one of many items: a currency, and the Log | To select from a small number of items (use chips) |
| Add list | `.list.kinds` of `button.item`, each with `.ico.neutral`, its name and a one-line `.meta` | Add: all the kinds that the role can add, with the account itself last | Actions on one item (use foot links) |
| Entry amount | `label.amount-field` with `.cur` and `input.amt-big`, in Monaspace | The first field of a transfer or income | Amounts in a list (use `.amt`) |
| Log rows | `.item.log-row` (a `button` when it opens an entry): `.face`, the entry, then what occurred and who did it, and `.amt`. `.nd` for new items, `.gone-amt` for the amount of a deleted entry, `.tag` for a username | The Log | Lists of items that are not changes (use `.list`) |
| Filters | `.findbar`: the search, then `select.fchip`s (kind, account, person) | To make the Log narrower | To select a value in a form (use a field) |
| Reconcile summary | `.rec-sum`: what the bank shows (a date and an amount), the base plus the ticked items, and Apart (`.amt.over` until it is zero) | The top of a reconcile | Totals in Books (use `.totals`) |
| Likely cause | `.cause`, in the accent tint, with one `button.link` action | One cause or note that the user must examine: the likely cause of a reconcile, the correction of an account | Errors (use `.error`) |
| Tick rows | `label.check.tickrow` (native checkbox, the entry and its date, and `.amt`), and `.muted` after the statement | To tick entries against a statement | Settings (use `.check`) |
| Balanced | `.balanced` with a `.stamp` and `.eq` rows | When the two figures of a reconcile agree | Other confirmations |
| Accent status | `.next-t` | "Changed since it balanced", in the line of an account | Errors or warnings |
| Face and avatar | `.face` (a person, round), `.face.device`, `.avatar` (a workspace, rounded square) | The person or the item that a row is about | |
| Tag | `.tag` | A small fact about a row: "You", "Username", "This one" | Status (use the text color of the row) |
| Panel | `.panel`, and `.matched` for an accent highlight | A block that is easy to see on the paper | All blocks |
| Sheet and dialog | native `<dialog>`, opened with `showModal()` | A focused task over the screen that is open: a bottom sheet on a phone, a centered dialog on a laptop | Full flows (use a screen) |
| Icon | `<ib-icon name="…">` | The line icons of Lucide (`client/assets/icons/README.md`), 20 by 20, in the text color | Illustrations |
| Illustration | `<ib-illustration name="…">` | Empty, waiting and success states | More than one on each screen |

## Patterns

- **Forms:** labels are above values, in a group. Help goes under the group, not in it. The main button is under the form, with the full width on a phone.
- **Sensitive actions** (to view the recovery code, to change a role, to sign a device out): first, a "Confirm that it is you" sheet asks for the password or a passkey. Then, it does not ask again for 5 minutes.
- **Something that cannot be undone:** before the red button, tell what occurs. Also tell what does not change.
- **Errors:** in the voice of the interface, tell what the problem is and what to do. Do not include apologies. When the problem is on the server, tell this, and give the details that the user can send to a different person.
- **Waiting on someone else:** tell who must do what. Also tell the user that they can close the app with no problem.
- **A workspace that is off** (the app cannot verify it, it must have a newer app, or it is gone from the server): its row in the workspace list tells this, and its screen gives the cause. The other workspaces continue to work.
- **Small notices** at the top of a screen: one or two at a time, the newest first.
- **Repeats:** a switch under When on Add. When the switch is on, it shows Every (a number and a unit), the month's last day (when the date is one), On a weekend, and Ask me first. A line also gives the repeat in words ("Every month on the 13th, from 13 Jan"). An item that waits for a yes is a card at the top of the Log, on the soft color of the accent, with Confirm and Skip.
- **Between members:** on the Books of a household, there is one line for each pair and currency, on the soft color of the accent ("You owe Partner ₹1,250.00", with Settle up). Then its debts and settlings show as Log rows, oldest first. A settled debt has a small Settled stamp. For a pair at zero, a neutral line tells that the pair is square.
- **History:** the changes of a record show on a separate screen, oldest first, as Log rows: what changed ("Amount ₹340.00 → ₹430.00"), then who changed it and when. The user opens this screen with "History" next to the name of the person who added the record, or from the row of a delete in the Log. The history of a deleted record ends with the version that Restore restores, and then Restore.

## Keyboard

- `⌘K` (or `Ctrl K`) opens the command palette. It operates in all places after the app is unlocked, also in fields, but not over a sheet. The Search row of the sidebar also opens it, and on a phone, the search button at the top also opens it.
  - The palette finds actions ("Add spend to Groceries"), places ("Groceries budget head"), views and saved views. It also searches the Log for the text that the user types.
  - Matches are underlined in the accent.
  - Before the user types, recent selections show. The app keeps them only by ID.
- `N` adds a spend, `P` plans the next period, `I` invites a person (on Members), and `1` to `4` change the screen. Until spends come, `N` on Log and Books opens the Add list.
- `/` searches the Log.
- In the palette and dialogs, `↑` `↓` select, `Enter` runs, and `Esc` closes.
- Each action that has a key shows the key next to its button or menu item.

## Charts

The first chart is the burndown of a loan. The app draws charts as SVG, with no chart library.
- **Lines:** the data that occurred is solid, in the text shade of the accent. A plan is dashed, in the partner color. Grid lines are faint.
- **A chart's color:** twelve plain dots under the chart, as in the accent picker, select one of the accents for that chart. At first, the selection is your accent. The device keeps the selection, for each loan (agreed 2026-12-14). The app sets the selected accent on the plot and the legend of the chart (`data-accent`). Thus, its text shade and partner apply there, and links keep your accent.
- **Saying what it shows:** the sentence above the chart tells what the numbers mean ("12 of 60 EMIs paid. A ₹50,000.00 part-payment in June puts you ₹50,000.00 ahead of plan.", `client/src/ui/screens/loans.ts:600`). One line in the card tells what the chart cannot show at this time. There is a legend, plus one label on the line, thus color is not the only cue at any time. The text tells "ahead of plan" or "behind plan" only after the plan starts.
- **The numbers:** when the user points at the chart, or uses the arrow keys when the chart has focus, a tooltip shows the numbers of that EMI. The app draws the tooltip in the SVG (the CSP does not permit inline styles). "Show the numbers" opens all the numbers as a table (`.numbers`), with a mark on the row for today. On a phone, its first two columns stay in view.
- **Size:** the app draws the chart for the width at which it opens, 600 by 220 on a laptop and 340 by 200 on a phone. Then the chart scales to fit.
- **Colors** go through the dataviz palette check, in the two themes, before a chart ships.

## Illustrations

- **Style:** line art with a 3px ink stroke and round caps, over a soft blob in the tint of the accent. Fills come from the group colors and the coin yellow.
- **The set:** the scales (Reconcile: "{account} balances", `client/src/ui/screens/reconcile.ts:548`) and the Tallybound safe with a ₹ coin (empty and waiting states).
- **Files:** `client/assets/illustrations`. Each part gets its color from its class (`blob`, `ink`, `sheet`, `coin`…), with styles in `base.css`. Thus, the parts follow the theme and the accent.

## The logo

- **The mark:** a ledger with a strap. A wax seal with a tally of five marks is on the cover. The ledger keeps the count, and the seal holds it until the dues are paid. The owner chose it on 2026-12-26.
- **The colors:** the cover has the accent and the strap has the pair color of the accent. The seal is always wax red (`--seal`), on a cream disc. The wax red is darker than all the accents. Thus the contrast between the seal and the disc is 7.9:1 in all accents. It is not the red of `--over`, thus the logo does not look like a warning.
- **In the app:** `<ib-logo name="mark">` before the name, in the wordmark of the screens for sign-in, sign-up, unlock and loading. The file is `client/assets/illustrations/logo.svg`. Its parts get their colors from their classes (`lg-cover`, `lg-strap`, `lg-seal`, `lg-ink`), with styles in `base.css`.
- **Fixed colors:** these items cannot change with the accent, thus they use the marigold accent:
  - The icon for the Home Screen and the install (`client/assets/app-icon/icon-*.png`, `apple-touch-icon.png`), on the paper color.
  - The icon of the browser tab (`favicon.svg`, `favicon-32.png`).
  - The icon of the notifications, the README and the user guide.
- **Small sizes:** at 32 px and less, the seal of the full mark is only a dot. Thus the icon of the tab is a simple shape of the mark. It has the ledger, the strap and a plain seal on the disc, with thicker lines.
- **The icon for the Home Screen** has the mark in the center 72%. Thus a circular mask does not cut the mark (`"purpose": "maskable"` in the manifest).

## Writing

- **From the user's side, in plain words:** "Every account matches its statement", "Not yet given to a budget head", "Transfer, not spend". Give items names that tell what they do for persons, not how they are built: "Signed-in devices", not "sessions".
- **Sentence case,** active voice, no filler.
- **A button tells exactly what happens:** "Report lost and replace keys", not "Confirm". An action keeps its name through all of the flow.
- **The interface's voice, not a person's:** no "we", and no apologies. Errors tell what occurred and what to do next.
- **Tell what is not affected** when a message can cause alarm: "The data on this device is as it was before." (`client/src/ui/screens/status.ts:112`)
- **Numbers:**
  - Amounts always have their currency symbol. Rupees use Indian digit grouping (`₹1,23,456.78`).
  - Money that comes in is green, with a `+`. Overspent amounts are red, with a true minus sign (`−₹300.00`).
  - The app shows codes in groups of four.
- **In examples and mock-ups,** persons are roles ("You", "Partner"), and amounts are placeholders.

## Accessibility

- All text has AA contrast, also accent text (this is the cause of the separate text shades).
- Each field has a label, and status messages are announced.
- Tick boxes, choices and swatches are native inputs. They are hidden but focusable, thus keyboards and screen readers work as usual.
- A visible keyboard focus in all places: an accent outline, around the full row in a form group.
- The app obeys reduced motion.

## Considered and dropped

- **Three stronger directions:** a bank passbook, a red-bound bahi-khata account book, and iron and chalk. Each one was too literal, too dense, or it had the incorrect handwriting.
- **Other handwritten fonts:** Patrick Hand, Kalam, Caveat, Architects Daughter, Playpen Sans, Shantell Sans, Mali and Gaegu.
- **Other amount fonts:** IBM Plex Mono, JetBrains Mono, Fira Mono and Space Mono.
- **Other text font:** Atkinson Hyperlegible.
- **Drawing our own icons:** the open-license set of Lucide has the same line and weight, and it includes the icons for the items that will come (accounts, loans, charts). Only the marigold stays ours.
- **Fonts for other scripts:** Baloo 2 next to Delius, and Anek or Noto Sans next to Mona Sans. The fonts of the device are sufficiently good, and with them the app ships no fonts.
- **Heavy ruling,** and a margin line that went across the top bar and buttons. Stamps came back, but the app uses them only a little (see Stamps and stickers).
- **Previous accent sets:** muted accents (not sufficient pop), and a set of only yellows and oranges (too narrow).
- **The fonts' npm packages:** they are subsets (the package of Radon had no ₹), and the two fonts reserve their names.
- **Storybook or design-token tooling:** large dependency trees for the work that one gallery page and one CSS file do.
- **Web components with shadow DOM for the basics:** buttons and fields stay native elements, with styles from one stylesheet. The CSP permits this, and all browsers process it in the same way.
