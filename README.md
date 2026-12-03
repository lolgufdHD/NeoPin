<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".readme/wordmark-dark.svg">
  <img src=".readme/wordmark-light.svg" alt="NeoPin" width="320">
</picture>

**NeoPin Regie – App für Jäger und Gejagte.** Sendet den Live-Standort an den Regie-Server und zeigt Meldungen der Regie als großes Pop-up, auch bei gesperrtem Handy.

Fork von [NeoPin](https://github.com/vxnsin/NeoPin) (MIT). Der Server mit dem Regie-Dashboard liegt im Branch `Server`.

</div>

## Was die App macht

- **Nur senden.** Keine Karte, keine anderen Personen. Ein Statusbildschirm zeigt Rolle (Jäger, Gejagt, Gefasst), Verbindung, letzte Position, Akku und was am Handy noch eingerichtet werden muss.
- **Immer an.** Der Standort läuft als Android-Vordergrunddienst mit dauerhafter Benachrichtigung („NeoPin sendet deinen Standort“), alle 5 Sekunden oder 5 Meter, auch bei gesperrtem Bildschirm. Positionen ohne Verbindung werden auf dem Handy gesammelt und nachgereicht.
- **Große Pop-ups.** „Lena wurde gefasst“, „Du wurdest gefasst“ oder eine Nachricht der Regie erscheint als Vollbild über allem, auch über dem Sperrbildschirm, mit Vibration und Ton. Mit **OK** meldet das Handy „gesehen“ zurück; die Regie sieht im Dashboard, wer die Meldung gesehen hat.
- **Weckruf.** Ist die App doch gestorben (Neustart, Energiesparen), weckt der Server das Handy per Push und holt sich eine Position.

## Einrichtung pro Handy

1. App installieren und öffnen, Serveradresse eingeben (`192.168.1.20:3012` im lokalen Netz, `regie.example.org` hinter HTTPS).
2. Mit dem Konto anmelden, das die Regie im Dashboard unter **Konten & Rollen** angelegt hat.
3. Auf dem Statusbildschirm unter **Einrichtung** alle Punkte grün machen:
   - Standort und **„Immer erlauben“**
   - Benachrichtigungen
   - **Meldungen im Vollbild** (Android 14+, sonst erscheint das Pop-up nur als Banner)
   - **Akku-Optimierung aus**
4. **Meldung testen** drücken, Handy sperren: nach 5 Sekunden muss das Vollbild erscheinen.

> [!WARNING]
> Die App nicht in den Android-Einstellungen **beenden erzwingen** und nicht aus „Zuletzt verwendet“ wegwischen, wenn der Hersteller das als Beenden behandelt (Xiaomi, Huawei, Oppo, OnePlus). Bei Samsung die App unter *Akku → Hintergrundnutzungslimits* auf **Nie im Standby**. Nach einem Neustart des Handys die App einmal öffnen; bis dahin liefern nur die Weckrufe des Servers etwa einmal pro Minute eine Position.

## Bauen

```bash
npm install
npx expo run:android
```

Die App hat eigene native Teile (`modules/neopin-alerts` für das Vollbild-Pop-up, dazu Hintergrund-Standort und Push), Expo Go reicht nicht. Für eine installierbare APK mit EAS: `eas init` (legt ein eigenes Projekt an, `EAS_PROJECT_ID` setzen), dann `eas build --profile preview --platform android`.

Over-the-air-Updates sind abgeschaltet: Der Update-Kanal des ursprünglichen NeoPin würde diese Version sonst überschreiben. Jede Änderung braucht einen neuen Build.

Der Ordner `android/` ist mit eingecheckt. Nach Änderungen an `app.config.js` (Berechtigungen, Paketname) `npx expo prebuild --platform android --clean` ausführen. Danach in `android/app/build.gradle` die Versionsnummer aus `neopinVersionCode` und den Release-Schlüssel aus `NEOPIN_KEYSTORE` wieder eintragen, sonst fehlen sie dem automatischen Build.

### APK automatisch (GitHub Actions)

Die Action [`apk.yml`](.github/workflows/apk.yml) baut bei jedem Push auf `regie` eine Release-APK (arm64 und armv7) und legt sie als Release **app-latest** ab, immer unter demselben Link:

`https://github.com/<owner>/<repo>/releases/download/app-latest/NeoPin-Regie.apk`

Die Versionsnummer zählt mit jedem Build hoch, neue APKs lassen sich also über die alte installieren. Secrets unter **Settings › Secrets and variables › Actions**, alle optional:

| Secret | |
|:--|:--|
| `GOOGLE_SERVICES_JSON` | Inhalt der `google-services.json`. Ohne sie keine Pop-ups im Hintergrund |
| `ANDROID_KEYSTORE_BASE64` | Eigener Signaturschlüssel (`.jks`, base64). Ohne ihn signiert der Debug-Schlüssel aus dem Repo |
| `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | Zum eigenen Schlüssel |

Den Schlüssel nicht mehr wechseln, sobald Handys die App haben: Android installiert eine APK mit anderem Schlüssel nicht über die alte.

## Push (Firebase)

Ohne Push kommen Pop-ups nur, solange die App verbunden ist. Mit Push auch dann, wenn Android sie schlafen gelegt hat.

1. In der [Firebase-Konsole](https://console.firebase.google.com) ein Projekt anlegen und eine Android-App mit dem Paketnamen aus `app.config.js` (`de.cnctracking.app`) hinzufügen.
2. `google-services.json` herunterladen und in den Projektordner legen (bleibt aus git draußen) oder als EAS-Datei-Secret `GOOGLE_SERVICES_JSON` hinterlegen.
3. Dem Server den Dienstkonto-Schlüssel desselben Projekts geben (siehe README im Branch `Server`).
4. Neu bauen.

## Aufbau

```
app/
├─ index.tsx        Start: verbindet mit dem gespeicherten Login
├─ login.tsx        Server und Konto
├─ status.tsx       Statusbildschirm mit Einrichtungs-Checks
└─ error.tsx        Server nicht erreichbar
components/
└─ AlertOverlay.tsx großes Pop-up, solange die App vorne ist
lib/
├─ alerts.ts        Meldungen: doppelte aussortieren, anzeigen, bestätigen
├─ me.ts            eigene Rolle und „gefasst“ vom Server
├─ pushPayload.ts   was ein Push oder eine Socket-Nachricht bedeutet
└─ …                Socket, Standort, Akku, Login
tasks/
├─ LocationTask.ts  Hintergrund-Standort (Vordergrunddienst)
└─ PushTask.ts      Push ohne laufende App: Meldung oder Weckruf
modules/neopin-alerts/  Kotlin: Vollbild-Meldung, Akku- und Vollbild-Berechtigung
```

```bash
npm test
```

## Lizenz

[MIT](LICENSE), basiert auf [NeoPin](https://github.com/vxnsin/NeoPin) von Vensin.
