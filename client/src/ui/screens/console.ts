// The editor of the SQL console (step 6, part 4, 12). It is CodeMirror with:
// - colors for the SQLite words.
// - the names of tables and columns, which CodeMirror completes.
// - ⌘ Enter to run the query (only the highlighted part, if there is one).
// - Format.
// The app loads this file only when the console opens. A deployment without
// the console does not serve this file (TALLYBOUND_SQL_CONSOLE).

import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from '@codemirror/commands';
import {sql, SQLite} from '@codemirror/lang-sql';
import {
  bracketMatching,
  defaultHighlightStyle,
  syntaxHighlighting,
} from '@codemirror/language';
import {EditorState} from '@codemirror/state';
import {EditorView, keymap, lineNumbers, placeholder} from '@codemirror/view';
import {format} from 'sql-formatter';
import type {ConsoleTable} from '../../sqldocs.ts';

export type Editor = {
  selected(): string;
  set(text: string): void;
  insert(text: string): void;
  format(): void;
  destroy(): void;
};

/**
 * Format an SQL query.
 *
 * The function keeps the Metabase `{{tags}}` and `[[optional parts]]`. During
 * the format, they are names and comments that sql-formatter does not change.
 *
 * @param text - The query.
 * @returns The formatted query.
 */
export function formatSql(text: string): string {
  const tags: string[] = [];
  const held = text
    .replace(/\{\{[^}]*\}\}/g, t => `ib_tag_${tags.push(t) - 1}_`)
    .replace(/\[\[/g, '/*ib[[*/')
    .replace(/\]\]/g, '/*ib]]*/');
  const out = format(held, {
    language: 'sqlite',
    keywordCase: 'upper',
    tabWidth: 2,
  });
  return out
    .replace(/\/\*ib\[\[\*\//g, '[[')
    .replace(/\/\*ib\]\]\*\//g, ']]')
    .replace(/ib_tag_(\d+)_/g, (match, i: string) => tags[Number(i)]);
}

const THEME = EditorView.theme({
  '&': {
    minHeight: '180px',
    fontSize: '14px',
    background: 'var(--sheet)',
    color: 'var(--ink)',
    borderRadius: 'var(--r-group)',
  },
  '&.cm-focused': {outline: '2px solid var(--acc)', outlineOffset: '-1px'},
  '.cm-scroller': {fontFamily: 'var(--mono)', minHeight: '180px'},
  '.cm-gutters': {
    background: 'var(--paper)',
    color: 'var(--ink-2)',
    border: 'none',
  },
  '.cm-tooltip-autocomplete': {fontFamily: 'var(--mono)'},
});

// CodeMirror writes its styles into a <style> tag, and the CSP of the app
// blocks it. A constructed sheet with the same text replaces it, because the
// CSP allows a constructed sheet. A shadow root can also work, but the
// selection in Firefox does not work correctly in a shadow root.
const sheet = new CSSStyleSheet();
let watching = false;
/**
 * Copy the text of all the <style> tags into the constructed sheet.
 *
 * The function also monitors the head of the page. When the head changes, the
 * function copies the text again.
 */
function mirrorStyles(): void {
  sheet.replaceSync(
    [...document.head.querySelectorAll('style')]
      .map(x => x.textContent ?? '')
      .join('\n')
  );
  if (!document.adoptedStyleSheets.includes(sheet))
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  if (!watching)
    new MutationObserver(mirrorStyles).observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  watching = true;
}

/**
 * Make the SQL editor in an element.
 *
 * @param parent - The element that holds the editor.
 * @param o - The text, the tables for completion, and the callbacks. The
 *   editor calls `onRun` for ⌘ Enter, and `onChange` for each change of the
 *   text.
 * @returns The functions that control the editor.
 */
export function mountEditor(
  parent: HTMLElement,
  o: {
    doc: string;
    tables: ConsoleTable[];
    onRun: () => void;
    onChange: (text: string) => void;
  }
): Editor {
  const schema = Object.fromEntries(
    o.tables.map(t => [t.name, t.columns.map(c => c.name)])
  );
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: o.doc,
      extensions: [
        lineNumbers(),
        history(),
        bracketMatching(),
        closeBrackets(),
        autocompletion(),
        sql({dialect: SQLite, schema, upperCaseKeywords: true}),
        syntaxHighlighting(defaultHighlightStyle, {fallback: true}),
        placeholder('select … from entries'),
        THEME,
        keymap.of([
          {
            key: 'Mod-Enter',
            run: () => {
              o.onRun();
              return true;
            },
          },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          ...completionKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of(u => {
          if (u.docChanged) o.onChange(u.state.doc.toString());
        }),
        EditorView.contentAttributes.of({'aria-label': 'SQL'}),
      ],
    }),
  });
  mirrorStyles();
  /**
   * Replace all the text of the editor.
   *
   * @param text - The new text.
   * @returns Undefined. `EditorView.dispatch` gives no value.
   */
  const replace = (text: string) =>
    view.dispatch({
      changes: {from: 0, to: view.state.doc.length, insert: text},
    });
  return {
    selected: () =>
      view.state.selection.ranges
        .map(r => view.state.sliceDoc(r.from, r.to))
        .join('\n')
        .trim(),
    set: replace,
    insert: text => {
      view.dispatch(view.state.replaceSelection(text));
      view.focus();
    },
    format: () => replace(formatSql(view.state.doc.toString())),
    destroy: () => view.destroy(),
  };
}
