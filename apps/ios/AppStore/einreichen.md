# OwnShell für iPhone einreichen (Schritt für Schritt)

Für René, auf Deutsch. Texte zum Einfügen stehen in `metadata.md`, die Screenshots in `screenshots/`,
die Testumgebung für Apple in `review-demo/README.md`.

## 0. Vorher prüfen

- Datenschutzseite ist online: https://ownshell.app/privacy hat den Abschnitt „OwnShell for iPhone“.
- Testumgebung läuft und ist von außen erreichbar:
  `ssh rs@100.89.117.81 'cd ~/apps/ownshell-review && docker compose ps'`, dann
  `volta run --node 22.22.0 node apps/ios/AppStore/review-demo/dist/check.cjs '<invite>'` (nach `node apps/ios/AppStore/review-demo/build.cjs`).
- Einladungslink holen: `ssh rs@100.89.117.81 'cd ~/apps/ownshell-review && docker compose restart bot && sleep 5 && docker compose logs bot | grep Invite'`
- Demo-Passwort: `security find-generic-password -s ownshell-review -a demo_password -w`

## 1. Händlerstatus (EU, Digital Services Act)

App Store Connect → **Business** → Reiter **Agreements** → **Compliance** → **Digital Services Act**
→ „This is not a trader account“ (kein Händler). Dann braucht es keine Kontaktdaten.
Ohne Angabe erscheint die App in der EU nicht.

Hinweis: Apple fragt dabei, ob die App mit einer Geschäftstätigkeit zusammenhängt. Läuft dein
Developer-Account auf eine Firma (z. B. SchildW3rk), prüfe, ob „kein Händler“ wirklich passt.

## 2. App anlegen

App Store Connect → **Apps** → **+** → **New App**

| Feld | Wert |
| --- | --- |
| Platforms | iOS |
| Name | OwnShell |
| Primary Language | English (U.S.) |
| Bundle ID | com.ownshell.ios (fehlt sie in der Liste: Xcode einmal mit deinem Team signieren lassen, oder unter developer.apple.com → Identifiers anlegen) |
| SKU | ownshell-ios |
| User Access | Full Access |

## 3. App-Informationen (linke Spalte „App Information“)

- Untertitel, Kategorien (Developer Tools / Utilities), Content Rights: „Does not contain third-party content“.
- **Age Rating**: Fragebogen überall „None“ / „No“ → 4+.
- Lokalisierung hinzufügen: oben rechts beim Sprachmenü **German** dazunehmen und die deutschen Texte aus `metadata.md` eintragen.

## 4. Preis und Verfügbarkeit

- **Pricing and Availability** → Price: **Free** (0).
- Länder: alle. Frankreich siehe Schritt 7 (Verschlüsselung).

## 5. App-Datenschutz

**App Privacy** → Privacy Policy URL `https://ownshell.app/privacy` → „Get Started“ →
„Do you or your third-party partners collect data from this app?“ → **No** → **Publish**.

## 6. Build hochladen (Xcode)

1. `OwnShell.xcodeproj` öffnen, Ziel **Any iOS Device (arm64)**.
2. Signing & Capabilities: dein Team ist gesetzt (deine lokale `DEVELOPMENT_TEAM`-Änderung).
3. **Product → Archive**. Danach öffnet sich der Organizer.
4. **Distribute App → App Store Connect → Upload**, Vorschläge übernehmen.
5. Nach 5–30 Minuten erscheint der Build in App Store Connect unter **TestFlight**.

Für jeden weiteren Upload muss die Build-Nummer steigen (Target → General → Build: 2, 3, …).

## 7. Verschlüsselung (Export Compliance)

Beim ersten Build fragt App Store Connect (in TestFlight beim Build „Missing Compliance“):

1. Verwendet die App Verschlüsselung? → **Yes** (SSH, TLS, AES-GCM, Ed25519).
2. Art der Algorithmen → **Standard encryption algorithms instead of, or in addition to, using or accessing the encryption within Apple's operating system**.
3. Verfügbarkeit in Frankreich → wenn **Yes**, verlangt Apple eine französische Verschlüsselungserklärung als Upload.
   Einfachster Weg für 1.0: Frankreich in Schritt 4 abwählen und später nachreichen.

Das ist ein Hinweis, keine Rechtsberatung. Apples Übersicht:
https://developer.apple.com/help/app-store-connect/reference/app-information/export-compliance-documentation-for-encryption/

## 8. Selbst testen (TestFlight)

TestFlight → **Internal Testing** → Gruppe anlegen → dich hinzufügen → auf dem iPhone die
TestFlight-App installieren und OwnShell laden. Einmal kurz durchklicken: Team beitreten
(Einladungslink), Terminal, Dateien, Docker.

## 9. Version ausfüllen (iOS App → 1.0)

- **Screenshots**: Bereich „iPhone 6.9" Display“ → die sechs Dateien aus `screenshots/` in der Reihenfolge 1–6 hineinziehen. Andere Größen leitet Apple davon ab.
- Promotional Text, Description, Keywords, Support URL, Marketing URL aus `metadata.md` (Englisch und Deutsch).
- Version: 1.0.0, Copyright: `2026 René Schober`.
- **Build**: den hochgeladenen Build auswählen.
- **App Review Information**:
  - Sign-in required: **aus** (es gibt kein Konto).
  - Kontakt: dein Name, Telefon, E-Mail.
  - Notes: Vorlage aus `metadata.md`, Abschnitt „App Review notes“, mit Demo-Passwort und Einladungslink.
- **Version Release**: „Manually release this version“, dann entscheidest du nach der Freigabe selbst, wann sie live geht.

## 10. Einreichen

Oben rechts **Add for Review** → **Submit to App Review**. Die Prüfung dauert meist 1–3 Tage.
Solange muss die Testumgebung laufen. Rückfragen von Apple kommen im **Resolution Center**.

## Nach der Freigabe

- Testumgebung stoppen: `ssh rs@100.89.117.81 'cd ~/apps/ownshell-review && docker compose stop'`.
- Website, Doku und `AGENTS.md` auf „iPhone-App verfügbar“ umstellen (bis dahin sagen sie bewusst nichts dazu).
