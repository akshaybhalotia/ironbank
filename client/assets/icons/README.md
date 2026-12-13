# Icons

Every icon but one is [Lucide](https://lucide.dev)'s, from the npm package `lucide-static`, pinned in `client/package.json`, as Delius is from `@fontsource/delius`. `src/ui/elements.ts` imports each by Lucide's name under the app's own (`landmark` is `bank`), and the build inlines it, so the page's CSS colours and sizes it.

| Icons | From | Licence |
|---|---|---|
| All but the flower | npm `lucide-static` 1.91.0 | ISC, in the package's `LICENSE`. Each file keeps its licence comment |
| `flower.svg`, the marigold on stickers | Ours | The project's own |

**Style:** line icons on a 24 grid with a 2 stroke and round ends, shown at 20px, so as heavy as a 1.7 stroke on a 20 grid.

**To add one:** find it on lucide.dev and import it in `elements.ts`; it joins the gallery. **To update:** raise `lucide-static`'s version and check the gallery, which shows every icon.
