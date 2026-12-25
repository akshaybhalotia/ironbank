# rough notes on architecture

These are the first notes of the project (2026-12-06). Some of them changed later. `prompt_enhancement.md` → Decisions gives the decisions, and `build.md` records the build.

- Always in sync: look at how apps such as Linear keep all data up to date in real time across the apps and the web.
- Container-based set-up: use containers, because then the deployment does not depend on the platform, the host or the cloud provider. Also, it must be easy to deploy the app locally. Use hardened images where possible. Build for all architectures.
- Privacy first: all metadata is always fully encrypted. All the data of each user always stays with the client (with a real-time encrypted backup to the server, and sync with the server). This is approximately how 1Password works.
- Portable data storage: the data architecture must be clear and easy to export. It must be very easy to move from this app to a different app.
- Multi-platform: web, mobile web, PWA (because it is better to add a shortcut than to download an app).
- If native apps are necessary for mobile: iOS, android.
- If native apps are necessary for desktop: windows app, mac app, linux/unix app.
- Long-term auth, but secure: it must not be necessary for users to log in again and again. A secure mechanism must refresh the credentials in the background. For the user, it must feel almost as if they log in one time and it then works permanently.
- First selection of framework: Ruby on Rails. (Changed later: the server uses Django. See `prompt_enhancement.md` → Decisions.)
- Nested multi-tenancy: it must be possible to create many tenants, to isolate data logically. In a tenant, there can be different workspaces. Different persons can get access to the full tenant, or only to some of its workspaces.
- Workspace identification: a workspace has the identifier `/<workspace-name>` after the base URL. Self-hosters can set the URL that they want.
- Permission models: each "entity type x action" connects to a granular permission or auth scope. Workspace admins start with all permissions. Subsequently, it is possible to remove permissions from them, but only if the workspace has a minimum of one active user with that permission. Compatibility with OAuth comes subsequently.
- Opt-in, privacy-first analytics (about how persons use the product, and at no time to monitor users).
- Container-based development: each person must be able to get the stack and deploy it where they want and how they want. The repository includes full instructions.
- LTS mode: use a minimum of dependencies. If a dependency is necessary, select one with which the project continues to work for a long time with almost no maintenance, or with no maintenance. That time starts at the date of the last code change, build or release.
