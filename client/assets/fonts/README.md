# Fonts

The app has copies of its fonts, thus the fonts work offline. The license of all three fonts is the SIL Open Font License 1.1.

| Font | Used for | File | From | License |
|---|---|---|---|---|
| Delius | Headings | npm `@fontsource/delius` (Latin subset) | [Google Fonts](https://fonts.google.com/specimen/Delius), in a package from Fontsource | OFL 1.1 in the package. No reserved name |
| Mona Sans | Text | `MonaSans-VF.woff2` | [github/mona-sans](https://github.com/github/mona-sans) v2.0.27, `mona-sans-webfonts-v2.0.27.zip` → `fonts/webfonts/variable/MonaSansVF[opsz,wght].woff2` | `MonaSans-OFL.txt`. Reserved name: "Mona" |
| Monaspace Radon | Amounts, codes and fingerprints | `MonaspaceRadon-Var.woff2` | [githubnext/monaspace](https://github.com/githubnext/monaspace) v1.400, `monaspace-webfont-variable-v1.400.zip` → `Variable Web Fonts/Monaspace Radon/Monaspace Radon Var.woff2` | `Monaspace-OFL.txt`. Reserved names: "Monaspace" and "Radon" |

**Mona Sans and Monaspace Radon are the web font files of their projects, with no changes.** Only the file names are shorter. The two fonts reserve their names. Thus, a subset or a different change must have a different name. The npm packages are subsets, and this is why the app does not use them. The two files include ₹.

The SHA-256 of each file, to compare the file with its release:
- `MonaSans-VF.woff2`: `62e40f6e14e5bbb97132b4513a4d97319ab6aaa46996cf46c7a9f357edadb662`
- `MonaspaceRadon-Var.woff2`: `6411b3c2b3e02e3913248184800d6c5a83bb1ccd1472daeb7bfee605c176cb33`

**To update one:**
1. Download the web font zip of the new release.
2. Copy the same file into this folder, with the same name.
3. In this README, update the version and the checksum.
4. Make sure that ₹ shows correctly. The end-to-end test of the gallery does this check.
