// The site of the user guide: Starlight builds the pages of ../user-docs (pages.ts copies them first).
// The environment gives these values. The Dockerfile (stage "docs") and .github/workflows/pages.yml set them.
//   DOCS_BASE             the path of the guide, /docs in the app, /<repo>/<version> on GitHub Pages
//   DOCS_SITE             the address of the public site, for the sitemap (GitHub Pages only)
//   PUBLIC_DOCS_VERSION   the version of the guide: a tag (v1.2.0), "next" or "dev"
//   PUBLIC_DOCS_VERSIONS  the address of versions.json, for the version menu (GitHub Pages only)
//   PUBLIC_DOCS_HOME      the address of the public site, for the link in the app's copy
import {readFileSync} from 'node:fs';
import starlight from '@astrojs/starlight';
import {defineConfig} from 'astro/config';

// sidebar.json names each page by its file. Starlight names an index page by its folder.
const slug = name => (name === 'index' ? '' : name.replace(/\/index$/, ''));
const sidebar = JSON.parse(readFileSync('../user-docs/sidebar.json', 'utf8')).map(group => ({
  label: group.label,
  items: group.items.map(name => (name === 'index' ? {label: 'Welcome', link: '/'} : slug(name))),
}));

export default defineConfig({
  base: process.env.DOCS_BASE ?? '/docs',
  site: process.env.DOCS_SITE || undefined,
  trailingSlash: 'always',
  integrations: [
    starlight({
      title: 'tallybound user guide',
      favicon: '/favicon.png',
      logo: {src: './src/assets/logo.svg'},
      sidebar,
      customCss: ['./src/styles/theme.css'],
      components: {
        Banner: './src/components/Banner.astro',
        ThemeProvider: './src/components/ThemeProvider.astro',
      },
    }),
  ],
});
