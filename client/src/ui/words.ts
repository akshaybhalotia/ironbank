// What the screens say and check, as plain functions with no page or engine behind them, so unit tests can run them
// in Node: wording for codes and dates, the recovery-code check, role descriptions, and device names.
export type Json = Record<string, any>;

// An engine or server message as a sentence.
export function sentence(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  const s = m.charAt(0).toUpperCase() + m.slice(1);
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

// "7 Dec", or "7 Dec 2025" when it isn't this year.
export function day(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", ...(d.getFullYear() !== new Date(now).getFullYear() && { year: "numeric" }) };
  return d.toLocaleDateString("en-GB", opts);
}

// --- accounts and codes ----------------------------------------------------------------------------------------

const USERNAME = /^[a-z0-9][a-z0-9_.-]{2,39}$/;

// Usernames as the server takes them (accounts/views.py): what's wrong with one, or "".
export const usernameProblem = (name: string): string =>
  USERNAME.test(name) ? "" : "A username is 3 to 40 characters: letters, digits, '.', '_' or '-', starting with a letter or digit";

export const codeGroups = (code: string): string[] => code.split("-");

// Crockford base32 forgives case, spaces and dashes, I and L for 1, and O for 0.
export const plainCode = (s: string): string => s.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");

// Sign-up's check that the code was saved: each picked group (0-based) typed as shown.
export const groupsMatch = (code: string, picks: number[], typed: string[]): boolean => picks.every((g, i) => plainCode(typed[i] ?? "") === codeGroups(code)[g]);

// Two different groups of eight, in order.
export function pickGroups(random = Math.random): number[] {
  const first = Math.floor(random() * 8);
  const second = (first + 1 + Math.floor(random() * 7)) % 8;
  return [first, second].sort((a, b) => a - b);
}

// --- workspaces ------------------------------------------------------------------------------------------------

export const wsName = (w: Json | undefined): string => w?.name ?? (w?.kind === "personal" ? "Personal" : "A household");
export const initial = (name: string): string => name.trim().charAt(0).toUpperCase() || "?";

// --- roles -----------------------------------------------------------------------------------------------------

export const PRESETS: Record<string, string> = {
  earner: "Everything, including members, roles and income",
  spender: "Adds, edits and deletes spends and refunds",
  viewer: "Sees everything, changes nothing",
};
export const KINDS: [entity: string, label: string][] = [["spend", "Spends"], ["refund", "Refunds"]];
export const ACTIONS: [action: string, label: string][] = [["create", "Add"], ["update", "Edit"], ["delete", "Delete"]];

export const roleLabel = (r: Json): string => (r.preset ? r.name.charAt(0).toUpperCase() + r.name.slice(1) : r.name);

// What a role may do, in words: a preset's line, or a custom role's scopes.
export function describeRole(r: Json): string {
  if (r.preset) return PRESETS[r.id];
  const parts = KINDS.map(([entity, label]) => {
    const can = ACTIONS.filter(([action]) => r.scopes.includes(`${entity}:${action}`)).map(([, l]) => l.toLowerCase());
    return can.length ? `${can.join(", ")} ${label.toLowerCase()}` : "";
  }).filter(Boolean);
  return parts.length ? `Your own role: ${parts.join("; ")}` : "Your own role: sees everything, changes nothing";
}

// --- devices ---------------------------------------------------------------------------------------------------

export const deviceIcon = (name: string): string => (/phone/i.test(name) ? "phone" : /tablet|ipad/i.test(name) ? "tablet" : "laptop");

export function since(iso: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60000);
  if (minutes < 1) return "just now";
  if (minutes === 1) return "1 minute ago";
  if (minutes < 60) return `${minutes} minutes ago`;
  return `at ${new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}

export function lastUsed(iso: string, now = Date.now()): string {
  const days = Math.floor((now - Date.parse(iso)) / 86400000);
  if (days < 1) return "Last used today";
  if (days < 30) return `Last used ${day(Date.parse(iso), now)}`;
  if (days < 60) return "Last used a month ago";
  return `Last used ${Math.floor(days / 30)} months ago`;
}

// --- when something's off ------------------------------------------------------------------------------------------

// The server stored a change it should have refused (rules 1-3): what each check means, in plain words.
const PROBLEMS: Record<string, string> = {
  malformed: "isn't in a format ironbank reads",
  unknown_version: "uses a format this app doesn't know",
  wrong_workspace: "belongs to another workspace",
  device_not_current: "came from a device that had been signed out",
  bad_signature: "was altered after it was signed",
  not_allowed: "was made by someone whose role doesn't allow it",
  seen_seq_ahead: "claims to have seen changes that came after it",
  stale_epoch: "was locked with an old key",
  device_seq_gap: "follows a change from the same device that's missing",
  replayed: "is a copy of one already applied",
};

export const problemLine = (seq: number, verdict: string): string => `Change ${seq} ${PROBLEMS[verdict] ?? `was refused (${verdict})`}.`;

// One of your changes that didn't count: what it was, and why.
const ENTITIES: Record<string, string> = { workspace: "the household's name", profile: "your name", spend: "a spend", refund: "a refund" };
const WHY: Record<string, string> = {
  not_allowed: "Your role no longer allows this",
  no_such_entity: "It was deleted on another device first",
  not_deletable: "That can't be deleted",
  stale_epoch: "The household's keys changed before it synced",
  unreadable: "It couldn't be read",
};

export function changeTitle(a: Json, workspace: string): string {
  const thing = ENTITIES[a.entity_type] ?? `a ${a.entity_type ?? "change"}`;
  const how = a.action === "update" ? `An edit to ${thing}` : a.action === "delete" ? `Deleting ${thing}` : thing.charAt(0).toUpperCase() + thing.slice(1);
  return `${how} in ${workspace}`;
}

export const changeWhy = (code: string): string => WHY[code] ?? "It wasn't allowed any more";
