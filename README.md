# Splittable

Ausgaben unter Freunden teilen. PWA (iOS-optimiert), Cloudflare Worker + Durable Objects (SQLite), kein Build-Framework.

- `public/` – App (Vanilla ES-Module). `public/js/core/` ist reine Logik, läuft auch im Worker.
- `src/` – Worker: API unter `/api/*`, `Accounts` (Konten, Sitzungen) und `Group` (eine Instanz pro Gruppe).
- `scripts/build.mjs` – erzeugt `dist/` (Service Worker mit Datei-Hashes, Versionsnummer). Läuft automatisch bei `wrangler dev`/`deploy`.

## Entwicklung

    npm install
    echo "EMAIL_KEY=$(openssl rand -base64 32)" > .dev.vars
    npm run dev:remote    # im Tailnet
    npm test
    npm run demo          # Demo-Gruppe (EUR + PEN) im laufenden lokalen Server, Login demo@splittable.test / demo-passwort
                          # eigenes Konto: npm run demo -- --email … --password …  (andere Adresse: --url http://…)

## Deploy (Workers Builds)

Push auf `main` → Cloudflare baut und deployt (`npx wrangler deploy`).
Einmalig im Worker als Secret setzen: `EMAIL_KEY` (zufällig, **nie ändern** – sonst funktionieren Logins nicht mehr).

## Sicherheit

- Passwörter: PBKDF2-SHA-256, 100 000 Runden, Salt pro Nutzer.
- E-Mails: nur als HMAC-SHA-256 mit Server-Secret gespeichert.
- Sitzung: zufälliges Token im `__Host-`-Cookie (HttpOnly, Secure, SameSite=Lax), serverseitig nur als Hash.
- Passwort vergessen: Wiederherstellungscode aus dem Profil (100 Bit, nur als Hash gespeichert, gilt einmal).
- Login-Limits pro IP und E-Mail (bekannte Geräte haben ein eigenes, damit niemand andere aussperrt), Origin-Prüfung für alle Schreibzugriffe, CSP, Gruppen nur für Mitglieder.
- Einladungslinks gelten einmal, für eine Person; wird jemand entfernt oder geht, verfallen alle offenen Links.
