# Releasing ironbank

This guide is for maintainers. It tells you how to make a release and which steps the release workflow does. It also
tells you what to do if a step fails. [DEPLOYING.md](./DEPLOYING.md) tells server owners how to run a release.

## Table of Contents

- [What a release is](#what-a-release-is)
- [Choose the version](#choose-the-version)
- [Before the first release](#before-the-first-release)
- [Make a release](#make-a-release)
- [What the workflow does](#what-the-workflow-does)
- [Check the release](#check-the-release)
- [If a step fails](#if-a-step-fails)
- [After the first deployment](#after-the-first-deployment)

## What a release is

A release is a signed tag `vX.Y.Z` on a commit of `main`. When you push the tag, the workflow
`.github/workflows/release.yml` publishes:

- **The images:** `ghcr.io/akshaybhalotia/ironbank:X.Y.Z` and `:latest`, for amd64 and arm64.
- **Signed attestations:** what built each image and from which commit, and an SBOM (SPDX) of the contents of each
  image.
- **The entry in the list of releases:** `releases.json` on the `gh-pages` branch, which GitHub Pages serves. Each
  device compares a waiting update with this list
  ([README, "Checking the app's updates"](./README.md#checking-the-apps-updates)).

The tag is the only version number. The code has no version field. Thus, you do not change a version number in the code.

All the items that a release publishes are public. After persons pull an image or a list entry, you cannot fully
remove it.

## Choose the version

ironbank uses [SemVer](https://semver.org/):

- **Major (`2.0.0`):** a server owner must do a step to update, or a device cannot read data of the earlier version
  without a migration. Examples are a change to the wire format or to the encryption, or a change to a setting that is
  not compatible.
- **Minor (`1.3.0`):** new features. Old devices and new devices operate together.
- **Patch (`1.2.1`):** fixes only.

Release only from `main`. Release only a version that is higher than all earlier versions. The workflow moves
`:latest` to each new release. Thus, if you release an older version, the workflow moves `:latest` back to it.

## Before the first release

Do these steps one time:

1. **Secrets:** the repository must have `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`. The build uses them to pull
   Docker's hardened images (`dhi.io`). To make sure, run `gh secret list`.
2. **Read the workflow again:** the release workflow runs only on a tag. Thus, until the first release, it has not
   run. Before the first tag, read `.github/workflows/release.yml` again. Be prepared to correct it (see
   [If a step fails](#if-a-step-fails)).
3. **After the first tag**, when the workflow completes, do these steps:
   - **Make the image public:** open the package `ironbank` on GitHub (the profile's Packages tab). Then open Package
     settings. Make sure that the package has a link to the repository. Make sure that its visibility is public. A new
     package can start as private. If it is private, no person can pull it.
   - **Turn on GitHub Pages** for the `gh-pages` branch, which the workflow made:
     `gh api -X POST repos/akshaybhalotia/ironbank/pages -f "source[branch]=gh-pages" -f "source[path]=/"`.
     Then make sure that `https://akshaybhalotia.github.io/ironbank/releases.json` opens and lists the release.
     Until Pages is on, devices show that they could not do a check of an update.

## Make a release

1. **Make sure that `main` is ready.** CI passed on the commit that you release. No open pull request must go into the
   release.
2. **Write the CHANGELOG in a pull request.** Change the line `- Unreleased` to the version and the date, for example
   `- 1.3.0 (2027-01-15)`. Put a new `- Unreleased` line above it. If the release has a step for server owners, put the
   step first in its entry. Merge the pull request. Then wait for CI on `main`.
3. **Tag that commit and push the tag:**
   ```sh
   git switch main && git pull --ff-only
   git tag -s v1.3.0 -m "ironbank 1.3.0"
   git push origin v1.3.0
   ```
4. **Watch the workflow:** `gh run watch "$(gh run list -w Release -L 1 --json databaseId --jq '.[0].databaseId')"`.
5. **Do the checks** in [Check the release](#check-the-release).
6. **Make the GitHub release** with the CHANGELOG entry as its notes:
   `gh release create v1.3.0 --title "ironbank 1.3.0" --notes-file <the entry>`.
7. **Deploy it** ([DEPLOYING.md, "Update to a new release"](./DEPLOYING.md#update-to-a-new-release)).

## What the workflow does

1. **build**, one job for each architecture, on native runners:
   - It builds the `runtime` image as `bin/reproduce` does, with the time of the commit as `SOURCE_DATE_EPOCH`.
   - It pushes the image by digest, and it attests the provenance and the SBOM of the image.
   - It reads the hashes of the app's files from the image.
2. **publish:** this job joins the two images under the tags `X.Y.Z` and `latest`. It also attests the joined index.
3. **list:** this job makes sure that the two architectures have the same app files. Then it adds the release to
   `releases.json` and `releases/vX.Y.Z.json` on `gh-pages`. It also attests the file of the release.

## Check the release

```sh
gh attestation verify oci://ghcr.io/akshaybhalotia/ironbank:1.3.0 --repo akshaybhalotia/ironbank
docker buildx imagetools inspect ghcr.io/akshaybhalotia/ironbank:1.3.0   # the two platforms
curl -fsS https://akshaybhalotia.github.io/ironbank/releases.json        # the new entry
git checkout v1.3.0 && bin/reproduce --compare                          # the same digests from the source
```

Then start the new image on a test machine. Do the checks of
[DEPLOYING.md, "Check that it works"](./DEPLOYING.md#check-that-it-works).

## If a step fails

- **A job failed before anything was pushed:** correct the cause on `main` with a pull request. Then delete the tag
  (`git push origin :refs/tags/v1.3.0` and `git tag -d v1.3.0`). Then make the tag again on the new commit.
- **A job failed after the images were pushed:** do not move the tag. It is possible that persons pulled the images.
  If the cause of the failure was not in the code (a runner or a network problem), run the failed jobs again:
  `gh run rerun <id> --failed`. If the code must change, release the fix as the next patch version.
- **The list job failed:** the images are available, but devices show a warning that the update is not a published
  release. Run the job again. If it fails again, correct it. Then release the next patch version.
- **A release has a bad bug:** release a fix as the next version. Do not delete a published version. If persons must
  not use it, write this in its GitHub release and in the CHANGELOG.

## After the first deployment

Before the first deployment, the protocol and the database can change in place, because there is no real data. After
the first deployment, each change must keep the data of persons:

- A change to the database must have a migration.
- After a change to the wire format, the rules or the encryption, it must be possible for old devices to read the data.
  If this is not possible, the change must have a major version with a step.
- A change to the Argon2id settings applies only to new passwords. Do not increase the minimum above the settings of
  the accounts that persons made before the change. If you do, those accounts cannot sign in.
