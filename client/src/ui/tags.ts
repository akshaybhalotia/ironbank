// Tags on an entry's sheet (step 6, part 2; 9b): typed freely, suggested from those already used, each opening its page (8a).
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from './app.ts';
import {call} from './util.ts';
import {normTag, TAGS_MAX} from '../content.ts';
import * as readers from '../check.ts';

export type Tagged = {tags: string[]; tagText: string};

// Every tag in use here, most used first, for suggestions; [] if it can't be had.
export const usedTags = (app: App): Promise<string[]> =>
  call('tags', app.current).then(
    x => x.map(t => t.tag),
    () => []
  );

// What's typed, added as a tag; true if one was.
function addTyped(v: Tagged, text = v.tagText): boolean {
  const t = normTag(text);
  v.tagText = '';
  if (!t || v.tags.includes(t) || v.tags.length >= TAGS_MAX) return false;
  v.tags = [...v.tags, t];
  return true;
}

// The tags a sheet saves: what's listed, and what's still typed. Only sent when there are some, or were.
export function tagsToSave(
  v: Tagged,
  was?: {tags?: unknown}
): {tags?: string[]} {
  addTyped(v);
  return v.tags.length || (Array.isArray(was?.tags) && was.tags.length)
    ? {tags: v.tags}
    : {};
}

export function tagField(app: App, v: Tagged, used: string[]): TemplateResult {
  const typed = normTag(v.tagText);
  const offer = used
    .filter(t => !v.tags.includes(t) && (!typed || t.startsWith(typed)))
    .slice(0, 6);
  const key = (e: KeyboardEvent) => {
    if (![',', ';', 'Enter'].includes(e.key) || !v.tagText.trim()) return;
    e.preventDefault();
    addTyped(v);
    app.requestUpdate();
  };
  const open = (t: string) => {
    app.closeSheet();
    app.go(`/analytics/tags/${encodeURIComponent(t)}`);
  };
  return html`<div class="tagbox">
    ${
      v.tags.length
        ? html`<div class="chips tags" aria-label="Tags">${v.tags.map(
            t => html`<span class="tagchip"><button type="button" class="link" title="Open #${t}" @click=${() => open(t)}>#${t}</button>
      <button type="button" class="x" aria-label="Take off #${t}" @click=${() => {
        v.tags = v.tags.filter(x => x !== t);
        app.requestUpdate();
      }}>×</button></span>`
          )}</div>`
        : nothing
    }
    <label class="field"><span>Tags</span><input aria-label="Add a tag" placeholder=${v.tags.length >= TAGS_MAX ? `${TAGS_MAX} is the most` : 'Type, then Enter'} .value=${v.tagText}
      ?disabled=${v.tags.length >= TAGS_MAX} @input=${(e: Event) => {
        v.tagText = readers.elementOf(e.target, HTMLInputElement).value;
        app.requestUpdate();
      }} @keydown=${key}></label>
    ${
      offer.length
        ? html`<div class="chips" aria-label="Suggested tags">${offer.map(
            t =>
              html`<button type="button" class="chip" @click=${() => {
                addTyped(v, t);
                app.requestUpdate();
              }}>#${t}</button>`
          )}</div>`
        : nothing
    }
  </div>`;
}
