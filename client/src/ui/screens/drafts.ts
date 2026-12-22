// Drafts (step 5, part 1): every change to the budget's money goes through one (3b). A draft shows the whole budget for
// its month, changed heads marked, with the check at the top (round 2); comparing; making it live (13a).
import { html, nothing, type TemplateResult } from "lit";
import type { App } from "../app.ts";
import { call, error, type Json, loadOnce, offline, sentence } from "../util.ts";
import { isoDay, localDay, monthOf, monthWord } from "../words.ts";
import { formatAmount, parseAmount, typedAmount, currencySymbol } from "../../money.ts";
import { NAME_MAX, NOTE_MAX, SHARES } from "../../content.ts";
import { monthEnd } from "../../months.ts";
import { may, meHex } from "./entries.ts";

const money = (units: number, c: Json) => formatAmount(units, c.currency, c.minor);
const pct = (part: number) => `${(part / 100).toLocaleString("en-GB", { maximumFractionDigits: 2 })}%`;
const dayOf = (at: number | null) => isoDay(localDay(at ? new Date(at) : new Date()));
const draftPath = (id: string) => `/budget/drafts/${id}`;

// What a draft plans for a head, in words: "₹14,000.00 a month", "₹6,00,000.00 by December 2027".
export function planWords(h: Json, p: Json): string {
  if (h.kind === "target") return p.by ? `${money(p.target ?? 0, h)} by ${monthOf(p.by)}` : money(p.target ?? 0, h);
  if (h.kind === "yearly") return `${money(p.amount ?? 0, h)} a year`;
  if (h.kind === "years") return `${money(p.amount ?? 0, h)} every ${p.every || h.every || 2} years`;
  return `${money(p.amount ?? 0, h)} a month`;
}

const ANSWERS: Record<string, string> = { pause: "Stops until something's spent", raise: "Target raised", stop: "Stops", rest: "Gets the rest", more_time: "Given more time" };

// "Plan January" (11b): next month's draft if there's one, the list if there are several, or a new one.
export function planNext(app: App, b: Json, head?: string): void {
  if (!b.month) return;
  const mine = (b.drafts as Json[]).filter((d) => d.month === b.month.nextStart);
  if (mine.length === 1) return app.go(draftPath(mine[0].id) + (head ? `#${head}` : ""));
  if (mine.length > 1) return app.go("/budget/drafts");
  startSheet(app, b.month.nextStart, head);
}

function startSheet(app: App, month: string, head?: string): void {
  const v = { reason: "", month: month.slice(0, 7) };
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      if (!v.reason.trim()) throw new Error("Give it a reason, like Salary hike");
      const id = await call("startDraft", app.current, `${v.month}-${month.slice(8, 10)}`, v.reason.trim(), localDay());
      app.closeSheet();
      app.go(draftPath(id) + (head ? `#${head}` : ""));
    });
  };
  app.openSheet(() => html`<h2 class="title small">Plan ${monthWord(v.month)}</h2>
    <form @submit=${save} novalidate><div class="group">
      <label class="field"><span>Reason</span><input maxlength=${NAME_MAX} .value=${v.reason} placeholder="Salary hike" autofocus @input=${(e: Event) => { v.reason = (e.target as HTMLInputElement).value; }}></label>
      <label class="field"><span>From</span><input type="month" min=${month.slice(0, 7)} .value=${v.month} @input=${(e: Event) => { v.month = (e.target as HTMLInputElement).value || month.slice(0, 7); }}></label></div>
      <p class="help">A copy of what's live then. Nothing changes until it's made live.</p>
      ${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy}>Start the draft</button></div>
    </form>`);
}

// --- the list ----------------------------------------------------------------------------------------------------

export function draftsScreen(app: App): TemplateResult {
  const v = app.view;
  loadOnce(v, app, () => void Promise.all([call("drafts", app.current, localDay()), call("budget", app.current, localDay())]).then(([d, b]) => {
    Object.assign(v, { list: d, budget: b });
    app.requestUpdate();
  }, (e: unknown) => { app.error = sentence(e); app.requestUpdate(); }));
  const back = html`<a class="back" href="/budget"><ib-icon name="back"></ib-icon>Budget</a><h1 class="title">Drafts</h1>`;
  if (!may(app, "draft")) return html`${back}<p class="lede">Drafts are earners' plans for the budget.</p>`;
  if (!v.list) return html`${back}${error(app.error)}`;
  const who = (u: string) => (u === meHex(app) ? "you" : v.list.names[u]?.name ?? "a member");
  const rows = v.list.drafts as Json[];
  return html`${back}
    ${rows.length ? html`<div class="list">${rows.map((d) => html`<a class="item" href=${draftPath(d.id)}><span><span class="what">${d.reason}</span>
      <span class="meta">${d.live ? `Made live ${dayOf(d.live.at)} by ${who(d.live.by)}, from ${monthWord(d.name)}. ${d.changes} ${d.changes === 1 ? "change" : "changes"}`
        : `From ${monthWord(d.name)}. ${d.changes} ${d.changes === 1 ? "change" : "changes"}. Started by ${who(d.by)}, ${dayOf(d.at)}${d.behind ? ". Fallen behind" : ""}`}</span></span><span></span></a>`)}</div>`
      : html`<p class="lede">No drafts yet. A draft is how the budget's amounts, shares, targets and expected income change.</p>`}
    <p class="row-l"><button class="pill quiet" @click=${() => startSheet(app, v.list.next)}>New draft</button></p>${error(app.error)}`;
}

// --- one draft ---------------------------------------------------------------------------------------------------

function loadDraft(app: App, id: string, against: string | null = null): Json | undefined {
  const v = app.view;
  if (v.draftKey !== `${id}:${against}:${app.generation}`) {
    v.draftKey = `${id}:${against}:${app.generation}`;
    void call("draft", app.current, id, against, localDay()).then((d: Json) => { v.draft = d; app.requestUpdate(); }, (e: unknown) => { app.error = sentence(e); app.requestUpdate(); });
  }
  return v.draft?.id === id ? v.draft : undefined;
}

const changedOnly = (app: App) => html`<div class="seg" role="radiogroup" aria-label="Show">
    <label><input type="radio" name="show" .checked=${!app.view.only} @change=${() => { app.view.only = false; app.requestUpdate(); }}><span>Everything</span></label>
    <label><input type="radio" name="show" .checked=${!!app.view.only} @change=${() => { app.view.only = true; app.requestUpdate(); }}><span>Changes only</span></label></div>`;

function check(d: Json): TemplateResult {
  const c = { currency: d.currency, minor: d.minor };
  const x = d.check;
  const cell = (what: string, live: number | null, now: number | null) => html`<div>${what}<span class="amt">${live !== null && live !== now ? html`<s class="was">${money(live, c)}</s> ` : nothing}${now === null ? "Not set" : money(now, c)}</span></div>`;
  const left = (e: number | null, h: number) => (e === null ? null : e - h);
  return html`<div class="split draft-check">
    ${x.expected ? cell("Expected", x.expected.live, x.expected.draft) : nothing}
    ${cell("Heads get", x.heads.live, x.heads.draft)}
    ${x.expected ? cell("Left", left(x.expected.live, x.heads.live), left(x.expected.draft, x.heads.draft)) : nothing}</div>
    <p class="help">Each month, from ${monthWord(d.name)}.</p>`;
}

export function draftScreen(app: App): TemplateResult {
  const id = app.path.split("/")[3];
  const d = loadDraft(app, id);
  const back = html`<a class="back" href="/budget/drafts"><ib-icon name="back"></ib-icon>Drafts</a>`;
  if (!d) return html`${back}${error(app.error)}`;
  const earner = may(app, "draft") && !d.live;
  const who = (u: string) => (u === meHex(app) ? "you" : d.names[u]?.name ?? "a member");
  const c = { currency: d.currency, minor: d.minor };
  const only = !!app.view.only;
  const open = location.hash.slice(1);
  if (open && earner && app.view.opened !== open) {
    app.view.opened = open;
    const h = (d.groups as Json[]).flatMap((g) => g.heads).find((x: Json) => x.id === open);
    if (h) queueMicrotask(() => headSheet(app, d, h));
  }
  const row = (h: Json) => html`<button class="kv draft-row ${h.changed ? "changed" : ""}" ?disabled=${!earner} @click=${() => headSheet(app, d, h)}>
      <span>${h.name}<span class="meta">${h.answer ? `${ANSWERS[h.answer.choice] ?? "Answered"}. ` : ""}${h.note ?? ""}</span></span>
      <span class="amt">${h.changed && planWords(h, h.live) !== planWords(h, h.draft) ? html`<s class="was">${planWords(h, h.live)}</s> ` : nothing}${planWords(h, h.draft)}</span></button>`;
  const groups = (d.groups as Json[]).map((g): Json => ({ ...g, heads: (g.heads as Json[]).filter((h) => !only || h.changed) })).filter((g) => g.heads.length);
  const x = d.check;
  const ratioWords = (list: Json[] | null) => (list ?? []).map((s) => `${who(s.member) === "you" ? "You" : who(s.member)} ${pct(s.part)}`).join(", ") || "Not set";
  return html`${back}<h1 class="title">${d.reason}</h1>
    <p class="lede">From ${monthWord(d.name)}. ${d.live ? `Made live ${dayOf(d.live.at)} by ${who(d.live.by)}.` : `Started by ${who(d.by)}.`}
      ${earner ? html`<button class="link" @click=${() => editSheet(app, d)}>Edit</button>` : nothing}</p>
    ${d.behind ? html`<div class="notice"><i></i><p>${d.behind.reason} was made live from ${monthWord(d.behind.name)} after this draft was started. This draft's own changes stay.</p>
      ${earner ? html`<button class="link" @click=${() => app.run(() => call("bringUpToDate", app.current, d.id))}>Bring it up to date</button>` : nothing}</div>` : nothing}
    ${(d.later as Json[]).map((m) => html`<div class="notice quiet"><i></i><p>${m.reason} is live from ${monthWord(m.name)}: from then, its amounts hold.</p></div>`)}
    ${d.started && !d.live ? html`<div class="notice"><i></i><p>${monthWord(d.name)} has started. Move this draft to a later month to make it live.</p></div>` : nothing}
    ${check(d)}
    <p class="row-l">${changedOnly(app)}</p>
    ${groups.map((g) => html`<section class="grp g-${g.colour ?? "neutral"}"><h2>${g.name}</h2><div class="group">${(g.heads as Json[]).map(row)}</div></section>`)}
    ${x.expected && (!only || x.expected.changed) ? html`<p class="sub-h">Income</p><div class="group"><button class="kv draft-row ${x.expected.changed ? "changed" : ""}" ?disabled=${!earner} @click=${() => expectedSheet(app, d)}>
      <span>Expected income</span><span class="amt">${x.expected.changed && x.expected.live !== null ? html`<s class="was">${money(x.expected.live, c)}</s> ` : nothing}${x.expected.draft === null ? "Not set" : money(x.expected.draft, c)}</span></button></div>` : nothing}
    ${x.ratio && (!only || x.ratio.changed) ? html`<p class="sub-h">Shared</p><div class="group"><button class="kv draft-row ${x.ratio.changed ? "changed" : ""}" ?disabled=${!earner} @click=${() => ratioSheet(app, d)}>
      <span>Home's ratio</span><span class="amt">${x.ratio.changed ? html`<s class="was">${ratioWords(x.ratio.live)}</s> ` : nothing}${ratioWords(x.ratio.draft)}</span></button></div>` : nothing}
    ${only && !d.changes ? html`<p class="help">Nothing changed yet. Tap a budget head to change it.</p>` : nothing}
    ${error(app.error)}
    <div class="actions"><a class="pill quiet" href="${draftPath(d.id)}/compare">Compare</a>${earner ? html`<button class="pill" ?disabled=${!d.changes} @click=${() => liveSheet(app, d)}>Make live</button>` : nothing}</div>
    ${earner ? html`<p class="foot-links"><button class="link danger" @click=${() => deleteSheet(app, d)}>Delete draft</button></p>` : nothing}`;
}

// A budget head in a draft: only what a draft carries (17a): its money, its own shares in Home, and a note.
function headSheet(app: App, d: Json, h: Json): void {
  const p = h.draft;
  const unit = (n: number | undefined) => (n ? formatAmount(n, h.currency, h.minor).replace(/[^\d.,]/g, "") : "");
  const v: Json = { amount: unit(h.kind === "target" ? p.target : p.amount), by: (p.by ?? "").slice(0, 7), note: h.note ?? "",
    pcts: Object.fromEntries(((p.shares ?? []) as Json[]).map((s) => [s.member, String(s.part / 100)])) };
  const set = (k: string) => (e: Event) => { v[k] = (e.target as HTMLInputElement).value; };
  const who = (u: string) => (u === meHex(app) ? "You" : d.names[u]?.name ?? "A member");
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const n = parseAmount(v.amount, h.minor);
      if (n === null || n < 0) throw new Error(`Type the amount as a number, like ${typedAmount(1200000, h)}`);
      const plan: Json = { note: v.note.trim() };
      if (h.kind === "target") {
        if (!/^\d{4}-\d{2}$/.test(v.by)) throw new Error("Pick the month to reach it by");
        Object.assign(plan, { target: n, by: monthEnd(v.by) });
      } else plan.amount = n;
      if (h.own) {
        const shares = d.members.map((m: string) => ({ member: m, part: Math.round(Number(v.pcts[m] ?? 0) * 100) }));
        if (shares.some((s: Json) => !(s.part >= 0)) || shares.reduce((t: number, s: Json) => t + s.part, 0) !== SHARES) throw new Error("Shares need to add up to 100%");
        plan.shares = shares.filter((s: Json) => s.part > 0);
      }
      await call("planHead", app.current, d.id, h.id, plan);
      app.closeSheet();
    });
  };
  app.openSheet(() => html`<h2 class="title small">${h.name}</h2>
    <form @submit=${save} novalidate>
      <label class="amount-field"><span class="cur">${currencySymbol(h.currency)}</span><input class="amt-big" inputmode="decimal" aria-label=${h.kind === "target" ? "Target" : "Amount"} .value=${v.amount} @input=${set("amount")} placeholder="0.00" autofocus></label>
      <p class="help">${h.kind === "target" ? "Target" : h.kind === "yearly" ? "A year" : h.kind === "years" ? `Every ${h.draft.every || 2} years` : "A month"}, from ${monthWord(d.name)}. ${monthWord(d.prev)} keeps ${planWords(h, h.live)}.</p>
      <div class="group">
        ${h.kind === "target" ? html`<label class="field"><span>By</span><input type="month" .value=${v.by} @input=${set("by")}></label>` : nothing}
        ${h.own ? d.members.map((m: string) => html`<label class="field"><span>${who(m)}</span><span class="line"><input inputmode="decimal" .value=${v.pcts[m] ?? "0"}
          @input=${(e: Event) => { v.pcts[m] = (e.target as HTMLInputElement).value; }}><span class="dim">%</span></span></label>`) : nothing}
        <label class="field"><span>Note</span><input maxlength=${NOTE_MAX} .value=${v.note} @input=${set("note")} placeholder="Why it changes"></label></div>
      ${h.answer ? html`<p class="help">${ANSWERS[h.answer.choice] ?? "Answered"}, from ${monthWord(d.name)}: its target's answer.</p>` : nothing}
      <p class="help">Its name and group change on its own page, at once.</p>
      ${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
        ${h.changed && !h.answer ? html`<button type="button" class="pill quiet" @click=${() => app.run(async () => { await call("unplanHead", app.current, d.id, h.id); app.closeSheet(); })}>As live</button>` : nothing}
        <button class="pill" ?disabled=${app.busy}>Done</button></div>
    </form>`);
}

function expectedSheet(app: App, d: Json): void {
  const c = { currency: d.currency, minor: d.minor };
  const v = { amount: d.check.expected.draft ? formatAmount(d.check.expected.draft, c.currency, c.minor).replace(/[^\d.,]/g, "") : "" };
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const n = parseAmount(v.amount, c.minor);
      if (!n || n <= 0) throw new Error(`Type the amount as a number, like ${typedAmount(12000000, c)}`);
      await call("editDraft", app.current, d.id, { expected: n === d.check.expected.live ? 0 : n }, localDay());
      app.closeSheet();
    });
  };
  app.openSheet(() => html`<h2 class="title small">Expected income</h2>
    <form @submit=${save} novalidate>
      <label class="amount-field"><span class="cur">${currencySymbol(c.currency)}</span><input class="amt-big" inputmode="decimal" aria-label="Expected income" .value=${v.amount} @input=${(e: Event) => { v.amount = (e.target as HTMLInputElement).value; }} placeholder="0.00" autofocus></label>
      <p class="help">Each month, from ${monthWord(d.name)}.</p>${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy}>Done</button></div>
    </form>`);
}

function ratioSheet(app: App, d: Json): void {
  const now = (d.check.ratio.draft ?? []) as Json[];
  const v: Json = { pcts: Object.fromEntries(d.members.map((m: string) => [m, String((now.find((s) => s.member === m)?.part ?? 0) / 100)])) };
  const who = (u: string) => (u === meHex(app) ? "You" : d.names[u]?.name ?? "A member");
  const save = () => app.run(async () => {
    const shares = d.members.map((m: string) => ({ member: m, part: Math.round(Number(v.pcts[m] ?? 0) * 100) })).filter((s: Json) => s.part > 0);
    if (shares.some((s: Json) => !(s.part > 0)) || shares.reduce((t: number, s: Json) => t + s.part, 0) !== SHARES) throw new Error("Shares need to add up to 100%");
    await call("editDraft", app.current, d.id, { ratio: shares }, localDay());
    app.closeSheet();
  });
  app.openSheet(() => html`<h2 class="title small">Home's ratio</h2>
    <div class="group">${d.members.map((m: string) => html`<label class="field"><span>${who(m)}</span><span class="line"><input inputmode="decimal" .value=${v.pcts[m]}
      @input=${(e: Event) => { v.pcts[m] = (e.target as HTMLInputElement).value; }}><span class="dim">%</span></span></label>`)}</div>
    <p class="help">Adds up to 100%. From ${monthWord(d.name)}.</p>${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy} @click=${save}>Done</button></div>`);
}

function editSheet(app: App, d: Json): void {
  const v = { reason: d.reason as string, month: (d.month as string).slice(0, 7) };
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      if (!v.reason.trim()) throw new Error("Give it a reason");
      await call("editDraft", app.current, d.id, { reason: v.reason.trim(), ...(v.month !== d.month.slice(0, 7) ? { month: `${v.month}-${d.month.slice(8, 10)}` } : {}) }, localDay());
      app.closeSheet();
    });
  };
  app.openSheet(() => html`<h2 class="title small">Edit draft</h2>
    <form @submit=${save} novalidate><div class="group">
      <label class="field"><span>Reason</span><input maxlength=${NAME_MAX} .value=${v.reason} @input=${(e: Event) => { v.reason = (e.target as HTMLInputElement).value; }}></label>
      <label class="field"><span>From</span><input type="month" .value=${v.month} @input=${(e: Event) => { v.month = (e.target as HTMLInputElement).value || v.month; }}></label></div>
      ${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy}>Save</button></div>
    </form>`);
}

function deleteSheet(app: App, d: Json): void {
  app.openSheet(() => html`<h2 class="title small">Delete ${d.reason}?</h2><p>Its changes go with it. What's live stays as it is.</p>${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
      <button class="pill danger" ?disabled=${app.busy} @click=${() => app.run(async () => { await call("deleteDraft", app.current, d.id); app.closeSheet(); app.go("/budget/drafts"); })}>Delete draft</button></div>`);
}

// The confirm (13a): what changes, from when; an earner, online.
function liveSheet(app: App, d: Json): void {
  const c = { currency: d.currency, minor: d.minor };
  const heads = (d.groups as Json[]).flatMap((g) => g.heads).filter((h: Json) => h.changed);
  const x = d.check;
  app.openSheet(() => html`<h2 class="title small">Make ${d.reason} live?</h2>
    <div class="group">${heads.map((h: Json) => html`<div class="kv"><span>${h.name}</span><span class="amt">${planWords(h, h.live) !== planWords(h, h.draft) ? html`<s class="was">${planWords(h, h.live)}</s> ` : nothing}${h.answer ? ANSWERS[h.answer.choice] : planWords(h, h.draft)}</span></div>`)}
      ${x.expected?.changed ? html`<div class="kv"><span>Expected income</span><span class="amt">${x.expected.live !== null ? html`<s class="was">${money(x.expected.live, c)}</s> ` : nothing}${money(x.expected.draft, c)}</span></div>` : nothing}
      ${x.ratio?.changed ? html`<div class="kv"><span>Home's ratio</span><span class="amt">Changed</span></div>` : nothing}</div>
    <p class="small-note">From the start of ${monthWord(d.name)}. ${monthWord(d.prev)} stays as it is.${d.household ? " Everyone sees it in the Log; the other earners are told." : ""}</p>
    ${offline(app, "Making it live needs")}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
      <button class="pill" ?disabled=${app.busy || !app.online} @click=${() => app.run(async () => { await call("makeLive", app.current, d.id, localDay()); app.closeSheet(); })}>Make live</button></div>`);
}

// --- comparing (12a; 5a in round 2) ----------------------------------------------------------------------------------

export function compareScreen(app: App): TemplateResult {
  const id = app.path.split("/")[3];
  const v = app.view;
  loadOnce(v, app, () => void call("drafts", app.current, localDay()).then((l: Json) => { v.list = l; app.requestUpdate(); }, () => {}));
  const d = loadDraft(app, id, v.against ?? null);
  const back = html`<a class="back" href=${draftPath(id)}><ib-icon name="back"></ib-icon>${d?.reason ?? "Draft"}</a>`;
  if (!d) return html`${back}${error(app.error)}`;
  const c = { currency: d.currency, minor: d.minor };
  const only = !!v.only;
  const others = ((v.list?.drafts ?? []) as Json[]).filter((x) => x.id !== id && !x.live);
  const vs = d.against ? d.against.reason : "live";
  const diff = (h: Json) => h.perMonth.draft - h.perMonth.live;
  const sign = (n: number, cur: Json) => (n ? `${n > 0 ? "+" : "−"}${money(Math.abs(n), cur)}` : "");
  const groups = (d.groups as Json[]).map((g): Json => ({ ...g, heads: (g.heads as Json[]).filter((h) => !only || h.changed) })).filter((g) => g.heads.length);
  const x = d.check;
  const table = html`<div class="numbers lap-b"><table><thead><tr><th>Budget head</th><th></th><th>${d.against ? d.against.reason : "Live"}</th><th>This draft</th><th>A month</th></tr></thead>
    <tbody>${groups.map((g) => html`<tr><td colspan="5"><b>${g.name}</b></td></tr>${(g.heads as Json[]).map((h) => html`<tr><td>${h.name}${h.changed ? " ✱" : ""}</td><td></td>
      <td>${planWords(h, h.live)}</td><td>${planWords(h, h.draft)}</td><td>${sign(diff(h), h)}</td></tr>`)}`)}</tbody>
    <tfoot><tr><th>What budget heads get</th><th></th><th>${money(x.heads.live, c)}</th><th>${money(x.heads.draft, c)}</th><th>${sign(x.heads.draft - x.heads.live, c)}</th></tr></tfoot></table></div>`;
  const list = html`<div class="ph-b">${groups.map((g) => html`<section class="grp g-${g.colour ?? "neutral"}"><h2>${g.name}</h2><div class="group">${(g.heads as Json[]).map((h) => html`<div class="kv ${h.changed ? "changed" : ""}">
      <span>${h.name}${diff(h) ? html`<span class="meta">${sign(diff(h), h)} a month</span>` : nothing}</span>
      <span class="amt">${h.changed && planWords(h, h.live) !== planWords(h, h.draft) ? html`<s class="was">${planWords(h, h.live)}</s> ` : nothing}${planWords(h, h.draft)}</span></div>`)}</div></section>`)}</div>`;
  return html`${back}<h1 class="title">${d.reason}, compared with ${vs}</h1><p class="lede">From ${monthWord(d.name)}.</p>
    ${check(d)}
    <p class="row-l">${changedOnly(app)}
      ${others.length ? html`<label class="field inline"><span>Compare with</span><select @change=${(e: Event) => { v.against = (e.target as HTMLSelectElement).value || null; app.requestUpdate(); }}>
        <option value="" ?selected=${!v.against}>What's live</option>${others.map((o) => html`<option value=${o.id} ?selected=${v.against === o.id}>${o.reason}</option>`)}</select></label>` : nothing}</p>
    ${table}${list}${error(app.error)}`;
}
