// The Log (build.md, Step 2): everything in a workspace, newest first, as this device holds it. A dot marks what others
// did since the Log was last shown here. Filters by kind, account and person, and search from one letter, in any script:
// exact matches, then word starts, then the rest, newest first in each. It all runs on the device.
import { html, nothing, type TemplateResult } from "lit";
import type { App } from "../app.ts";
import { call, error, type Json, sentence } from "../util.ts";
import { dayLabel, incomeKind, initial, isoDay, matchRank, roleLabel, todayIso, wsName } from "../words.ts";
import { currencyName, formatAmount } from "../../money.ts";
import { addList, entrySheet, may, mayAdd, meHex } from "./entries.ts";
import { startAdding } from "./books.ts";
import { termsChange } from "./loans.ts";

const PAGE = 100;
const KIND_FILTERS: [key: string, label: string, types: string[]][] = [
  ["", "All kinds", []], ["transfer", "Transfers", ["transfer", "moved"]], ["income", "Income", ["income"]], ["correction", "Corrections", ["correction"]],
  ["account", "Accounts", ["account", "workspace", "reconcile", "shared"]], ["member", "Members", ["member"]],
];

async function load(app: App): Promise<void> {
  try {
    const [log, own, members] = await Promise.all([call("log", app.current), call("accounts", app.current), call("memberAccounts", app.current)]);
    const accounts = [...own, ...members.map((m: Json) => ({ ...m, name: m.label }))]; // members' accounts by what Home calls them
    Object.assign(app.view, { log, accounts, seen: app.view.seen ?? log.seen });
    void call("markLogSeen", app.current, log.applied); // the dot stays for this visit, then clears
  } catch (e) {
    app.error = sentence(e);
  }
  app.requestUpdate();
}

export function log(app: App): TemplateResult {
  const v = app.view;
  if (v.loaded !== app.generation) {
    v.loaded = app.generation;
    Object.assign(v, { q: v.q ?? "", kind: v.kind ?? "", account: v.account ?? "", person: v.person ?? "", shown: v.shown ?? PAGE });
    void load(app);
  }
  if (!v.log) return html`${error(app.error)}`;
  const me = meHex(app);
  const { rows, names } = v.log as { rows: Json[]; names: Json };
  const add = () => addList(app, () => startAdding(app));
  const fab = mayAdd(app) ? html`<button class="pill fab" @click=${add}><ib-icon name="plus"></ib-icon>Add</button>` : nothing;
  if (!rows.length) {
    return html`<div class="empty"><ib-illustration name="safe"></ib-illustration><h1 class="title">Nothing here yet</h1>
      <p>What anyone in ${wsName(app.workspace)} adds or changes shows up here.</p>${error(app.error)}</div>${fab}`;
  }
  const accounts = new Map((v.accounts as Json[]).map((a) => [a.id, a]));
  const who = (id: string) => (id === me ? "you" : names[id]?.name ?? "someone");
  if (v.saidFor !== v.log) { // each row's words once per load, not on every keystroke
    v.saidFor = v.log;
    v.said = new Map(rows.map((r) => [r, describe(r, accounts, who, v.log.roles, app)]));
    v.searchable = new Map();
  }
  const said = v.said as Map<Json, Words>;
  const searchable = (r: Json): string[] => v.searchable.get(r) ?? v.searchable.set(r, searchWords(r, said.get(r)!, accounts, names)).get(r);
  const types = KIND_FILTERS.find((k) => k[0] === v.kind)![2];
  const people = [...new Set(rows.map((r) => r.by))];
  let list = rows.filter((r) => said.get(r)!.meta && (!types.length || types.includes(r.type))
    && (!v.account || [r.fields?.from, r.fields?.to, r.fields?.account, r.type === "account" || r.type === "shared" ? r.id : null].includes(v.account))
    && (!v.person || r.by === v.person || r.member === v.person));
  const q = String(v.q).trim();
  if (q) {
    const ranked = list.map((r) => ({ r, rank: Math.min(...searchable(r).map((w) => matchRank(q, w) ?? 9)) })).filter((x) => x.rank < 9);
    list = ranked.sort((a, b) => a.rank - b.rank || b.r.seq - a.r.seq).map((x) => x.r);
  }
  // Opened at one change (from a notification): far enough down to show it, then scrolled to it.
  const at = location.hash.match(/^#log-(\d+)$/)?.[1];
  const index = at ? list.findIndex((r) => r.seq === Number(at)) : -1;
  if (index >= v.shown) v.shown = index + 1;
  if (at && v.scrolled !== at) {
    v.scrolled = at;
    requestAnimationFrame(() => document.getElementById(`log-${at}`)?.scrollIntoView({ block: "center" }));
  }
  const shown = list.slice(0, v.shown);
  const set = (k: string) => (e: Event) => { v[k] = (e.target as HTMLInputElement).value; v.shown = PAGE; app.requestUpdate(); };
  let last = "";
  return html`<div class="head-row"><div><h1 class="title">Log</h1><p class="lede">Everything in ${wsName(app.workspace)}, newest first</p></div>
      ${mayAdd(app) ? html`<button class="pill add" @click=${add}><ib-icon name="plus"></ib-icon>Add <kbd>N</kbd></button>` : nothing}</div>
    <div class="findbar">
      <label class="search"><ib-icon name="search"></ib-icon><input id="log-search" type="search" aria-label="Search the Log" placeholder="Search the Log" .value=${v.q} @input=${set("q")}><kbd>/</kbd></label>
      <select class="fchip" aria-label="Kind" @change=${set("kind")}>${KIND_FILTERS.map(([key, label]) => html`<option value=${key} ?selected=${v.kind === key}>${label}</option>`)}</select>
      <select class="fchip" aria-label="Account" @change=${set("account")}><option value="">All accounts</option>${[...accounts.values()].map((a) => html`<option value=${a.id} ?selected=${v.account === a.id}>${a.name}</option>`)}</select>
      <select class="fchip" aria-label="Person" @change=${set("person")}><option value="">Everyone</option>${people.map((p) => html`<option value=${p} ?selected=${v.person === p}>${p === me ? "You" : `${names[p]?.name ?? "A member"}${names[p]?.username ? " (username)" : ""}`}</option>`)}</select>
    </div>
    ${q ? html`<p class="help" role="status">${list.length ? `${list.length} found` : "Nothing found"}</p>` : nothing}
    ${shown.map((r) => {
      const label = q ? "" : dayLabel(r.at);
      const head = label && label !== last ? html`<p class="day">${label}</p>` : nothing;
      last = label || last;
      return html`${head}${logRow(app, r, said.get(r)!, r.seq > v.seen && r.by !== me, me, names, q)}`;
    })}
    ${list.length > shown.length ? html`<p><button class="pill quiet wide" @click=${() => { v.shown += PAGE; app.requestUpdate(); }}>Show older</button></p>` : nothing}
    ${error(app.error)}${fab}`;
}

type Words = { title: string; meta: string; amount: string; cls: string; note: string };

function logRow(app: App, r: Json, w: Words, dot: boolean, me: string | null, names: Json, q: string): TemplateResult {
  const face = r.type === "member" ? (names[r.member]?.name ?? "?") : r.by === me ? "Y" : (names[r.by]?.name ?? "?");
  const tagged = [r.type === "member" ? r.member : null, r.by].some((id) => id && id !== me && names[id]?.username); // a name the server supplied
  const live = ["transfer", "income"].includes(r.type) && r.action !== "delete" && !r.gone;
  const edit = live && may(app, r.type, "update")
    ? () => void entrySheet(app, r.type, { ...r.now, id: r.id, by: r.addedBy, at: r.addedAt, byName: names[r.addedBy]?.name, byIsUsername: names[r.addedBy]?.username })
    : null;
  const inner = html`<span class="face ${r.by === me ? "me" : ""}">${initial(face)}</span>
    <span><span class="what">${dot ? html`<i class="nd" aria-label="New"></i>` : nothing}${marked(w.title, q)}</span>${tagged ? html`<span class="tag">Username</span>` : nothing}
      <span class="meta">${w.meta}${w.note ? html`. Note: ${marked(w.note, q)}` : nothing}</span></span>
    <span class="amt ${w.cls}">${w.amount}</span>`;
  return edit ? html`<button class="item log-row" id="log-${r.seq}" @click=${edit}>${inner}</button>` : html`<div class="item log-row" id="log-${r.seq}">${inner}</div>`;
}

// Underlines what was searched for, as Currency does.
function marked(text: string, q: string): TemplateResult | string {
  const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  return i >= 0 ? html`${text.slice(0, i)}<mark>${text.slice(i, i + q.length)}</mark>${text.slice(i + q.length)}` : text;
}

const money = (units: number, a: Json | undefined) => (a ? formatAmount(units, a.currency, a.minor) : "");

// A row's words: the entry first, then what happened to it and who did it.
function describe(r: Json, accounts: Map<string, Json>, who: (id: string) => string, roles: Json, app: App): Words {
  const f = r.fields ?? {};
  const by = who(r.by);
  const out: Words = { title: "", meta: "", amount: "", cls: "", note: f.note ?? "" };
  const dated = f.date && f.date !== todayIso(new Date(r.at)) ? `. Dated ${isoDay(f.date)}` : "";
  const name = (id: string) => accounts.get(id)?.name ?? "An account";
  if (r.type === "transfer" || r.type === "income") {
    const transfer = r.type === "transfer";
    const from = accounts.get(transfer ? f.from : f.account);
    out.title = transfer ? (accounts.get(f.from)?.member ? `From ${name(f.from)}` : `To ${name(f.to)}`) : incomeKind(f.kind);
    out.amount = `${transfer ? "" : "+"}${money(f.amount, from)}`;
    out.cls = r.action === "delete" ? "gone-amt" : transfer ? "" : "in";
    const kind = transfer ? "Transfer" : "Income";
    out.meta = r.action === "create" ? `${kind}, added by ${by}` : r.action === "delete" ? `${kind}, deleted by ${by}` : `Changed by ${by}`;
    if (r.action === "update" && r.was.amount !== undefined) out.meta += `. Was ${transfer ? "" : "+"}${money(r.was.amount, from)}`;
    out.meta += dated;
  } else if (r.type === "correction") {
    const a = accounts.get(f.account);
    out.title = name(f.account);
    out.amount = `${f.amount > 0 ? "+" : "−"}${money(Math.abs(f.amount), a)}`;
    out.cls = r.action === "delete" ? "gone-amt" : f.amount > 0 ? "in" : "";
    out.meta = (r.action === "delete" ? `Correction, deleted by ${by}` : `Correction, by ${by}`) + dated;
  } else if (r.type === "reconcile") {
    out.title = name(f.account);
    out.meta = `Reconciled by ${by}: balanced on ${isoDay(f.date)}`;
  } else if (r.type === "account") {
    out.title = f.name;
    if (r.action === "create") out.meta = `Account, added by ${by}`;
    else if (r.action === "delete") out.meta = `Deleted by ${by}`;
    else if (r.changed.includes("closed")) out.meta = f.closed ? `Closed by ${by}` : `Reopened by ${by}`;
    else if (r.changed.includes("terms")) out.meta = termsChange(by, r.was.terms, f.terms, f);
    else out.meta = `Account changed by ${by}`;
  } else if (r.type === "shared") {
    // A member's account Home can use: only its owner shares, stops or renames it.
    const home = wsName(app.workspace);
    const By = by === "you" ? "You" : by;
    out.title = accounts.get(r.id)?.name ?? `${by === "you" ? "Your" : `${by}'s`} ${f.name}`;
    out.meta = r.action === "share" ? `${By} let ${home} use it` : r.action === "stop" ? `${By} stopped letting ${home} use it` : `Renamed by ${by}. Was ${r.was.name}`;
  } else if (r.type === "moved") {
    // The owner's copy of a household transfer: written by their own device, so it says who recorded it there.
    const a = accounts.get(f.account);
    out.title = `${f.amount < 0 ? "Moved to" : "Moved from"} ${f.where}`;
    out.amount = `${f.amount > 0 ? "+" : ""}${money(Math.abs(f.amount), a)}`;
    out.cls = r.action === "delete" ? "gone-amt" : f.amount > 0 ? "in" : "";
    const recorder = f.recorded_by === meHex(app) ? "you" : f.recorded_by_name ?? "someone";
    out.meta = r.action === "create" ? `Copied from ${f.where}. Recorded by ${recorder}` : r.action === "delete" ? `Deleted in ${f.where}` : `Changed in ${f.where}`;
  } else if (r.type === "workspace") {
    const home = wsName(app.workspace);
    out.title = home;
    if (r.action === "update" && r.was.name !== undefined && r.changed.includes("name")) out.meta = `${home} renamed by ${by}: was ${r.was.name}`;
    else if (r.changed.includes("currency")) out.meta = `Main currency set to ${currencyName(f.currency, true)}, by ${by}`;
    // else: a household being made says nothing here, and stays out
  } else if (r.type === "member") {
    out.title = who(r.member) === "you" ? "You" : who(r.member);
    const role = r.role ? roleLabel({ preset: ["earner", "spender", "viewer"].includes(r.role), name: roles[r.role] ?? r.role }) : "";
    out.meta = r.action === "join" ? `Joined as ${role}` : r.action === "role" ? `Now ${role}, changed by ${by}` : r.action === "leave" ? "Left" : `Removed by ${by}`;
  }
  return out;
}

// What search looks through: the row's words, its note, account and people's names, its kind, and amounts by digits.
function searchWords(r: Json, w: Words, accounts: Map<string, Json>, names: Json): string[] {
  const f = r.fields ?? {};
  const ids = [f.from, f.to, f.account, r.type === "account" ? r.id : null].filter(Boolean);
  return [w.title, w.meta, w.note, ...ids.map((id) => accounts.get(id)?.name ?? ""), names[r.by]?.name ?? "", names[r.member]?.name ?? "",
    r.type, w.amount.replace(/[^\d.]/g, ""), f.amount_to ? String(f.amount_to) : ""].filter(Boolean);
}
