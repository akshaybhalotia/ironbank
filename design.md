# Design

The visual and interaction design for ironbank, settled over several rounds of screen mock-ups. Product and technical decisions are in `prompt_enhancement.md` → `## Decisions`; this file covers how the app looks and feels. Decisions and changes made while building are recorded in `build.md`.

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
| Amounts | Monaspace Radon | Every amount, everywhere. Tabular figures, right-aligned in lists |

- All three are under the SIL Open Font License and ship with the app (no font CDN), so they work offline.
- Monaspace's licence reserves the name "Radon": ship the files unmodified, or rename any modified build.
- The handwritten font is for screen titles, day headings in lists ("Today, 7 Dec") and empty-state headlines. Group names, labels and buttons use Mona Sans.
- Sentence case everywhere. No all-caps labels.

## Colour

### Light or dark

- Follows the device by default, and switches live when the device does.
- The user can override it with System, Light or Dark in Settings → Appearance.

### Base tokens

| Token | Light | Dark | Use |
|---|---|---|---|
| `paper` | `#F6F3EC` | `#1B1814` | App background, with grain |
| `sheet` | `#FFFDF9` | `#26221C` | Raised panels on the paper |
| `soft` | `#EDE8DD` | `#332E26` | Quiet fills (chips, bar tracks) |
| `ink` | `#1F1D1A` | `#F4EEE4` | Text |
| `ink-2` | `#5C5850` | `#B9AFA1` | Secondary text |
| `line` | `#E4DED2` | `#3A342B` | Borders |
| `rule` | `#D6E0EE` | `#2F3540` | Faint blue diary ruling |
| `margin` | `#F0B4AE` | `#6E3B35` | Red diary margin line |
| `good` | `#12804A` | `#6BDDA2` | Money in, checks that pass |
| `over` | `#D92D3A` | `#FF8A80` | Overspent, needs attention |
| `edge` | none | `rgba(255,240,215,.07)` | Panel outline in dark, where shadows don't show |
| `shade` | `rgba(48,38,20,.26)` | `rgba(0,0,0,.6)` | Shadows |

- **Grain:** a fine SVG noise over `paper`, about 9% opacity in light and 7% in dark.
- **Dark mode** is a warm near-black, like dark kraft paper, with warm white text.

### Accent: the user's choice

Twelve colours, all as bright and saturated as marigold. **Marigold is the default.** The accent is used for buttons, links, the selected tab and highlights.

| Colour | Light | Dark |
|---|---|---|
| Chilli | `#FF5A3C` | `#FF6E52` |
| Saffron | `#FF7A1A` | `#FF8A33` |
| **Marigold** | `#F5A300` | `#FFB23E` |
| Turmeric | `#F2C200` | `#FFD21F` |
| Lime | `#8BD12A` | `#9EE03C` |
| Parrot | `#2FCB6B` | `#3EDB7A` |
| Mint | `#14C9A0` | `#2ED8B0` |
| Peacock | `#00B4C8` | `#1CC6D8` |
| Indigo | `#5B7CFF` | `#7B95FF` |
| Jamun | `#9D6BFF` | `#A77BFF` |
| Bougainvillea | `#E048E8` | `#EA63F0` |
| Rani pink | `#FF4D9D` | `#FF5FA8` |

Each accent also has:
- **A text shade** for links and accent-coloured text on light paper, deep enough for AA contrast (Marigold's is `#955800`). In dark mode the accent itself is used.
- **A soft tint** for chips, the selected command-palette row and highlight panels (Marigold: `#FFEFCF` light, `#422F12` dark).
- **Dark text on accent buttons** (Marigold: `#2A1A00`), since every accent is bright.

The full values for all twelve are in the mock-up page (see Reference).

### Group colours

Each budget group has a colour. It shows on the group's entry icons, its marker and its progress bars, and it stays the same whatever the accent.

- **New groups start neutral:** `#7A746A` on `#ECE8E0` in light mode, `#B9AFA1` on `#332E26` in dark.
- **Users choose** a colour when they create or edit a group, from neutral plus the 24 below.
- **How the 24 were made:**
  - They're spaced evenly around the colour wheel (every 15°) at the same perceived lightness and vividness, so none outshines the others and all of them sit with every accent.
  - Each has a strong shade for icons and bars, and a soft tint behind them.
  - Every strong shade has at least 3:1 contrast against both the paper and its own tint, in both themes, as icons and bars need.

| Colour | Light | Dark |
|---|---|---|
| Crimson | `#D63D64` on `#FFE8EB` | `#FD99A9` on `#4D1F28` |
| Red | `#D94040` on `#FCEAE8` | `#FE9B93` on `#4E201E` |
| Tomato | `#D44A04` on `#FEE9E2` | `#FF9E7C` on `#4D2213` |
| Orange | `#BE6308` on `#FDEBDF` | `#FFA15C` on `#4B2506` |
| Amber | `#AD6F0E` on `#FEEBD6` | `#F7A73B` on `#452902` |
| Gold | `#9F7808` on `#FCEDCD` | `#E6B22D` on `#3E2D04` |
| Yellow | `#907F0E` on `#F5F0CE` | `#D1BC32` on `#373105` |
| Lime | `#7D8711` on `#EDF3D1` | `#B8C546` on `#2F3400` |
| Leaf | `#5E9000` on `#E5F5D6` | `#9ACD60` on `#24370C` |
| Green | `#07992A` on `#DDF7DC` | `#78D47C` on `#163918` |
| Emerald | `#149663` on `#D6F8E4` | `#4ED799` on `#003B24` |
| Jade | `#0D947B` on `#D0F9ED` | `#1DD8B5` on `#05392F` |
| Teal | `#10918C` on `#CDF9F5` | `#0FD6CE` on `#063836` |
| Cyan | `#0A8F9B` on `#CCF8FD` | `#23D2E2` on `#05373C` |
| Sky | `#128DAA` on `#D6F5FF` | `#1DCEF8` on `#023643` |
| Azure | `#0689BE` on `#DFF2FD` | `#64C7FC` on `#01354C` |
| Blue | `#0B81DC` on `#E5F0FC` | `#83C0FF` on `#103252` |
| Cobalt | `#4575EE` on `#E8EFFC` | `#9ABAFF` on `#1F2F54` |
| Indigo | `#6D6AEB` on `#EBEDFC` | `#ADB3FD` on `#2A2B53` |
| Violet | `#8A5FE2` on `#EFECFE` | `#C0ACFD` on `#332850` |
| Purple | `#A156D1` on `#F5E9FE` | `#D6A0FD` on `#3B254A` |
| Plum | `#B44DBC` on `#FDE6FE` | `#EB97EF` on `#422344` |
| Magenta | `#C445A2` on `#FDE7F5` | `#F992D9` on `#47213B` |
| Pink | `#CF3F84` on `#FDE8EF` | `#FE94BF` on `#4B1F32` |

**Examples:** the mock-ups use Red for Food, Cobalt for Home, Green for Getting around, Amber for Bills and Violet for Long-term.

**Coin yellow** (`#FFC53D`) is for illustrations and the coin sticker only, not for groups.

## Diary touches

Faint, and only in these places:
- **Margin line:** a thin red line down the left of list screens (phone) and in the gutter between the sidebar and the content (laptop).
  - It runs only beside content, never under the top bar or through a button or text.
  - Centred screens (Add spend, empty states) have none.
- **Ruling:** faint blue lines between rows in the Log, between heads in a budget group, and between the Books totals.
- **Ruled note:** the note field in Add spend is written on ruled lines.

## Stamps and stickers

Two kinds, with different jobs.

**Rubber stamps mark a status that's settled or official:**
- **Style:** Delius in a double border, rotated a few degrees, with a worn-ink texture.
- **Colour:** green for good news, red for a warning.
- **Examples:**
  - "Balanced", with the date, on a Books check that passes;
  - "Settled" on a paid-up debt between members;
  - a smaller red "Over" beside an overspent head.

**Stickers celebrate small wins:**
- **Style:** a die-cut look, with a white border (warm white in dark mode), a lifted shadow and a slight tilt. Some have a small line icon (a marigold flower, a star) above a few handwritten words.
- **Colour:** the accent, a group tint, or coin yellow.
- **Examples:**
  - "On track" by the Log title;
  - "3 months under on eating out";
  - "₹50k saved" on the corner of the Long-term group (in the final set, this is "Quarter there");
  - "Fresh page!" on an empty state.

**Placement:** neither may cover text or a button. A stamp can sit on a panel's edge; a sticker can overlap an illustration.

**Rules:**
- The set of stickers is fixed.
- Users can switch stickers off in Settings. The setting belongs to the user, so it applies on all their devices. Stamps stay, because they carry status.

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

- A sticker appears where it was earned, such as the head, the Log or Books, and stays until the period ends.

## Shapes and depth

- Buttons and chips are pills (fully rounded).
- Radii by size: panels 20px, form groups 18px, notices and split cards 16px, entry icons 14px.
- Panels are sheets on paper: a soft shadow in light, plus a faint warm edge in dark.
- Entry icons are line icons in a rounded square, tinted with their group colour.

## Layout

**Phone:**
- **Top bar:** the workspace switcher (avatar and name) and an encryption/sync indicator.
- **Bottom tabs:** Log, Budget, Books, More.
- **Add spend:** a floating pill above the tabs, which opens a full-height sheet.

**Laptop:**
- **Sidebar:** the workspace switcher, then the screens with their number keys, then the encryption and sync status at the bottom.
- **Content:** one calm column, about 640px wide.

**Screens mocked so far:** Log, Budget, Add spend, Books, an empty household, Settings → Appearance (with the stickers switch), Edit group (the colour picker), and the command palette, with stamps and stickers placed on them.

## Keyboard

- `⌘K` (or `Ctrl K`) opens the command palette. It finds actions ("Add spend to Groceries") and places ("Groceries head"). Matches are underlined in the accent.
- `N` adds a spend, `P` plans the next period, `1` to `4` switch screens.
- In the palette and dialogs: `↑` `↓` to choose, `Enter` to run, `Esc` to close.
- Every action with a key shows it next to its button or menu item.

## Illustrations

- **Style:** line art with a 3px ink stroke and round caps, over a soft blob in the accent's tint. Fills come from the group colours and the coin yellow.
- **Scales:** the Books screen ("Your books balance").
- **The ironbank safe** with a ₹ coin: empty states, such as a new household.

## Words and numbers

- Plain words from the user's side: "Your books balance", "Not yet given to a head", "Transfer, not spend".
- Amounts always carry their currency symbol. The mock-ups use Indian digit grouping for rupees (`₹1,41,101.50`).
- Money in is green with a `+`. Overspent amounts are red with a true minus sign (`−₹420.00`).

## Accessibility (baseline, carried over from Meal Planner)

- AA contrast for all text, including accent text (hence the separate text shades).
- Every field has a label, and status messages are announced.
- Reduced motion is respected.
- A visible keyboard focus everywhere.

## Considered and dropped

- **Three stronger directions:** a bank passbook, a red-bound bahi-khata account book, and iron and chalk. Each was too literal, too dense, or had the wrong handwriting.
- **Other handwritten fonts:** Patrick Hand, Kalam, Caveat, Architects Daughter, Playpen Sans, Shantell Sans, Mali and Gaegu.
- **Other amount fonts:** IBM Plex Mono, JetBrains Mono, Fira Mono and Space Mono.
- **Other text font:** Atkinson Hyperlegible.
- **Heavy ruling,** and a margin line that crossed the top bar and buttons. Stamps came back, used sparingly (see Stamps and stickers).
- **Earlier accent sets:** muted accents (not enough pop), and a set of yellows and oranges only (too narrow).

## Reference

The final mock-up page (a single HTML file with all screens, both themes and all twelve accents) is kept outside the repo for now.
