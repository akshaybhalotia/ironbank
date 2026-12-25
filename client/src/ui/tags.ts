// The tags on the sheet of an entry (step 6, part 2, and 9b).
// - A person can type any tag.
// - The sheet suggests the tags that are already in use.
// - Each tag opens its page (8a).
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from './app.ts';
import {call} from './util.ts';
import {normTag, TAGS_MAX} from '../content.ts';
import * as readers from '../check.ts';

export type Tagged = {tags: string[]; tagText: string};

/**
 * Get all the tags in use in the current workspace, for suggestions.
 *
 * @param app - The app.
 * @returns The tags, the most used first, or [] if the app cannot get them.
 */
export const usedTags = (app: App): Promise<string[]> =>
  call('tags', app.current).then(
    x => x.map(t => t.tag),
    () => []
  );

/**
 * Add the typed text as a tag, and remove the typed text from the field.
 *
 * @param v - The tags and the typed text of the sheet.
 * @param text - The text to add. The default is the typed text.
 * @returns True if the function added a tag.
 */
function addTyped(v: Tagged, text = v.tagText): boolean {
  const t = normTag(text);
  v.tagText = '';
  if (!t || v.tags.includes(t) || v.tags.length >= TAGS_MAX) return false;
  v.tags = [...v.tags, t];
  return true;
}

/**
 * Get the tags that a sheet saves: the tags in the list, and the typed text.
 *
 * The result has the tags only if there are tags now, or if there were tags
 * before.
 *
 * @param v - The tags and the typed text of the sheet.
 * @param was - The item before the change, if there is one.
 * @returns The tags, or an empty object if there are no tags now and there
 *   were no tags before.
 */
export function tagsToSave(
  v: Tagged,
  was?: {tags?: unknown}
): {tags?: string[]} {
  addTyped(v);
  return v.tags.length || (Array.isArray(was?.tags) && was.tags.length)
    ? {tags: v.tags}
    : {};
}

/**
 * Show the tag field of a sheet: the tags, the input and the suggestions.
 *
 * @param app - The app.
 * @param v - The tags and the typed text of the sheet.
 * @param used - The tags in use, the most used first.
 * @returns The field.
 */
export function tagField(app: App, v: Tagged, used: string[]): TemplateResult {
  const typed = normTag(v.tagText);
  const offer = used
    .filter(t => !v.tags.includes(t) && (!typed || t.startsWith(typed)))
    .slice(0, 6);
  /**
   * Add the typed text as a tag when the person types a comma, a semicolon or
   * Enter.
   *
   * @param e - The key event.
   */
  const key = (e: KeyboardEvent) => {
    if (![',', ';', 'Enter'].includes(e.key) || !v.tagText.trim()) return;
    e.preventDefault();
    addTyped(v);
    app.requestUpdate();
  };
  /**
   * Close the sheet and go to the page of a tag.
   *
   * @param t - The tag.
   */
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
        v.tagText = readers.fieldValue(e.target);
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
