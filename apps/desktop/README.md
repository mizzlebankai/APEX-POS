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
