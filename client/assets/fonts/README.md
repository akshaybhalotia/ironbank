# Fonts

The app serves its own fonts, so they work offline. All three are under the SIL Open Font License 1.1.

| Font | Used for | File | From | Licence |
|---|---|---|---|---|
| Delius | Headings | npm `@fontsource/delius` (Latin subset) | [Google Fonts](https://fonts.google.com/specimen/Delius), packaged by Fontsource | OFL 1.1 in the package; no reserved name |
| Mona Sans | Text | `MonaSans-VF.woff2` | [github/mona-sans](https://github.com/github/mona-sans) v2.0.27, `mona-sans-webfonts-v2.0.27.zip` → `fonts/webfonts/variable/MonaSansVF[opsz,wght].woff2` | `MonaSans-OFL.txt`; reserved name "Mona" |
| Monaspace Radon | Amounts, codes and fingerprints | `MonaspaceRadon-Var.woff2` | [githubnext/monaspace](https://github.com/githubnext/monaspace) v1.400, `monaspace-webfont-variable-v1.400.zip` → `Variable Web Fonts/Monaspace Radon/Monaspace Radon Var.woff2` | `Monaspace-OFL.txt`; reserved names "Monaspace" and "Radon" |

**Mona Sans and Monaspace Radon are the projects' own web font files, unmodified.** Only the file names are shortened. Both reserve their names, so a subset or any other change would have to be renamed; the npm packages are subsets, which is why they aren't used. Both files include ₹.

SHA-256, to check a file against its release:
- `MonaSans-VF.woff2`: `62e40f6e14e5bbb97132b4513a4d97319ab6aaa46996cf46c7a9f357edadb662`
- `MonaspaceRadon-Var.woff2`: `6411b3c2b3e02e3913248184800d6c5a83bb1ccd1472daeb7bfee605c176cb33`

**To update one:** download the new release's web font zip, copy the same file in under the same name, update the version and checksum here, and check ₹ still renders (the gallery's end-to-end test does).
