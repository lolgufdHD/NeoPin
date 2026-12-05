<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".readme/wordmark-dark.svg">
  <img src=".readme/wordmark-light.svg" alt="NeoPin" width="320">
</picture>

**NeoPin Regie**: Server und Regie-Dashboard für Jagd-Formate. Die Handys von Jägern und Gejagten senden live ihre Position, die Regie sieht alle auf der Karte, bekommt Abstandswarnungen, markiert Gefasste und exportiert die Wege für After Effects.

Fork von [NeoPin](https://github.com/vxnsin/NeoPin) (MIT).

</div>

## So funktioniert es

```mermaid
flowchart LR
    H[📱 Jäger / Gejagte<br/>NeoPin-App] -- "Position alle paar Sekunden" --> S[(🖥️ NeoPin Server<br/>Node.js · SQLite)]
    S -- "große Pop-ups: gefasst, Nachrichten" --> H
    R[🎬 Regie-Dashboard] <-- "live über WebSocket" --> S
    S -. "Push (Firebase), auch wenn die App schläft" .-> H
```

- **Rollen.** Jedes Konto ist `Jäger`, `Gejagt` oder `Crew`. Jäger und Gejagte nutzen nur die App: Sie senden ihre Position und sehen dort nur sich selbst. Die Crew (und der Admin, die „Regie“) öffnet das Dashboard. Spieler-Konten können sich am Dashboard nicht anmelden.
- **Karte.** Jede Person als Pin in ihrer Rollenfarbe (Jäger rot, Gejagte blau, Gefasste grau), mit Akku, Genauigkeit und Alter der Position. Nach zwei Minuten ohne Position wird ein Pin gelb.
- **Gefasst.** Die Regie markiert Gejagte im Dashboard als gefasst (Handschellen-Knopf in der Liste oder im Pin-Popup). Alle Handys bekommen ein großes Pop-up „XY wurde gefasst“, die gefasste Person „Du wurdest gefasst“. Im Protokoll steht, wessen Handy die Meldung angezeigt und wer sie gesehen hat.
- **Nachrichten.** Freitext an alle, alle Spieler, nur Jäger, nur Gejagte, die Crew oder eine Person, ebenfalls als großes Pop-up.
- **Abstandswarnung.** Kommt ein Jäger einem freien Gejagten näher als der eingestellte Abstand (Standard 200 m), erscheinen im Dashboard ein Warnbanner, eine gestrichelte Linie mit Entfernung auf der Karte und ein Warnton. Die Warnung endet erst, wenn die beiden wieder deutlich weiter auseinander sind (1,25 × Abstand, mindestens + 20 m), damit sie nicht flackert. Positionen älter als 2 Minuten zählen nicht. Die Handys bekommen davon nichts mit.
- **Zeitstrahl.** Der Knopf „Zeitstrahl“ oben blendet die Live-Karte aus. Unten wählt man im Dropdown ein oder mehrere Geräte und einen Zeitraum und geht mit dem Slider in der Zeit zurück: Alle gewählten Geräte stehen dort, wo sie zu dieser Uhrzeit waren, mit ihrem ganzen Weg blass und dem bis dahin gegangenen kräftig. Die Uhrzeit steht über dem Slider, ▶ spielt den Ablauf ab (1× bis 1200×). Ein Gerät ohne aktuelle Position bleibt grau an seinem letzten Ort, mit der Uhrzeit, zu der es zuletzt gesendet hat.
- **Export.** Wege und Ereignisse eines Zeitraums als After-Effects-Skript, JSON, CSV, GPX oder GeoJSON, siehe [Export](#export-für-after-effects).
- **Neue Runde.** Setzt alle Gejagten wieder auf frei, das Protokoll und die Positionen bleiben.

Alles liegt in einer SQLite-Datei (`data/neopin.db`): Konten, Rollen, der Positionsverlauf und das Ereignis-Protokoll. Positionen älter als `HISTORY_DAYS` werden beim Start gelöscht.

## Schnellstart

> [!NOTE]
> Braucht Node.js 22.18 oder neuer.

```bash
npm install
npm start
```

Der erste Start schreibt eine `.env` mit `PORT=3012`, legt die Datenbank und das Admin-Konto `admin` mit einem generierten Passwort an. Es steht einmal in der Konsole unter dem Banner.

> [!IMPORTANT]
> Das Passwort sofort kopieren, es wird nicht noch einmal gezeigt. Das Dashboard bittet nach der ersten Anmeldung um ein eigenes. Wer es selbst wählen will, setzt `ADMIN_PASSWORD` in der `.env` vor dem ersten Start.

Dann **`http://<server-ip>:3012`** öffnen und als Admin anmelden. Im Kontomenü unter **Konten & Rollen** die Konten anlegen: für jeden Jäger und jeden Gejagten eines mit seiner Rolle, für die Leute in der Regie Crew-Konten. In der App **`ws://<server-ip>:3012`** eintragen und mit dem Spieler-Konto anmelden.

### Docker

```bash
docker compose up -d
docker compose logs neopin
```

[`docker-compose.yml`](docker-compose.yml) lädt das Image `ghcr.io/lolgufdhd/neopin-regie-server:latest`. Die GitHub Action [`docker.yml`](.github/workflows/docker.yml) testet den Server und baut es bei jedem Push auf `regie-server` für amd64 und arm64; ein Tag `regie-v1.2.3` bekommt zusätzlich den Image-Tag `1.2.3`. Aktualisieren mit `docker compose pull && docker compose up -d`. Wer selbst bauen will, stellt in der Compose-Datei auf `build: .` um.

Das Image `ghcr.io/vxnsin/neopin-server` ist das ursprüngliche NeoPin ohne Rollen und Export, also nicht verwenden. `docker compose logs neopin` zeigt das generierte Admin-Passwort einmal. Alles Wichtige liegt im Volume unter `/app/data`.

Die Android-App baut die Action `apk.yml` auf dem Branch `regie`, die aktuelle APK liegt immer unter **Releases › app-latest**.

## Im Internet

Im eigenen WLAN reicht `ws://`. Sonst gehen Passwörter, Tokens und jede Position unverschlüsselt über das Netz, also einen Reverse Proxy mit HTTPS davor setzen, zum Beispiel [Caddy](https://caddyserver.com):

```caddyfile
regie.example.com {
    reverse_proxy localhost:3012
}
```

Dann `TRUST_PROXY=true` und `SECURE_COOKIES=true` in die `.env` und die App mit `wss://regie.example.com` verbinden.

## Push: Pop-ups auch im Hintergrund

Solange die App verbunden ist, kommen Meldungen über den WebSocket. Damit das große Pop-up auch erscheint, wenn Android die App schlafen gelegt hat, schickt der Server jede Meldung zusätzlich als Firebase-Datennachricht mit hoher Priorität. Die App bestätigt jede Meldung (`angezeigt`, `gesehen`); Meldungen, die ein Handy verpasst hat, bekommt es beim nächsten Verbinden nachgeliefert, solange sie jünger als `ALERT_TTL_S` (10 Minuten) sind.

Außerdem weckt der Server alle 15 Sekunden die Android-Handys von Spielern, die keine Verbindung haben und seit `WAKE_OFFLINE_MS` (60 s) keine Position gemeldet haben, mit einem stillen Push. So kommt die App auch nach einem Absturz oder einem Neustart des Handys von selbst wieder.

Einrichten:

1. In der [Firebase-Konsole](https://console.firebase.google.com) ein Projekt anlegen.
2. Darin eine **Android-App** mit dem Paketnamen der App anlegen und `google-services.json` herunterladen. Die Datei gehört in den App-Build.
3. **Projekteinstellungen → Dienstkonten → Neuen privaten Schlüssel generieren.** Diese JSON-Datei ist der Schlüssel des Servers, geheim halten.
4. Die Datei ins Volume legen und in der Compose-Datei `FCM_SERVICE_ACCOUNT_FILE=/app/data/firebase-service-account.json` einkommentieren, dann neu starten.

Ohne Schlüssel läuft alles andere weiter, `GET /api/status` meldet dann `"push": false`.

> [!WARNING]
> Eine App, die in den Android-Einstellungen **beendet erzwungen** wurde, bekommt keine Pushes, bis sie wieder geöffnet wird. Hersteller-Energiesparmodi (Samsung „Apps in Standby“, Xiaomi, Huawei, Oppo …) halten Pushes von Apps zurück, die sie schlafen legen. Auf den Dreh-Handys die App deshalb vom Akku-Optimieren ausnehmen; die App fragt beim Einrichten danach.

## Export für After Effects

Im Kontomenü **Export für After Effects**: Zeitraum (oder „Letzte 15 min“, „Letzte Stunde“, „Heute“, „Alles“), Personen und Format wählen.

| Format | Inhalt |
|:--|:--|
| **After Effects-Skript (`.jsx`)** | In AE **Datei › Skripte › Skriptdatei ausführen**. Baut eine Komposition (1920 × 1080, 25 fps) mit je Person einem Punkt mit Positions-Keyframes, einem Pfad, der mitwächst (Trim Paths), und einem Namen, der dem Punkt folgt. Ereignisse (gefasst, Abstandswarnungen, Nachrichten) stehen als Marker auf der Ebene „Ereignisse“. Die Karte ist Web-Mercator, passend auf die Komposition skaliert; Breite, Höhe, fps und Zeitraffer stehen oben im Skript zum Anpassen. |
| **JSON** | Alle Punkte `[Zeit ms, Breite, Länge, Genauigkeit m]` pro Person mit Rolle und Farbe, dazu die Ereignisse und die Grenzen des Gebiets. Für eigene Skripte und Plug-ins. |
| **CSV** | Eine Zeile pro Punkt, Semikolon getrennt, UTF-8 mit BOM, öffnet sich in Excel direkt richtig. |
| **GPX** | Ein Track pro Person, Ereignisse als Wegpunkte. Für Google Earth und GPS-Werkzeuge. |
| **GeoJSON** | Eine Linie pro Person mit den Zeiten in den Eigenschaften, Ereignisse als Punkte. Für QGIS, Kepler.gl, Mapbox. |

**Karte im Hintergrund** (nur beim AE-Skript): *Hell* oder *Dunkel* zeichnet im Browser genau den Ausschnitt der Komposition als Kartenbild (4K mit 3840 × 2160 oder 8K mit 7680 × 4320 für starkes Reinzoomen, dieselbe Karte wie im Dashboard) und lädt eine ZIP mit Skript und Bild. Die ZIP entpacken und das Skript aus dem entpackten Ordner ausführen: Es legt das Bild als unterste, gesperrte Ebene „Karte“ passend unter die Wege, auch wenn oben im Skript eine andere Größe eingestellt ist. Dazu kommt eine Textebene „Kartenquelle“ mit „© OpenStreetMap-Mitwirkende · OpenFreeMap“: Die Lizenz von OpenStreetMap verlangt diese Angabe, wenn das Video gezeigt wird. Findet das Skript das Bild nicht neben sich, fragt es danach. Wird das Bild von Hand in eine eigene 16:9-Komposition gezogen, kommt es in voller Größe (4K doppelt, 8K viermal so groß) und wirkt reingezoomt: *Ebene → Transformieren → An Komposition anpassen* (Strg+Alt+F) legt es genau passend, denn es zeigt exakt den Ausschnitt der Komposition.

**Punkt alle … s** dünnt aus (0 = jeder gespeicherte Punkt). **Zeitraffer** gilt für das AE-Skript: 10 heißt, 10 Sekunden echte Zeit sind 1 Sekunde in der Komposition. Eine Komposition darf höchstens 3 Stunden lang werden, bei längeren Zeiträumen Zeitraffer erhöhen.

Der Server speichert Punkte höchstens alle 2 Sekunden und nur, wenn sich jemand mindestens 3 m bewegt hat (sonst alle 30 s einen), und keine Punkte mit einer Genauigkeit schlechter als 100 m.

## Konfiguration

`.env` im Projektordner, echte Umgebungsvariablen haben Vorrang.

| Variable | Standard | |
|:--|:--|:--|
| `PORT` | `3012` | HTTP- und WebSocket-Port |
| `DATABASE_PATH` | `data/neopin.db` | SQLite-Datei |
| `ADMIN_USERNAME` | `admin` | Name des Admin-Kontos, nur beim ersten Start |
| `ADMIN_PASSWORD` | generiert | Passwort des Admin-Kontos, nur beim ersten Start |
| `HISTORY_DAYS` | `365` | Ältere Positionen und Ereignisse werden beim Start gelöscht |
| `FCM_SERVICE_ACCOUNT_FILE` | aus | Pfad zum Firebase-Schlüssel, siehe [Push](#push-pop-ups-auch-im-hintergrund) |
| `FCM_SERVICE_ACCOUNT_JSON` | aus | Derselbe Schlüssel als JSON-Text |
| `PUSH_WAIT_MS` | `20000` | Wie lange „Position auffrischen“ auf ein geweckt Handy wartet |
| `WAKE_OFFLINE_MS` | `60000` | Spieler-Handys ohne Verbindung, die so lange nichts gemeldet haben, werden per Push geweckt (mindestens 15 s). `off` schaltet es ab |
| `ALERT_TTL_S` | `600` | Wie lange eine Meldung für ein Handy ohne Verbindung gültig bleibt |
| `TRUST_PROXY` | `false` | Hinter einem Reverse Proxy `true` |
| `SECURE_COOKIES` | `false` | Mit HTTPS `true` |
| `TZ` | System | Zeitzone, z. B. `Europe/Berlin` |
| `BACKUPS` | an | Jede Nacht um 03:30 eine Kopie der Datenbank nach `backups/`. `off` schaltet es ab |
| `BACKUP_KEEP` | `7` | Wie viele nächtliche Backups bleiben |

Eine Dashboard-Sitzung hält 16 Stunden, also einen Drehtag.

## Konsole

Eingaben direkt in den laufenden Server (nur mit Terminal, in Docker mit `-it`).

| Befehl | |
|:--|:--|
| `users` | Alle Konten mit Rolle |
| `createUser <name> <passwort> [hunter\|hunted\|crew]` | Neues Konto |
| `passwd <name> <passwort>` | Neues Passwort, meldet die Geräte des Kontos ab |
| `device-list` | Alle Geräte mit Status und Position |
| `sendPing <name> [gerät]` | Frische Position anfragen |
| `disconnect <name> <gerät>` | Gerät trennen |
| `sessions-clear` | Alle Dashboards abmelden |

## Protokoll

Die vollständige API-Beschreibung liefert der Server unter `/docs`.

<details>
<summary><b>WebSocket</b></summary>
<br>

Die App meldet sich mit `{ "type": "authenticate", "deviceId", "token" }` an (Token von `POST /api/auth/login`) und bekommt `{ "successful": true, "features": ["positionBatch", "alert"], "me": { …, "role", "caughtAt" } }`.

| Von der App | |
|:--|:--|
| `updatePosition` | `{ latitude, longitude, accuracy?, speed?, recordedAt? }` |
| `positionBatch` | `{ points: [ … ] }`, nachgereichte Punkte aus dem Hintergrund |
| `updateBattery` | `{ level, charging }` |
| `alertAck` | `{ id, state: "received" \| "seen" }`, Bestätigung einer Meldung |
| `locationError`, `ping`, `pong` | |

| An die App | |
|:--|:--|
| `alert` | `{ id, kind: "caught" \| "released" \| "message", title, body, at }`, als großes Pop-up zeigen und bestätigen |
| `me` | `{ me }`, die eigene Rolle oder „gefasst“ hat sich geändert |
| `requestLocation` | Sofort eine frische Position schicken |

Dieselbe Meldung kommt per FCM als Datennachricht `{ t: "alert", id, kind, title, body, at }` (alle Werte als Text). Die App zeigt sie nur einmal pro `id`.

Das Dashboard meldet sich mit `{ "type": "authenticate", "viewer": true }` und seinem Sitzungs-Cookie an und bekommt `dataResponse` (alle Geräte), `settings`, `proximity { pairs }`, `event { event, alert }`, `alertStatus { eventId, alert }` und `eventsCleared`.

</details>

<details>
<summary><b>HTTP (Auswahl)</b></summary>
<br>

| Route | Wer | |
|:--|:--|:--|
| `POST /api/auth/login` | alle | Token für die App |
| `POST /api/alerts/:id/ack` | App | Meldung bestätigen, `{ state }` |
| `PUT /api/players/:id/caught` | Crew | `{ caught: true \| false, notify? }` |
| `POST /api/messages` | Crew | `{ target: all \| players \| hunters \| hunted \| crew \| user, userId?, title?, text }` |
| `GET /api/events`, `DELETE /api/events` | Crew, Löschen nur Admin | Protokoll |
| `GET /api/game`, `PUT /api/game/settings` | Crew | `{ proximityM }` (10–5000) |
| `POST /api/game/reset` | Crew | Neue Runde |
| `GET /api/export?format&from&to&users&interval&scale` | Crew | `format`: `jsx`, `json`, `csv`, `gpx`, `geojson`; Zeiten in ms |
| `GET /api/export/range` | Crew | Erste und letzte gespeicherte Position |
| `GET/POST/PATCH/DELETE /api/users` | Crew lesen, Admin ändern | Konten mit `role` |

</details>

## Entwicklung

```bash
npm test
```

Die Tests starten den Server auf einem freien Port und gehen mit echten Sockets durch: Anmeldung nur für die Crew, Sichtbarkeit der Spieler, gefasst mit Pop-up und Bestätigung, Nachrichten an Rollen, Abstandswarnung, Export in allen Formaten, Backups.

```
server.js          Start und Banner
src/
├─ app.js          Routen, WebSocket, Meldungen an die Handys, Abstand, Weck-Pushes
├─ game.js         Ereignisse, Spiel-Einstellungen, Abstandsüberwachung
├─ export.js       Export: AE-Skript, JSON, CSV, GPX, GeoJSON
├─ config.js       .env, Zeiten
├─ db.js           SQLite-Schema
├─ accounts.js     Konten, Rollen, Tokens, Admin
├─ history.js      gespeicherte Positionen
├─ devices.js      Live-Geräte im Speicher
├─ fcm.js          Firebase Cloud Messaging
├─ backups.js      Backups und Wiederherstellen
├─ sessions.js     Dashboard-Sitzungen
└─ console.js      Konsolenbefehle
public/            Anmeldung und Regie-Dashboard
test/              node:test
```

<br>

<div align="center">
<sub><a href="LICENSE">MIT</a> · basiert auf <a href="https://github.com/vxnsin/NeoPin">NeoPin</a> von <a href="https://github.com/vxnsin">Vensin</a></sub>
</div>
