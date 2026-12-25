# Icons

All the icons, other than one, come from [Lucide](https://lucide.dev), in the npm package `lucide-static`. `client/package.json` pins its version. This is the same as for Delius, which comes from `@fontsource/delius`. `src/ui/elements.ts` imports each icon by the name that Lucide uses, and gives it the name that the app uses (`landmark` is `bank`). The build puts each icon inline in the page. Thus, the CSS of the page sets the color and the size of the icon.

| Icons | From | License |
|---|---|---|
| All but the flower | npm `lucide-static`, at the version in `client/package.json` | ISC, in the `LICENSE` of the package. Each file keeps its license comment |
| `flower.svg`, the marigold on stickers | This project | The license of this project |

**Style:** the icons are line icons on a 24 grid, with a 2 stroke and round ends. The app shows them at 20px. Thus, they look as heavy as a 1.7 stroke on a 20 grid.

**To add one:** find the icon on lucide.dev. Then import it in `elements.ts`. The gallery then also shows it. **To update:** increase the version of `lucide-static`. Then examine the gallery, which shows all the icons.
