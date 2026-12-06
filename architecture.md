# rough notes on architecture

- always in sync: look at how apps like Linear work to keep all data updated across apps and web in real time
- container based setup: so that the deployment is platform/host/cloud provider independent, and can be deployed locally hassle free (use hardened images where possible); build for all architectures
- privacy first: all metadata always strictly encrypted, all user specific data always lives with the client (with realtime encrypted backup and sync to the server) - sort of like how 1Password works
- portable data storage: data architecture should be easy to understand and export, migration away from the app to another should be super easy
- multi platform: web, mobile web, PWA (cos adding shortcuts > downloading apps) 
- if native apps are required for mobile: iOS, android
- if native apps are required for desktop: windows app, mac app, linux/unix app
- long term auth but done securely: users shouldn't need to login frequently and there should be a secure background credential refresh mechanism that almost feels like you login once and it works forever
- preferred framework: ruby on rails
- nested multi-tenancy: ability to create multiple tenants for logical data isolation, and different workspaces within a tenant with different people being able to access the entire tenant or specific workspaces
- workspace identification: workspaces are identified by `/<workspace-name>` after the base URL, self hosters can set whatever URL they want
- permission models: every "entity type x action" is tied to a granular permission/auth scope; workspace admins start with all but can be downgraded later (provided there is at least one active user in the workspace with that permission); later compatibility with OAuth
- opt-in, privacy first analytics (about product usage, never about user tracking)
- container based development: anyone should be able to take the stack and deploy wherever, however they want, full instructions included
- LTS mode: pick minimal dependencies, but if required pick them in such a way that the project keeps working with minimal to no maintenance for a long time from the date of latest code change/build/release
