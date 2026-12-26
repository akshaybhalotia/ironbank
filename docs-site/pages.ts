// Copy the pages of the user guide (../user-docs) into the content folder of Starlight, before `astro build`.
// A link in a page starts at the root of the guide, for example /books/accounts. The copy puts the base
// (DOCS_BASE, for example /docs) before it, and a slash after the path. The copy also stops if sidebar.json and the pages do not agree.
import {cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, relative} from 'node:path';

const pages = '../user-docs';
const content = 'src/content/docs';
const base = (process.env.DOCS_BASE ?? '/docs').replace(/\/$/, '');

/**
 * List the MDX files in a folder and its subfolders.
 *
 * @param dir - The folder.
 * @returns The paths of the files.
 */
function mdx(dir: string): string[] {
  return readdirSync(dir, {withFileTypes: true}).flatMap(e =>
    e.isDirectory() ? mdx(join(dir, e.name)) : e.name.endsWith('.mdx') ? [join(dir, e.name)] : []
  );
}

/**
 * Give a link of a page the base, and a slash at the end of its path, as the built pages have.
 * A link to an index page goes to its folder.
 *
 * @param _ - The whole link target, with its brackets.
 * @param path - The path after the first slash.
 * @param anchor - The anchor, with its "#", if there is one.
 * @returns The new link target.
 */
function link(_: string, path: string, anchor?: string): string {
  const folder = path.replace(/(^|\/)index$/, '$1').replace(/([^/])$/, '$1/');
  return `](${base}/${folder}${anchor ?? ''})`;
}

rmSync(content, {recursive: true, force: true});
const found = mdx(pages).sort();
for (const file of found) {
  const to = join(content, relative(pages, file));
  mkdirSync(dirname(to), {recursive: true});
  writeFileSync(to, readFileSync(file, 'utf8').replace(/\]\(\/([^)#\s]*)(#[^)\s]*)?\)/g, link));
}
mkdirSync('public', {recursive: true});
cpSync(join(pages, 'favicon.png'), 'public/favicon.png');
mkdirSync('src/assets', {recursive: true});
cpSync(join(pages, 'logo.svg'), 'src/assets/logo.svg');

const listed: string[] = JSON.parse(readFileSync(join(pages, 'sidebar.json'), 'utf8')).flatMap(
  (group: {items: string[]}) => group.items
);
const names = found.map(f => relative(pages, f).replace(/\.mdx$/, ''));
const problems = [
  ...names.filter(n => !listed.includes(n)).map(n => `${n}.mdx is not in sidebar.json`),
  ...listed.filter(n => !names.includes(n)).map(n => `sidebar.json lists ${n}, but there is no ${n}.mdx`),
  ...listed.filter((n, i) => listed.indexOf(n) !== i).map(n => `sidebar.json lists ${n} two times`),
];
if (problems.length > 0 || !existsSync(join(content, 'index.mdx'))) {
  console.error(problems.join('\n') || 'There is no index.mdx')
  process.exit(1);
}
console.log(`${found.length} pages, base ${base}/`);
