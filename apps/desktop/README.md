# Desktop application

The Windows desktop shell packages the web/PWA application in Electron.
It retains the existing encrypted local vault, queued offline work, and
branch-device registration behavior.

## Build installer

```powershell
npm run build --workspace=@apex/desktop
npm run dist --workspace=@apex/desktop
```

The NSIS installer is written to `apps/desktop/dist`.

## Automatic updates

Pushes to `main` publish a versioned Windows installer and update manifest to
GitHub Releases. Installed, packaged copies of the desktop app check for updates
on launch, download them automatically, and install the update when the app
closes. The web app is deployed from pushes to `main` through its connected
Vercel Git project.

Configure `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` as repository
Actions variables or secrets for desktop releases, and as production
environment variables in Vercel for web deployments. These public client
settings enable the live sign-in and workspace; never use a Supabase
service-role key in the client app.

The existing `0.1.0` installer predates automatic updates and cannot update
itself. Install the first release published by the desktop release workflow
once; later releases install automatically.

## Desktop magic-link sign-in

The app detects its `apex-app:` origin and requests the
`apex-pos://auth/callback` redirect; browser sign-in continues using the web
origin. The production Supabase Auth redirect allowlist must include the
desktop callback for the magic link to return to this app.

## Development

Build the web app first, then run:

```powershell
npm run build --workspace=@apex/web
npm run dev --workspace=@apex/desktop
```
