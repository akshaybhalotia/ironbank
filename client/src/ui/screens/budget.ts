// Budget (build.md, Step 3): budget heads in groups, each head's page, and the forms for heads, groups, the day the
// month starts, Home's ratio, spends, refunds and moves. Spends and refunds work offline; the rest needs a connection.
import { html, nothing, type TemplateResult } from "lit";
import { styleMap } from "lit/directives/style-map.js";
import type { App } from "../app.ts";
import { call, day, deviceWord, error, type Json, loadOnce, offline, sentence } from "../util.ts";
import { isoDay, kindLine, perMonth, todayIso, wsName } from "../words.ts";
import { GROUPS } from "../colours.ts";
import { currencyName, currencySymbol, formatAmount, minorUnits, parseAmount, typedAmount } from "../../money.ts";
import { LOAN_TYPES, NAME_MAX, NOTE_MAX } from "../../content.ts";
import { addLabel, addList, may, mayAdd, meHex } from "./entries.ts";
import { pickCurrency, startAdding } from "./books.ts";

const money = (units: number, h: Json) => formatAmount(units, h.currency, h.minor);
const signed = (units: number, h: Json) => `${units < 0 ? "−" : ""}${money(Math.abs(units), h)}`;
const LATER = "a later version of ironbank";
const NOT_GIVEN = "Not yet given to a budget head";
export const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;
const gc = (g?: Json) => `g-${g?.colour ?? "neutral"}`; // sets --g and --g-bg (tokens.css)
const household = (app: App) => app.workspace?.kind === "household";
const whose = (app: App) => (household(app) ? `${wsName(app.workspace)}'s` : "your");

async function load(app: App): Promise<void> {
  try {
    app.view.budget = await call("budget", app.current);
  } catch (e) {
    app.error = sentence(e);
  }
  app.requestUpdate();
}

function budgetOf(app: App): Json | undefined {
  loadOnce(app.view, app, () => void load(app));
  return app.view.budget;
}

const fabFor = (app: App) => (mayAdd(app) ? html`<button class="pill fab" @click=${() => addList(app, () => startAdding(app))}><ib-icon name="plus"></ib-icon>${addLabel(app)}</button>` : nothing);
// The same, beside the title on a laptop, as on Books and the Log.
const addFor = (app: App) => (mayAdd(app) ? html`<button class="pill add" @click=${() => addList(app, () => startAdding(app))}><ib-icon name="plus"></ib-icon>${addLabel(app)} <kbd>N</kbd></button>` : nothing);

export function budget(app: App): TemplateResult {
  const b = budgetOf(app);
  if (!b) return html`${error(app.error)}`;
  const earner = may(app, "head");
  if (!b.groups.length) {
    const home = household(app) ? `${wsName(app.workspace)}'s money` : "your money";
    return html`<div class="empty"><ib-illustration name="safe"></ib-illustration><h1 class="title">No budget heads yet</h1>
      ${earner ? html`<p>Budget heads are what ${home} is for: rent, groceries, a holiday. Add one, and its group with it.</p>
        <p><button class="pill" @click=${() => startHead(app)}>Add a budget head</button></p>`
      : html`<p>Budget heads are what ${home} is for. An earner adds them.</p>`}${error(app.error)}</div>`;
  }
  return html`<div class="head-row"><h1 class="title">Budget</h1>${addFor(app)}</div>
    ${earner ? html`<p class="row-l"><button class="pill quiet" @click=${() => startHead(app)}>Add a budget head</button></p>` : nothing}
    ${(b.groups as Json[]).map((g) => html`<section class="grp ${gc(g)}"><h2>${g.name}${earner ? html`<button class="link" @click=${() => groupSheet(app, g)}>Edit</button>` : nothing}</h2>
      ${(g.heads as Json[]).map(headRow)}</section>`)}
    ${error(app.error)}${fabFor(app)}`;
}

const headRow = (h: Json) => {
  const of = h.kind === "target" ? h.target : perMonth(h);
  const pct = of > 0 ? Math.max(0, Math.min(100, (100 * h.balance) / of)) : 0;
  return html`<a class="bhead" href="/budget/${h.id}"><span class="what">${h.name}</span>
    <span class="amt ${h.balance < 0 ? "over" : ""}">${signed(h.balance, h)}<small>${h.balance < 0 ? "over" : "left"}</small></span>
    <span class="kind">${kindLine(h)}</span><span class="bar-m"><i class=${h.balance < 0 ? "full" : ""} style=${styleMap({ width: `${h.balance < 0 ? 100 : pct}%` })}></i></span></a>`;
};

// --- a budget head's page ------------------------------------------------------------------------------------------

export function headPage(app: App): TemplateResult {
  const b = budgetOf(app);
  if (!b) return html`${error(app.error)}`;
  const id = app.path.split("/")[2];
  const h = (b.heads as Json[]).find((x) => x.id === id);
  if (!h) return html`<h1 class="title">Not in Budget</h1><p class="lede">This budget head isn't in ${wsName(app.workspace)} any more. <a class="link" href="/budget">Budget</a></p>`;
  const v = app.view;
  if (v.entriesFor !== `${id}:${app.generation}`) {
    v.entriesFor = `${id}:${app.generation}`;
    void call("headEntries", app.current, id).then((rows: Json[]) => { v.entries = rows; app.requestUpdate(); }, (e: unknown) => { app.error = sentence(e); app.requestUpdate(); });
  }
  const days = new Map<string, Json[]>();
  for (const e of (v.entries ?? []) as Json[]) days.set(e.date, [...(days.get(e.date) ?? []), e]);
  const group = (b.groups as Json[]).find((g) => g.id === h.group);
  const earner = may(app, "head");
  const top = html`<a class="back" href="/budget"><ib-icon name="back"></ib-icon>Budget</a><h1 class="title">${h.name}</h1>
    <p class="lede">${group?.name ?? "No group"}. ${kindLine(h)}</p>
    <p class="big-amt ${h.balance < 0 ? "over" : ""}">${signed(h.balance, h)} <span class="big-sub">${h.balance < 0 ? "over" : "left"}</span></p>`;
  if (!h.used) {
    return html`${top}<p class="help">Nothing in it yet. Move money in to start using it.</p>
      ${earner ? html`<p class="foot-links"><button class="link" @click=${() => void headSheet(app, h)}>Edit budget head</button>
        <button class="link danger" @click=${() => deleteHeadSheet(app, h)}>Delete budget head</button></p>` : nothing}${error(app.error)}`;
  }
  return html`${top}
    <div class="group"><div class="kv"><span>Moved in</span><span class="amt">${signed(h.movedIn, h)}</span></div>
      <div class="kv"><span>Spent</span><span class="amt">${money(h.spent, h)}</span></div>
      <div class="kv"><span>Refunded</span><span class="amt in">+${money(h.refunded, h)}</span></div></div>
    ${may(app, "move") ? html`<p class="row-l"><button class="pill quiet" @click=${() => void moveSheet(app, undefined, h.id)}>Move money</button></p>` : nothing}
    <p class="small-note">${earner ? html`<button class="link" @click=${() => groupPicker(app, b, h.group, (g) => app.run(async () => {
      await call("editHead", app.current, h.id, { group: g });
      app.closeSheet();
    }))}>Change group</button> ` : nothing}Other changes come with ${LATER}.</p>
    ${[...days].map(([date, list]) => html`<p class="day">${isoDay(date)}</p><div class="list">${list.map((e) => headEntryRow(app, h, e))}</div>`)}
    ${error(app.error)}`;
}

function headEntryRow(app: App, h: Json, e: Json): TemplateResult {
  const into = e.moved > 0;
  const [icon, title, meta] = e.type === "spend" ? ["cart", e.note || "Spend", `From ${e.accountName ?? "an account"}`]
    : e.type === "refund" ? ["in", "Refund", `Into ${e.accountName ?? "an account"}${e.note ? `. ${e.note}` : ""}`]
    : ["swap", into ? `From ${e.fromName ?? NOT_GIVEN}` : `To ${e.toName ?? NOT_GIVEN}`, e.note || (into ? "Moved in" : "Moved out")];
  const open = () => (e.type === "move" ? void moveSheet(app, e) : void spendSheet(app, e.type, e));
  const opens = e.type === "move" || may(app, e.type, "update");
  const inner = html`<span class="ico neutral"><ib-icon name=${icon}></ib-icon></span><span><span class="what">${title}</span>
    <span class="meta">${e.unsent ? `${meta}. Not sent yet` : meta}</span></span><span class="amt ${into ? "in" : ""}">${into ? "+" : ""}${money(Math.abs(e.moved), h)}</span>`;
  return opens ? html`<button class="entry" @click=${open}>${inner}</button>` : html`<div class="entry">${inner}</div>`;
}

// --- adding a budget head: the month's day first, then Home's ratio, each once (build.md, Months and Home's ratio) ---

export async function startHead(app: App): Promise<void> {
  const b = await call("budget", app.current).catch((e: unknown) => { app.error = sentence(e); app.requestUpdate(); return null; });
  if (!b) return;
  if (b.monthDay === null) return monthDaySheet(app, () => void startHead(app));
  if (household(app) && !b.ratio.length) return void ratioSheet(app, () => void startHead(app));
  return void headSheet(app);
}

// Another earner may have set it a moment ago: that's done, then.
const unlessSet = (e: unknown) => {
  if (!/already_set/.test(sentence(e))) throw e;
};

function monthDaySheet(app: App, then: () => void): void {
  const v = { day: 1, other: false };
  const title = household(app) ? `When does ${wsName(app.workspace)}'s month start?` : "When does your month start?";
  const without = (d: number) => (d === 31 ? "30 April, and 28 or 29 February" : d === 30 ? "28 or 29 February" : "28 February");
  const confirm = () => app.openSheet(() => html`<h2 class="title small">Start ${whose(app)} month on the ${ordinal(v.day)}?</h2>
    <p>Every budget head gets its money on the ${ordinal(v.day)}. You can't change this until ${LATER}.</p>
    ${offline(app, "This needs")}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(form)}>Back</button>
      <button class="pill" ?disabled=${app.busy || !app.online} @click=${() => app.run(async () => {
        await call("setMonthDay", app.current, v.day).catch(unlessSet);
        then();
      })}>Start on the ${ordinal(v.day)}</button></div>`);
  const form = (): TemplateResult => html`<h2 class="title small">${title}</h2>
    <p class="help">Usually the day the salary lands. Each budget head gets its money on that day every month.</p>
    <div class="chips" role="radiogroup" aria-label="Day">${[1, 5, 10, 25].map((d) => html`<label><input type="radio" name="month-day" .checked=${!v.other && v.day === d}
      @change=${() => { Object.assign(v, { day: d, other: false }); app.requestUpdate(); }}><span>${ordinal(d)}</span></label>`)}
      <label><input type="radio" name="month-day" .checked=${v.other} @change=${() => { v.other = true; app.requestUpdate(); }}><span>Another day</span></label></div>
    ${v.other ? html`<div class="group"><label class="field"><span>Day</span><input type="number" min="1" max="31" inputmode="numeric" .value=${String(v.day)}
      @input=${(e: Event) => { v.day = Math.min(31, Math.max(1, Number((e.target as HTMLInputElement).value) || 1)); app.requestUpdate(); }}></label></div>
      ${v.day > 28 ? html`<p class="help">In months without a ${ordinal(v.day)}, it starts on the last day: ${without(v.day)}.</p>` : nothing}` : nothing}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" @click=${confirm}>Start on the ${ordinal(v.day)}</button></div>`;
  app.openSheet(form);
}

// Members' parts as percentages, typed; null when they don't add up to 100%.
const parts = (pcts: Json): Json[] | null => {
  const out = Object.entries(pcts).map(([member, p]) => ({ member, part: parseAmount(String(p), 2) ?? -1 }));
  return out.every((s) => s.part > 0) && out.reduce((sum, s) => sum + s.part, 0) === 10_000 ? out : null;
};
const pct = (part: number) => `${(part / 100).toLocaleString("en-GB", { maximumFractionDigits: 2 })}%`;

async function membersOf(app: App): Promise<Json[]> {
  return ((await call("members", app.current)) as Json[]).filter((m) => m.active !== false);
}

async function ratioSheet(app: App, then: () => void): Promise<void> {
  const members = await membersOf(app).catch(() => [] as Json[]);
  const even = Math.floor(10_000 / Math.max(1, members.length));
  const v: Json = { pcts: Object.fromEntries(members.map((m, i) => [m.userId, String((i === 0 ? 10_000 - even * (members.length - 1) : even) / 100)])) };
  const label = (m: Json) => (m.me ? "You" : m.name ?? "A member");
  const home = wsName(app.workspace);
  const form = (): TemplateResult => html`<h2 class="title small">How ${home} shares its budget heads</h2>
    <div class="group">${members.map((m) => html`<label class="field"><span>${label(m)}</span><input inputmode="decimal" .value=${v.pcts[m.userId]}
      @input=${(e: Event) => { v.pcts[m.userId] = (e.target as HTMLInputElement).value; }}><span class="dim">%</span></label>`)}</div>
    <p class="help">Adds up to 100%. Each head can have its own when it's added.</p>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" @click=${() => {
      if (!parts(v.pcts)) {
        app.error = "Shares need to add up to 100%";
        return app.requestUpdate();
      }
      app.openSheet(confirm);
    }}>Save the ratio</button></div>`;
  const confirm = (): TemplateResult => {
    const shares = parts(v.pcts)!;
    const said = shares.map((s) => `${label(members.find((m) => m.userId === s.member)!)} ${pct(s.part)}`).join(", ");
    return html`<h2 class="title small">Save this ratio?</h2><p>${said}. You can't change this until ${LATER}.</p>
      ${offline(app, "This needs")}${error(app.error)}
      <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(form)}>Back</button>
        <button class="pill" ?disabled=${app.busy || !app.online} @click=${() => app.run(async () => {
          await call("setRatio", app.current, todayIso(), shares).catch(unlessSet);
          then();
        })}>Save the ratio</button></div>`;
  };
  app.openSheet(form);
}

// --- a budget head's form ----------------------------------------------------------------------------------------------

const KINDS: [key: string, label: string][] = [["monthly", "Monthly"], ["yearly", "Yearly"], ["years", "Every few years"], ["target", "Target"]];

export async function headSheet(app: App, h?: Json): Promise<void> {
  const [b, members] = await Promise.all([call("budget", app.current), household(app) ? membersOf(app) : Promise.resolve([])]).catch(() => [null, []] as [null, Json[]]);
  if (!b) return;
  const currency = h?.currency ?? app.workspace?.currency ?? "INR";
  const unit = { currency, minor: h?.minor ?? 2 };
  const ratio = (b.ratio.at(-1)?.shares ?? []) as Json[];
  const v: Json = {
    name: h?.name ?? "", group: h?.group ?? b.groups[0]?.id ?? "", currency, kind: h?.kind ?? "monthly",
    amount: h?.amount ? typedAmount(h.amount, unit) : "", every: String(h?.every || 3), target: h?.target ? typedAmount(h.target, unit) : "",
    by: h?.by ? h.by.slice(0, 7) : "", own: !!h?.shares?.length,
    pcts: Object.fromEntries(((h?.shares?.length ? h.shares : ratio) as Json[]).map((s) => [s.member, String(s.part / 100)])),
  };
  const set = (k: string) => (e: Event) => { v[k] = (e.target as HTMLInputElement).value; app.requestUpdate(); };
  const groups = b.groups as Json[];
  const label = (id: string) => (id === meHex(app) ? "You" : members.find((m) => m.userId === id)?.name ?? "A member");
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const name = String(v.name).trim();
      if (!name) throw new Error("Name the budget head");
      if ([...name].length > NAME_MAX) throw new Error(`Keep the name to ${NAME_MAX} characters`);
      if (!v.group) throw new Error("Pick a group");
      const minor = h?.minor ?? minorUnits(v.currency);
      const units = (s: string) => parseAmount(String(s), minor);
      const example = `Type the amount as a number, like ${typedAmount(800000, { currency: v.currency, minor })}`;
      const fields: Json = { name, group: v.group, kind: v.kind };
      if (v.kind === "target") {
        const t = units(v.target);
        if (!t || t <= 0) throw new Error(example);
        if (!/^\d{4}-\d{2}$/.test(v.by)) throw new Error("Pick a date for the target");
        const [y, m] = v.by.split("-").map(Number);
        Object.assign(fields, { target: t, by: `${v.by}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}` }); // the month's last day
      } else {
        const a = units(v.amount);
        if (!a || a <= 0) throw new Error(example);
        fields.amount = a;
        if (v.kind === "years") fields.every = Math.min(50, Math.max(2, Number(v.every) || 2));
      }
      if (v.own) {
        const shares = parts(v.pcts);
        if (!shares) throw new Error("Shares need to add up to 100%");
        fields.shares = shares;
      }
      if (h) {
        const changed = Object.fromEntries(Object.entries(fields).filter(([k, x]) => JSON.stringify(x) !== JSON.stringify(h[k])));
        if (Object.keys(changed).length) await call("editHead", app.current, h.id, changed);
        app.closeSheet();
      } else {
        const id = await call("addHead", app.current, { ...fields, currency: v.currency });
        app.closeSheet();
        app.go(`/budget/${id}`);
      }
    });
  };
  const render = (): TemplateResult => {
    const cur = { currency: v.currency, minor: h?.minor ?? minorUnits(v.currency) };
    const month = v.kind === "target" ? perMonth({ kind: "target", target: parseAmount(String(v.target), cur.minor) ?? 0, by: `${v.by || todayIso().slice(0, 7)}-01`, balance: h?.balance ?? 0 })
      : perMonth({ kind: v.kind, amount: parseAmount(String(v.amount), cur.minor) ?? 0, every: Number(v.every) || 2 });
    const amountField = (k: string, labelText: string) => html`<label class="field"><span>${labelText}</span><input class="amt-in" inputmode="decimal" .value=${v[k]} @input=${set(k)} placeholder=${formatAmount(0, cur.currency, cur.minor)}></label>`;
    const group = groups.find((g) => g.id === v.group);
    return html`<h2 class="title small">${h ? "Edit budget head" : "Add a budget head"}</h2>
      <form @submit=${save} novalidate>
        <div class="group">
          <label class="field"><span>Name</span><input .value=${v.name} @input=${set("name")} required ?autofocus=${!h}></label>
          <button type="button" class="field" @click=${() => groupPicker(app, b, v.group, (g) => { v.group = g; app.openSheet(render); })}><span>Group</span>
            <span><i class="dot ${gc(group)}"></i>${group?.name ?? "Pick a group"}</span></button>
          ${h ? html`<div class="field"><span>Currency</span><span class="dim">${currencyName(currency)}</span></div>`
            : html`<button type="button" class="field" @click=${() => pickCurrency(app, (c) => { v.currency = c; app.openSheet(render); }, () => app.openSheet(render))}>
              <span>Currency</span><span>${currencyName(v.currency)}</span></button>`}
        </div>
        <h3 class="sub-h">How often</h3>
        <div class="seg" role="radiogroup" aria-label="How often">${KINDS.map(([k, l]) => html`<label><input type="radio" name="head-kind" .checked=${v.kind === k}
          @change=${() => { v.kind = k; app.requestUpdate(); }}><span>${l}</span></label>`)}</div>
        <div class="group">
          ${v.kind === "monthly" ? amountField("amount", "A month") : v.kind === "yearly" ? amountField("amount", "A year") : nothing}
          ${v.kind === "years" ? html`<label class="field"><span>Every</span><input type="number" min="2" max="50" inputmode="numeric" .value=${v.every} @input=${set("every")}><span class="dim">years</span></label>${amountField("amount", "Each time")}` : nothing}
          ${v.kind === "target" ? html`${amountField("target", "Save")}<label class="field"><span>By</span><input type="month" .value=${v.by} min=${todayIso().slice(0, 7)} @input=${set("by")}></label>` : nothing}
        </div>
        ${v.kind === "target" && month ? html`<p class="help">${formatAmount(month, cur.currency, cur.minor)} a month for now, worked out again each month from what's left to save.</p>`
          : v.kind === "yearly" || v.kind === "years" ? html`<p class="help">${month ? `${formatAmount(month, cur.currency, cur.minor)} a month.` : "Spread monthly."}</p>` : nothing}
        ${household(app) && Object.keys(v.pcts).length ? html`<h3 class="sub-h">Shared in ${wsName(app.workspace)}</h3>
          ${v.own ? html`<div class="group">${Object.keys(v.pcts).map((id) => html`<label class="field"><span>${label(id)}</span><input inputmode="decimal" .value=${v.pcts[id]}
              @input=${(e: Event) => { v.pcts[id] = (e.target as HTMLInputElement).value; app.requestUpdate(); }}><span class="dim">%</span></label>`)}</div>
            <p class="help">Just for this head. Adds up to 100%.</p>`
          : html`<div class="split">${ratio.map((s) => html`<div>${label(s.member)}, ${pct(s.part)}<span class="amt">${formatAmount(Math.round((month * s.part) / 10_000), cur.currency, cur.minor)}</span></div>`)}</div>
            <p class="help">From ${wsName(app.workspace)}'s ratio. <button type="button" class="link" @click=${() => { v.own = true; app.requestUpdate(); }}>Change for this head</button></p>`}` : nothing}
        ${offline(app, "Budget heads need")}${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy || !app.online}>${h ? "Save changes" : "Add budget head"}</button></div>
        ${h ? html`<p class="foot-links"><button type="button" class="link danger" @click=${() => deleteHeadSheet(app, h, render)}>Delete budget head</button></p>` : nothing}
      </form>`;
  };
  app.openSheet(render);
}

function deleteHeadSheet(app: App, h: Json, back?: () => TemplateResult): void {
  app.openSheet(() => html`<h2 class="title small">Delete this budget head?</h2>
    <p>Nothing is recorded against it, so nothing else changes. The Log keeps a row saying who deleted it.</p>
    ${offline(app, "Budget heads need")}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => (back ? app.openSheet(back) : app.closeSheet())}>Keep it</button>
      <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${() => app.run(async () => {
        await call("deleteHead", app.current, h.id);
        app.closeSheet();
        app.go("/budget");
      })}>Delete budget head</button></div>`);
}

// --- groups --------------------------------------------------------------------------------------------------------

function groupPicker(app: App, b: Json, picked: string, done: (id: string) => void): void {
  app.openSheet(() => html`<h2 class="title small">Group</h2>
    <div class="list">${(b.groups as Json[]).map((g) => html`<button class="pick" @click=${() => done(g.id)}><span><i class="dot ${gc(g)}"></i>${g.name}</span>
      ${g.id === picked ? html`<ib-icon name="tick" aria-label="Picked"></ib-icon>` : nothing}</button>`)}</div>
    ${error(app.error)}
    <p class="row-l"><button class="pill quiet" @click=${() => groupSheet(app, undefined, (g) => {
      b.groups.push({ ...g, heads: [] });
      done(g.id);
    })}>New group</button></p>`);
}

// Edit group (design.md): a name and one of the colours. New groups start neutral. It goes only while it's empty.
function groupSheet(app: App, g?: Json, made?: (g: Json) => void): void {
  const v = { name: g?.name ?? "", colour: g?.colour ?? "neutral" };
  const render = (): TemplateResult => html`<h2 class="title small">${g ? "Edit group" : "New group"}</h2>
    <form @submit=${(e: SubmitEvent) => {
      e.preventDefault();
      void app.run(async () => {
        const name = v.name.trim();
        if (!name) throw new Error("Name the group");
        if ([...name].length > NAME_MAX) throw new Error(`Keep the name to ${NAME_MAX} characters`);
        if (g) await call("editGroup", app.current, g.id, { name, colour: v.colour });
        else made?.({ id: await call("addGroup", app.current, name, v.colour), name, colour: v.colour });
        if (g || !made) app.closeSheet();
      });
    }} novalidate>
      <div class="group"><label class="field"><span>Name</span><input .value=${v.name} @input=${(e: Event) => { v.name = (e.target as HTMLInputElement).value; }} required autofocus></label></div>
      <h3 class="sub-h">Colour</h3>
      <div class="swatches groups" role="radiogroup" aria-label="Group colour">${GROUPS.map(([id, name]) =>
        html`<label class="sw g-${id}" title=${name}><input type="radio" name="group-colour" aria-label=${id === "neutral" ? "Neutral, the default" : name}
          .checked=${v.colour === id} @change=${() => { v.colour = id; app.requestUpdate(); }}><i></i></label>`)}</div>
      <p class="small-note">${GROUPS.find(([id]) => id === v.colour)![1]}. The first circle is neutral, the default for new groups.</p>
      ${offline(app, "Groups need")}${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy || !app.online}>Save</button></div>
      ${g && !g.heads.length ? html`<p class="foot-links"><button type="button" class="link danger" @click=${() => app.openSheet(() => html`<h2 class="title small">Delete this group?</h2>
        <p>It has no budget heads, so nothing else changes.</p>${offline(app, "Groups need")}${error(app.error)}
        <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(render)}>Keep it</button>
          <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${() => app.run(async () => {
            await call("deleteGroup", app.current, g.id);
            app.closeSheet();
          })}>Delete group</button></div>`)}>Delete group</button></p>` : nothing}
    </form>`;
  app.openSheet(render);
}

// --- spends and refunds: they work offline -----------------------------------------------------------------------------

export async function spendSheet(app: App, type: "spend" | "refund", e?: Json, preset?: { account?: string; head?: string }): Promise<void> {
  const [b, own] = await Promise.all([call("budget", app.current), call("accounts", app.current)]).catch(() => [null, []] as [null, Json[]]);
  if (!b) return;
  const open = (own as Json[]).filter((a) => !a.closed && !LOAN_TYPES.includes(a.type)); // loans wait for EMIs (14b)
  const recent = b.recent as string[]; // your latest spends' and refunds' heads, on any device (16a)
  const accounts = new Map((own as Json[]).map((a) => [a.id, a]));
  const heads = new Map((b.heads as Json[]).map((h) => [h.id, h]));
  const spend = type === "spend";
  const v: Json = e
    ? { amount: typedAmount(e.amount, accounts.get(e.account) ?? { currency: "XXX", minor: 2 }), account: e.account, head: e.head, date: e.date, note: e.note ?? "",
        amountHead: e.amount_head ? typedAmount(e.amount_head, heads.get(e.head) ?? { currency: "XXX", minor: 2 }) : "" }
    : { amount: "", account: open.some((a) => a.id === preset?.account) ? preset!.account : open[0]?.id ?? "", head: preset?.head ?? recent.find((id) => heads.has(id)) ?? "", date: todayIso(), note: "", amountHead: "" };
  const set = (k: string) => (ev: Event) => { v[k] = (ev.target as HTMLInputElement).value; app.requestUpdate(); };
  const words = spend ? "spend" : "refund";
  const me = meHex(app);
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const a = accounts.get(v.account);
      const h = heads.get(v.head);
      if (!h) throw new Error("Pick a budget head");
      if (!a) throw new Error("Pick an account");
      const units = parseAmount(String(v.amount), a.minor);
      if (!units || units <= 0) throw new Error(`Type the amount as a number, like ${typedAmount(184250, a)}`);
      const two = a.currency !== h.currency;
      const unitsHead = two ? parseAmount(String(v.amountHead), h.minor) : null;
      if (two && (!unitsHead || unitsHead <= 0)) throw new Error("Type both amounts");
      if (v.date < a.opened) throw new Error(`Pick a day from ${isoDay(a.opened)}, when ${a.name} starts`);
      const note = String(v.note).trim();
      if ([...note].length > NOTE_MAX) throw new Error(`Keep the note to ${NOTE_MAX} characters`);
      const fields: Json = { account: v.account, head: v.head, amount: units, date: v.date, ...(two ? { amount_head: unitsHead } : e?.amount_head ? { amount_head: 0 } : {}), ...(note || e?.note ? { note } : {}) };
      if (e) {
        const changed = Object.fromEntries(Object.entries(fields).filter(([k, x]) => x !== e[k]));
        if (Object.keys(changed).length) await call("editEntry", app.current, type, e.id, changed);
      } else await call("addEntry", app.current, type, fields);
      app.closeSheet();
    });
  };
  const render = (): TemplateResult => {
    const a = accounts.get(v.account);
    const h = heads.get(v.head);
    const two = !!(a && h && a.currency !== h.currency);
    const chips = [...new Set([v.head, ...recent, ...(b.heads as Json[]).map((x) => x.id)].filter((id) => id && heads.has(id)))].slice(0, 3);
    const by = e?.unsent ? "Not sent yet" : e?.by ? `Added by ${e.by === me ? "you" : e.byName ?? "someone"}, ${day(e.at)}` : "";
    return html`<h2 class="title small">${e ? `Edit ${words}` : spend ? "Add spend" : "Refund"}</h2>
      <form @submit=${save} novalidate>
        <label class="amount-field"><span class="cur">${spend ? "" : "+"}${a ? currencySymbol(a.currency) : ""}</span>
          <input class="amt-big" inputmode="decimal" aria-label=${two ? `${spend ? "Out of" : "Into"} ${a!.name}` : "Amount"} .value=${v.amount} @input=${set("amount")} placeholder="0.00" ?autofocus=${!e}></label>
        <div class="chips" role="radiogroup" aria-label="Budget head">${chips.map((id) => html`<label><input type="radio" name="head" .checked=${v.head === id}
          @change=${() => { v.head = id; app.requestUpdate(); }}><span>${heads.get(id)!.name}</span></label>`)}
          <button type="button" class="chip" @click=${() => pickHead(app, b, (id) => { v.head = id; app.openSheet(render); }, () => app.openSheet(render))}>More heads</button></div>
        <div class="group">
          <label class="field"><span>${spend ? "From" : "Into"}</span><select @change=${set("account")}>${open.map((x) => html`<option value=${x.id} ?selected=${x.id === v.account}>${x.name}</option>`)}</select></label>
          ${two ? html`<label class="field"><span>${spend ? "From" : "To"} ${h!.name}</span><input class="amt-in" inputmode="decimal" .value=${v.amountHead} @input=${set("amountHead")} placeholder=${formatAmount(0, h!.currency, h!.minor)}></label>` : nothing}
          <label class="field"><span>When</span><input type="date" .value=${v.date} min=${a?.opened ?? nothing} @input=${set("date")} required></label>
          <label class="field"><span>Note</span><input .value=${v.note} @input=${set("note")}></label>
        </div>
        ${two ? html`<p class="help">The ${a!.type === "card" ? "card" : "account"} and the budget head are in different currencies, so both amounts are asked.</p>` : nothing}
        ${by ? html`<p class="small-note">${by}</p>` : nothing}
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy}>${e ? "Save changes" : `Save ${words}`}</button></div>
        ${app.online ? nothing : html`<p class="small-note">Saved on this ${deviceWord()}. It syncs when you're back online.</p>`}
        ${e && may(app, type, "delete") ? html`<p class="foot-links"><button type="button" class="link danger" @click=${() => app.openSheet(() => html`<h2 class="title small">Delete this ${words}?</h2>
          <p>Its account and its budget head change back. The Log keeps a row saying who deleted it.</p>${error(app.error)}
          <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(render)}>Keep it</button>
            <button class="pill danger" ?disabled=${app.busy} @click=${() => app.run(async () => {
              await call("deleteEntry", app.current, type, e.id);
              app.closeSheet();
            })}>Delete ${words}</button></div>`)}>Delete ${words}</button></p>` : nothing}
      </form>`;
  };
  app.openSheet(render);
}

// Every budget head, by group, with what each has left.
function pickHead(app: App, b: Json, done: (id: string) => void, back: () => void): void {
  app.openSheet(() => html`<h2 class="title small">Pick a budget head</h2>
    ${(b.groups as Json[]).filter((g) => g.heads.length).map((g) => html`<p class="day"><i class="dot ${gc(g)}"></i>${g.name}</p>
      <div class="list">${(g.heads as Json[]).map((h) => html`<button class="pick" @click=${() => done(h.id)}><span>${h.name}</span>
        <span class="amt ${h.balance < 0 ? "over" : ""}">${signed(h.balance, h)} ${h.balance < 0 ? "over" : "left"}</span></button>`)}</div>`)}
    <div class="actions"><button class="pill quiet" @click=${back}>Back</button></div>`);
}

// --- moves: between two heads, or to or from what's not yet given to one. Never changed: deleted and made again --------

export async function moveSheet(app: App, m?: Json, into?: string): Promise<void> {
  const b = await call("budget", app.current).catch(() => null);
  if (!b) return;
  const heads = new Map((b.heads as Json[]).map((h) => [h.id, h]));
  if (m) return moveView(app, { ...m, fromName: m.fromName ?? heads.get(m.from)?.name, toName: m.toName ?? heads.get(m.to)?.name }, heads.get(m.to ?? m.from));
  const v: Json = { amount: "", from: "", to: into ?? (b.heads[0]?.id ?? ""), date: todayIso(), note: "" };
  const set = (k: string) => (ev: Event) => { v[k] = (ev.target as HTMLInputElement).value; app.requestUpdate(); };
  const options = (picked: string) => html`<option value="" ?selected=${!picked}>${NOT_GIVEN}</option>${(b.groups as Json[]).map((g) => html`<optgroup label=${g.name}>
    ${(g.heads as Json[]).map((h) => html`<option value=${h.id} ?selected=${h.id === picked}>${h.name}</option>`)}</optgroup>`)}`;
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const [from, to] = [heads.get(v.from), heads.get(v.to)];
      if (v.from === v.to || (!from && !to)) throw new Error("Pick two different budget heads");
      if (from && to && from.currency !== to.currency) throw new Error("Those budget heads are in different currencies");
      const h = (to ?? from)!;
      const units = parseAmount(String(v.amount), h.minor);
      if (!units || units <= 0) throw new Error(`Type the amount as a number, like ${typedAmount(200000, h)}`);
      const note = String(v.note).trim();
      if ([...note].length > NOTE_MAX) throw new Error(`Keep the note to ${NOTE_MAX} characters`);
      await call("addMove", app.current, { ...(from ? { from: v.from } : {}), ...(to ? { to: v.to } : {}), amount: units, date: v.date, ...(note ? { note } : {}) });
      app.closeSheet();
    });
  };
  app.openSheet(() => {
    const h = heads.get(v.to) ?? heads.get(v.from);
    return html`<h2 class="title small">Move between budget heads</h2>
      <form @submit=${save} novalidate>
        <label class="amount-field"><span class="cur">${h ? currencySymbol(h.currency) : ""}</span>
          <input class="amt-big" inputmode="decimal" aria-label="Amount" .value=${v.amount} @input=${set("amount")} placeholder="0.00" autofocus></label>
        <div class="group">
          <label class="field"><span>From</span><select @change=${set("from")}>${options(v.from)}</select></label>
          <label class="field"><span>Into</span><select @change=${set("to")}>${options(v.to)}</select></label>
          <label class="field"><span>When</span><input type="date" .value=${v.date} @input=${set("date")} required></label>
          <label class="field"><span>Note</span><input .value=${v.note} @input=${set("note")}></label>
        </div>
        ${app.online ? nothing : html`<p class="help">You're offline. Moves need a connection: add it when you're back.</p>`}${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy || !app.online}>Move money</button></div>
      </form>`;
  });
}

function moveView(app: App, m: Json, h: Json | undefined): void {
  const me = meHex(app);
  const by = m.by === me ? "you" : m.byName ?? "someone";
  const view = (): TemplateResult => html`<h2 class="title small">${m.to ? `Into ${m.toName ?? "a budget head"}` : `Out of ${m.fromName ?? "a budget head"}`}</h2>
    <p class="big-amt">${h ? money(m.amount, h) : ""}</p>
    <div class="group"><div class="kv"><span>${m.to ? "From" : "To"}</span><span>${(m.to ? m.fromName : m.toName) ?? NOT_GIVEN}</span></div>
      <div class="kv"><span>When</span><span>${isoDay(m.date)}</span></div>${m.note ? html`<div class="kv"><span>Note</span><span>${m.note}</span></div>` : nothing}</div>
    <p class="small-note">Moved by ${by}${m.at ? `, ${day(m.at)}` : ""}</p>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Close</button></div>
    ${may(app, "move", "delete") ? html`<p class="foot-links"><button class="link danger" @click=${() => app.openSheet(() => html`<h2 class="title small">Delete this move?</h2>
      <p>The money goes back where it came from. The Log keeps a row saying who deleted it.</p>${offline(app, "Moves need")}${error(app.error)}
      <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(view)}>Keep it</button>
        <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${() => app.run(async () => {
          await call("deleteMove", app.current, m.id);
          app.closeSheet();
        })}>Delete move</button></div>`)}>Delete move</button></p>` : nothing}`;
  app.openSheet(view);
}
