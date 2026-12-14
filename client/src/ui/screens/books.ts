// Books: a workspace's accounts by currency, held and owed apart, and each account's page. Adding, editing, closing,
// reopening and deleting one, picking a currency, and the workspace's main currency (build.md, Step 2).
import { html, nothing, type TemplateResult } from "lit";
import type { App } from "../app.ts";
import { call, day, error, type Json, sentence } from "../util.ts";
import { ACCOUNT_TYPES, dayLabel, entryTitle, isoDay, matchRank, owes, reconcileStatus, todayIso, typeIcon, typeLabel, wsName } from "../words.ts";
import { deleteCorrection } from "./reconcile.ts";
import { addList, entrySheet, may, mayAdd, meHex } from "./entries.ts";
import { currencies, currencyName, currencySymbol, formatAmount, minorUnits, parseAmount, regionCurrency, totals } from "../../money.ts";

async function load(app: App): Promise<void> {
  try {
    app.view.accounts = await call("accounts", app.current);
  } catch (e) {
    app.error = sentence(e);
  }
  app.requestUpdate();
}

function accounts(app: App): Json[] | undefined {
  const v = app.view;
  if (v.loaded !== app.generation) {
    v.loaded = app.generation;
    void load(app);
  }
  return v.accounts;
}

const canEdit = (app: App) => app.workspace?.role === "earner";
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const currencyLabel = (c: string) => `${cap(currencyName(c))} (${currencySymbol(c)})`;
// What's owed shows as a positive amount.
const money = (a: Json, units: number = a.balance) => formatAmount(a.side === "owed" ? -units : units, a.currency, a.minor);
const offline = (app: App, what: string) => (app.online ? nothing : html`<p class="help">You're offline. ${what} need a connection: try again when you're back.</p>`);

// Its type, then whether it last matched the bank: balanced on a day, changed since (in the accent), or not yet.
const status = (a: Json, never = "Not reconciled yet") => {
  const s = reconcileStatus(a);
  return s === "changed" ? html`. <span class="next-t">Changed since it balanced</span>` : s === "balanced" ? `. Balanced ${isoDay(a.balancedOn)}` : never ? `. ${never}` : "";
};
const row = (a: Json) => html`<a class="entry" href="/books/${a.id}"><span class="ico neutral"><ib-icon name=${typeIcon(a)}></ib-icon></span>
  <span><span class="what">${a.name}</span><span class="meta">${typeLabel(a)}${a.closed && a.closedAt ? `. Closed ${day(a.closedAt)}` : status(a)}</span></span>
  <span class="amt">${money(a)}</span></a>`;

export function books(app: App): TemplateResult {
  const all = accounts(app);
  if (!all) return html`${error(app.error)}`;
  const add = () => addList(app, () => startAdding(app));
  if (!all.length) {
    return html`<div class="empty"><ib-illustration name="safe"></ib-illustration><h1 class="title">No accounts yet</h1><p>Accounts and their balances appear here.</p>
      ${canEdit(app) ? html`<p><button class="pill" @click=${() => startAdding(app)}>Add an account</button></p>` : nothing}${error(app.error)}</div>`;
  }
  const open = all.filter((a) => !a.closed);
  const closed = all.filter((a) => a.closed);
  const main = app.workspace?.currency;
  const order = (x: string, y: string) => (x === main ? -1 : y === main ? 1 : currencyName(x).localeCompare(currencyName(y)));
  const currencies = [...new Set(open.map((a) => a.currency as string))].sort(order);
  const sums = totals(open as any);
  return html`<div class="head-row"><div><h1 class="title">Books</h1><p class="lede">What ${wsName(app.workspace)} holds and owes</p></div>
      ${mayAdd(app) ? html`<button class="pill add" @click=${add}><ib-icon name="plus"></ib-icon>Add <kbd>N</kbd></button>` : nothing}</div>
    ${currencies.map((c) => {
      const held = open.filter((a) => a.currency === c && a.side === "held");
      const owed = open.filter((a) => a.currency === c && a.side === "owed");
      const t = sums.get(c)!;
      return html`<h2 class="day">${cap(currencyName(c, true))}</h2>
        ${held.length ? html`<h3 class="sub-h">Held</h3><div class="list">${held.map(row)}</div>` : nothing}
        ${owed.length ? html`<h3 class="sub-h">Owed</h3><div class="list">${owed.map(row)}</div>` : nothing}
        <div class="totals"><span>Held</span><span class="amt">${formatAmount(t.held, c, t.minor)}</span><span>Owed</span><span class="amt">${formatAmount(t.owed, c, t.minor)}</span></div>`;
    })}
    ${closed.length ? html`<h2 class="day">Closed</h2><div class="list faded">${closed.map(row)}</div>` : nothing}
    ${error(app.error)}
    ${mayAdd(app) ? html`<button class="pill fab" @click=${add}><ib-icon name="plus"></ib-icon>Add</button>` : nothing}`;
}

// --- one account ---------------------------------------------------------------------------------------------------

export function account(app: App): TemplateResult {
  const all = accounts(app);
  if (!all) return html`${error(app.error)}`;
  const a = all.find((x) => x.id === app.path.split("/")[2]);
  if (!a) return html`<h1 class="title">Not in Books</h1><p class="lede">This account isn't in ${wsName(app.workspace)} any more. <a class="link" href="/books">Books</a></p>`;
  const reopen = () => app.run(() => call("reopenAccount", app.current, a.id));
  const v = app.view;
  if (v.entriesFor !== `${a.id}:${app.generation}`) {
    v.entriesFor = `${a.id}:${app.generation}`;
    void call("accountEntries", app.current, a.id).then((rows: Json[]) => { v.entries = rows; app.requestUpdate(); }, (e: unknown) => { app.error = sentence(e); app.requestUpdate(); });
  }
  const entries = (v.entries ?? []) as Json[];
  const days = new Map<string, Json[]>();
  for (const e of entries) days.set(e.date, [...(days.get(e.date) ?? []), e]);
  const adding = !a.closed && (may(app, "transfer") || may(app, "income"));
  const reconciling = !a.closed && may(app, "reconcile");
  const lede = a.closed && a.closedAt ? `. Closed ${day(a.closedAt)}` : reconcileStatus(a) === "balanced" ? `. Last balanced ${isoDay(a.balancedOn)}` : status(a, "");
  const corrections = (a.corrections ?? []) as Json[];
  return html`<a class="back" href="/books"><ib-icon name="back"></ib-icon>Books</a>
    <h1 class="title">${a.name}</h1>
    <p class="lede">${typeLabel(a)}, in ${currencyName(a.currency, true)}${lede}</p>
    <p class="big-amt">${money(a)}</p>
    ${corrections.map((c) => html`<div class="cause"><b>Includes a correction</b><p><span class="amt ${c.amount > 0 && a.side !== "owed" ? "in" : ""}">${signedMoney(a, c.amount)}</span> on ${isoDay(c.date)}, when the cause wasn't found. If it turns up, delete the correction and reconcile again.</p>
      <button class="link" @click=${() => document.getElementById(`entry-${c.id}`)?.scrollIntoView({ block: "center" })}>See the correction</button></div>`)}
    ${reconciling || adding ? html`<p class="row-l">${reconciling ? html`<a class="pill" href="/books/${a.id}/reconcile">Reconcile</a>` : nothing}
      ${adding ? html`<button class="pill ${reconciling ? "quiet" : ""}" @click=${() => addList(app, () => {}, a)}>Add</button>` : nothing}</p>` : nothing}
    ${a.closed && canEdit(app) ? html`<p class="row-l"><button class="pill quiet" ?disabled=${app.busy || !app.online} @click=${reopen}>Reopen account</button></p>${offline(app, "Accounts")}` : nothing}
    ${[...days].map(([date, list]) => html`<p class="day">${isoDay(date)}</p><div class="list">${list.map((e) => entryRow(app, a, e))}</div>`)}
    <p class="day">${isoDay(a.opened)}</p>
    <div class="list"><div class="entry"><span class="ico neutral"><ib-icon name=${typeIcon(a)}></ib-icon></span>
      <span><span class="what">Starting balance</span><span class="meta">Its history starts here</span></span><span class="amt">${money(a, a.opening)}</span></div></div>
    ${canEdit(app) && !a.closed ? html`<p class="foot-links"><button class="link" @click=${() => accountSheet(app, a)}>Edit account</button>
      <button class="link" @click=${() => closeSheet(app, a)}>Close account</button>
      ${a.hasEntries ? nothing : html`<button class="link danger" @click=${() => deleteSheet(app, a)}>Delete account</button>`}</p>` : nothing}
    ${error(app.error)}`;
}

const signedMoney = (a: Json, units: number) => `${units > 0 ? "+" : ""}${formatAmount(Math.abs(units), a.currency, a.minor)}`;

// One entry on an account's page: what it was, and what it added to this account. Tapping opens it, if your role may edit
// it; a correction opens only to be deleted. An entry changed since the account balanced says who changed it, and when.
function entryRow(app: App, a: Json, e: Json): TemplateResult {
  const me = meHex(app);
  const who = (id: string, name: string | null) => (id === me ? "you" : name ?? "someone");
  const by = e.by && e.by !== me ? `. By ${e.byName ?? "someone"}` : "";
  const isChanged = !!a.balancedSeq && e.changedSeq > a.balancedSeq;
  const tag = (isChanged ? e.changedBy !== me && e.changedByIsUsername : e.by && e.by !== me && e.byIsUsername) ? html`<span class="tag">Username</span>` : nothing;
  const changed = isChanged ? `. Changed by ${who(e.changedBy, e.changedByName)} ${dayLabel(e.changedAt).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase()).replace(/^(\d)/, "on $1")}` : "";
  const meta = e.type === "transfer" ? `Transfer${changed ? "" : ", not spend"}${changed || by}`
    : e.type === "correction" ? `${e.note || "The cause wasn't found"}${by}`
    : `Income${e.whose === me ? ", yours" : ""}${changed || by}`;
  const amount = html`<span class="amt ${e.moved > 0 ? "in" : ""}">${signedMoney(a, e.moved)}</span>`;
  const inner = html`<span class="ico neutral"><ib-icon name=${e.type === "transfer" ? "swap" : e.type === "correction" ? "tick" : "in"}></ib-icon></span>
    <span><span class="what">${entryTitle(e)}</span>${tag}<span class="meta">${meta}${e.note && e.type !== "correction" ? `. ${e.note}` : ""}</span></span>${amount}`;
  if (e.type === "correction") {
    return !a.closed && may(app, "correction", "delete")
      ? html`<button class="entry" id="entry-${e.id}" @click=${() => deleteCorrection(app, a, { id: e.id, amount: e.moved })}>${inner}</button>`
      : html`<div class="entry" id="entry-${e.id}">${inner}</div>`;
  }
  return !a.closed && may(app, e.type, "update")
    ? html`<button class="entry" @click=${() => void entrySheet(app, e.type, e)}>${inner}</button>`
    : html`<div class="entry">${inner}</div>`;
}

function closeSheet(app: App, a: Json): void {
  const close = () => app.run(async () => {
    await call("closeAccount", app.current, a.id);
    app.closeSheet();
  });
  app.openSheet(() => html`<h2 class="title small">Close ${a.name}?</h2>
    <p>It leaves the lists you pick from. Its entries and their history stay, and so does everything about it in the Log.</p>
    ${a.balance === 0 ? html`<p class="dim">Its balance is ${money(a)}. You can reopen it from Books.</p>`
      : html`<p class="dim">Its balance is ${money(a)}. Only an account at ${formatAmount(0, a.currency, a.minor)} can be closed: move the money out first.</p>`}
    ${offline(app, "Accounts")}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep it open</button>
      <button class="pill" ?disabled=${app.busy || !app.online || a.balance !== 0} @click=${close}>Close account</button></div>`);
}

function deleteSheet(app: App, a: Json): void {
  const remove = () => app.run(async () => {
    await call("deleteAccount", app.current, a.id);
    app.closeSheet();
    app.go("/books");
  });
  app.openSheet(() => html`<h2 class="title small">Delete ${a.name}?</h2>
    <p>It has no entries, so nothing else changes. It leaves Books for good.</p>
    <p class="dim">The Log keeps a line saying it was added and deleted.</p>
    ${offline(app, "Accounts")}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep it</button>
      <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${remove}>Delete account</button></div>`);
}

// --- adding and editing ----------------------------------------------------------------------------------------------

// Add, or N on a laptop: the main currency first, if the workspace has none yet.
export function startAdding(app: App): void {
  if (app.workspace?.currency) accountSheet(app);
  else mainCurrencySheet(app, (main) => accountSheet(app, undefined, main));
}

// main: the workspace's main currency, when it was set a moment ago and the app hasn't read it back yet.
function accountSheet(app: App, a?: Json, main = app.workspace?.currency as string): void {
  const v: Json = a
    ? { type: a.type, own_type: a.own_type ?? "", owed: a.owed === true, name: a.name, currency: a.currency, amount: plain(a), opened: a.opened }
    : { type: "savings", own_type: "", owed: false, name: "", currency: main, amount: "", opened: todayIso() };
  // Types named before are chips like the others (agreed); "Your own type" names a new one.
  const owns = new Map<string, boolean>();
  for (const x of (app.view.accounts ?? []) as Json[]) if (x.type === "own" && x.own_type && !owns.has(x.own_type)) owns.set(x.own_type, x.owed === true);
  v.naming = v.type === "own" && !owns.has(v.own_type);
  const set = (k: string) => (e: Event) => (v[k] = (e.target as HTMLInputElement).value);
  const pick = (type: string, own?: string) => {
    v.type = type;
    v.naming = type === "own" && own === undefined;
    if (own !== undefined) [v.own_type, v.owed] = [own, owns.get(own)];
    else if (v.naming) [v.own_type, v.owed] = ["", false];
    app.requestUpdate();
  };
  const save = (e: SubmitEvent) => {
    e.preventDefault();
    void app.run(async () => {
      const name = String(v.name).trim();
      if (!name) throw new Error("Give the account a name");
      if ([...name].length > 60) throw new Error("Keep the name to 60 characters");
      if (v.type === "own" && !String(v.own_type).trim()) throw new Error("Name your type");
      if ([...String(v.own_type).trim()].length > 30) throw new Error("Keep the type to 30 characters");
      if (!v.opened) throw new Error("Pick the day its balance is from");
      const minor = a ? a.minor : minorUnits(v.currency);
      const units = parseAmount(String(v.amount || "0"), minor);
      if (units === null) throw new Error(`Type the balance as a number, like ${formatAmount(12000000, v.currency, 2).replace(/[^\d,.]/g, "")}`);
      const fields: Json = { name, type: v.type, opening: owes(v.type, v.owed) ? -units : units, opened: v.opened };
      if (v.type === "own") Object.assign(fields, { own_type: String(v.own_type).trim(), owed: v.owed });
      if (a) {
        const changed = Object.fromEntries(Object.entries(fields).filter(([k, x]) => a[k] !== x));
        if (Object.keys(changed).length) await call("editAccount", app.current, a.id, changed);
      } else {
        await call("addAccount", app.current, { ...fields, currency: v.currency });
      }
      app.closeSheet();
    });
  };
  const render = (): TemplateResult => {
    const owed = owes(v.type, v.owed);
    return html`<h2 class="title small">${a ? "Edit account" : "Add an account"}</h2>
      <form @submit=${save} novalidate>
        <div class="chips" role="radiogroup" aria-label="Type">${ACCOUNT_TYPES.filter(([key]) => key !== "own").map(([key, label]) =>
          html`<label><input type="radio" name="type" .checked=${v.type === key} @change=${() => pick(key)}><span>${label}</span></label>`)}
          ${[...owns.keys()].map((own) => html`<label><input type="radio" name="type" .checked=${v.type === "own" && !v.naming && v.own_type === own} @change=${() => pick("own", own)}><span>${own}</span></label>`)}
          <label><input type="radio" name="type" .checked=${v.naming} @change=${() => pick("own")}><span>Your own type</span></label></div>
        ${v.naming ? html`<div class="group"><label class="field"><span>Type</span><input .value=${v.own_type} @input=${set("own_type")} required></label></div>
          <div class="seg own-side" role="radiogroup" aria-label="Held or owed">
            <label><input type="radio" name="side" .checked=${!v.owed} @change=${() => { v.owed = false; app.requestUpdate(); }}><span>Money you hold</span></label>
            <label><input type="radio" name="side" .checked=${v.owed} @change=${() => { v.owed = true; app.requestUpdate(); }}><span>Money you owe</span></label></div>` : nothing}
        <div class="group">
          <label class="field"><span>Name</span><input .value=${v.name} @input=${set("name")} required ?autofocus=${!a}></label>
          ${a ? nothing : html`<div class="field"><span>Currency</span><span class="line"><span>${currencyLabel(v.currency)}</span>
            <button type="button" class="link" @click=${() => pickCurrency(app, (c) => { v.currency = c; app.openSheet(render); }, () => app.openSheet(render))}>Change</button></span></div>`}
          <label class="field"><span>${owed ? "Owed on that day" : "Balance on the day you start"}</span><input class="amt-in" inputmode="decimal" .value=${v.amount} @input=${set("amount")} placeholder=${formatAmount(0, v.currency, a ? a.minor : minorUnits(v.currency))}></label>
          <label class="field"><span>That day</span><input type="date" .value=${v.opened} @input=${set("opened")} required></label>
          ${a ? html`<div class="field ro"><span>Currency</span><span class="line">${currencyLabel(a.currency)}</span></div>` : nothing}
        </div>
        <p class="help">${a ? "The currency can't change. For another, add an account." : "Take it from a statement or the bank's app."}</p>
        ${offline(app, "Accounts")}${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy || !app.online}>${a ? "Save changes" : "Add account"}</button></div>
      </form>`;
  };
  app.openSheet(render);
}

// The opening balance as it was typed: positive, owed or held.
function plain(a: Json): string {
  const units = a.side === "owed" ? -a.opening : a.opening;
  return formatAmount(units, a.currency, a.minor).replace(/[^\d,.−]/g, "");
}

// --- currencies --------------------------------------------------------------------------------------------------------

// Every currency the browser knows, found by name, symbol or code: exact matches, then word starts, then the rest, each
// by name. The main currency sits at the top until something's typed.
function pickCurrency(app: App, done: (c: string) => void, back: () => void): void {
  const all = currencies().map((c) => ({ c, name: cap(currencyName(c)), symbol: currencySymbol(c) }));
  const main = app.workspace?.currency;
  const v = { q: "" };
  const marked = (text: string, q: string) => {
    const i = text.toLowerCase().indexOf(q.trim().toLowerCase());
    return q.trim() && i >= 0 ? html`${text.slice(0, i)}<mark>${text.slice(i, i + q.trim().length)}</mark>${text.slice(i + q.trim().length)}` : text;
  };
  app.openSheet(() => {
    const q = v.q;
    const ranked = q.trim()
      ? all.map((x) => ({ x, r: Math.min(...[x.name, x.symbol, x.c].map((t) => matchRank(q, t) ?? 9)) })).filter((m) => m.r < 9)
        .sort((m, n) => m.r - n.r || m.x.name.localeCompare(n.x.name)).map((m) => m.x)
      : [...all].sort((x, y) => (x.c === main ? -1 : y.c === main ? 1 : x.name.localeCompare(y.name)));
    return html`<h2 class="title small">Currency</h2>
      <label class="search"><ib-icon name="search"></ib-icon><input type="search" aria-label="Find a currency" .value=${q} autofocus
        @input=${(e: Event) => { v.q = (e.target as HTMLInputElement).value; app.requestUpdate(); }}></label>
      <div class="curlist">${ranked.map((x) => html`<button type="button" @click=${() => done(x.c)}><span>${marked(x.name, q)}</span>
        <span class="dim">${x.symbol === x.c ? x.c : `${x.symbol} ${x.c}`}</span></button>`)}</div>
      <div class="actions"><button type="button" class="pill quiet" @click=${back}>Back</button></div>`;
  });
}

// A workspace's main currency: asked when it's first needed. A household's is pre-filled from the personal workspace's,
// a personal one's from the browser's region.
export function mainCurrencySheet(app: App, then?: (main: string) => void): void {
  const personal = app.workspaces.find((w) => w.kind === "personal");
  const fromPersonal = app.workspace?.kind === "household" ? (personal?.currency as string | null) : null;
  const v: Json = { currency: fromPersonal ?? regionCurrency(navigator.language), changed: false };
  const use = () => app.run(async () => {
    await call("setMainCurrency", app.current, v.currency);
    app.closeSheet();
    then?.(v.currency); // passed on: a refresh already under way may not have it yet
  });
  const render = (): TemplateResult => html`<h2 class="title small">${wsName(app.workspace)}'s main currency</h2>
    <p class="dim">New accounts start in it, and each one can use another. Totals are kept apart by currency, and nothing is converted.</p>
    <div class="group"><div class="field"><span>Main currency</span><span class="line"><span>${v.currency ? currencyLabel(v.currency) : "None picked yet"}</span>
      <button type="button" class="link" @click=${() => pickCurrency(app, (c) => { v.currency = c; v.changed = true; app.openSheet(render); }, () => app.openSheet(render))}>${v.currency ? "Change" : "Pick one"}</button></span></div></div>
    ${v.currency && !v.changed ? html`<p class="help">${fromPersonal ? `The same as ${wsName(personal)}'s.` : "Picked from this browser's region."}</p>` : nothing}
    ${offline(app, "Accounts")}${error(app.error)}
    <div class="actions"><button class="pill wide" ?disabled=${!v.currency || app.busy || !app.online} @click=${use}>${v.currency ? `Use ${currencyName(v.currency)}` : "Use it"}</button></div>`;
  app.openSheet(render);
}
