# ❄ SNOWDOWN

Stilisierter Multiplayer-Schneeballshooter im Schneesturm.
**Ein Treffer – und du bist raus.**

Ein komplett statisches Browser-Spiel: Three.js für die Optik, PeerJS/WebRTC für
das Multiplayer-Netzwerk. Kein Server-Prozess, kein Download –
läuft auf jedem Static-Host (Vercel, GitHub Pages, Netlify …).

---

## Spielprinzip

| | |
|---|---|
| **Ziel** | Best of 3: 10 Team-Eliminierungen gewinnen die Runde, 2 Runden den Match |
| **Treffer** | Ein Körpertreffer schaltet den Gegner aus |
| **Wurf** | Linksklick halten lädt die Wucht auf, loslassen wirft – währenddessen friert die Welt ein (Zeitlupe) |
| **Zielhilfe** | Beim Aufladen zeigt eine gepunktete Bahn samt Aufschlagring die echte Flugkurve (Schwerkraft, Luftwiderstand, Wind) |
| **Respawn** | Automatisch nach 3,2 Sekunden |
| **Karte** | Hügel, dichter Fichtenwald, Holzhütte, gefrorener See |
| **Bots** | 0–5 KI-Gegner (Frost, Yeti, Eiswolf) füllen den Raum |

### Steuerung

| Taste | Aktion |
|---|---|
| `W A S D` | Bewegen |
| `Shift` | Sprint umschalten (kurz tippen) |
| `Ctrl` | Ducken umschalten (kurz tippen) · während des Sprints: Slide |
| `Space` | Springen |
| `Maus` | Zielen |
| `Linke Maustaste` | Schneeball aufladen (Welt friert ein, Ziellinie erscheint) & werfen |
| `Tab` | Rangliste |
| `M` | Ton an/aus |
| `F` | FPS-Anzeige (mit Render-Skalierung) |
| `Esc` | Pause |

---

## Map wählen & Multiplayer

Im Menü führt **DEPLOY TEAM** zu **CHOOSE YOUR MAP**: acht Maps mit eigenem
Terrain, eigenen Spawns und eigener Deckung. Jede Map ist mit 40 bis 60 Objekten
zugebaut – Container, Kistenstapel, Fässer, Baumstämme, Schneezäune, Mauern und
Felsbrocken bilden Gassen, Flanken und Sichtschutz. Die Arenen: Hütte und Teich (Pine Hollow),
Gipfel mit Krater (Summit Scar), Halfpipe-Graben (Glacier Gully), dichter Waldrücken
(Blackpine Ridge), großer Kicker (Launch Ridge), Eissee mit Schneefort (Frozen Fort),
flaches Kistenlager (Crate Yard) und vier Terrassen (Terrace Steps). **DEPLOY TEAM** lädt
die gewählte Map und öffnet dort das Match-Briefing.

Jede Partie läuft als **Best of 3**: Das Briefing zeigt Map, Team und Ziel, danach
startet die Runde nach einem kurzen Countdown. Eine Runde gewinnt, wer zuerst
10 Team-Eliminierungen erreicht; nach 3:00 entscheidet der höhere Stand, bei
Gleichstand der nächste Treffer (Sudden Death). Nach der Rundenpause folgt die
nächste Runde mit frischem Score und neuem Countdown. Zwei Runden gewinnen den
Match; im Ergebnis lässt sich direkt ein Rematch starten oder ins Menü gehen.
Der Whiteout schrumpft während jeder Runde die sichere Zone.

Die Spielerzahl pro Map wird ohne eigenen Server über den öffentlichen
PeerJS-Broker verteilt: ein Browser pro Seite übernimmt die Registry, alle
anderen melden ihre Runde dorthin. Die Zahl ist also echt – sie zählt die
Menschen, die gerade auf dieser Map spielen. Klappt der Broker nicht, zeigt
das Menü nur die eigene Runde an.

Eine Lobby-Code-Oberfläche gibt es nicht mehr. Die WebRTC-Technik in
`public/src/net.js` (autoritativer Host, Snapshots, Gäste-Eingaben) bleibt für
später im Code, wird vom Menü aber nicht mehr angesprochen.

---

## Konto & Freunde

Das Profilbild oben rechts im Menü öffnet **SIGN IN** und **CREATE ACCOUNT**
(Username, E-Mail, Passwort). Ein Konto schaltet den Friends-Tab frei und trägt
die Freundesliste, den Spielernamen und das Profilbild (Initiale plus Farbe aus
dem Username). Passwörter werden nie im Klartext abgelegt, sondern als
PBKDF2-SHA256-Hash mit eigenem Salt in `sbw.accounts.v1` im `localStorage`.

Es gibt keinen Server, also lebt ein Konto in diesem Browser: derselbe Login auf
einem anderen Gerät existiert nicht. Namen aus der Zeit vor den Konten wandern
beim ersten Registrieren in die neue Freundesliste.

---

## Stats (nur für dich)

`/stats.html` zeigt drei Zahlen für heute — gestartete Runden, verschiedene
Besucher und neu erstellte Konten — plus die letzten sieben Tage. Die Seite
erreicht man nur mit dem Schlüssel aus `STATS_KEY`; er wird einmal abgefragt und
im Browser gemerkt.

Gezählt wird über zwei kleine Funktionen in `api/` (`track`, `stats`). Ihre
Zahlen liegen auf Vercel in **Vercel Blob** — ein kleines JSON-Dokument pro Tag.
Sobald ein Blob-Store mit dem Projekt verbunden ist, setzt Vercel
`BLOB_READ_WRITE_TOKEN` selbst; einzige Variable, die du setzen musst:

| Variable | Wert |
|---|---|
| `STATS_KEY` | dein Passwort für die Seite (frei wählbar) |

Alternativ nimmt der Zähler auch Upstash Redis über dessen REST-API
(`UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`); Blob hat Vorrang vor
Datei, Redis vor Blob.

Die vierte Karte der Seite (**Spieler insgesamt**) zählt jedes Gerät bzw. jeden
Browser genau einmal, egal an wie vielen Tagen er wiederkommt — der Spielstand
liegt ja auf dem Gerät. Dafür schickt ein Browser beim ersten Aufruf ein
`player`-Ereignis, danach nie wieder (`sbw.knownPlayer`).

Deine eigenen Besuche zählen nicht mit, auf zwei Wegen:

- `STATS_SKIP_IPS` (optional) — kommagetrennte Adressen, deren Besuche
einfach nicht gezählt werden; ein Eintrag mit `*` am Ende deckt einen ganzen
Bereich ab (`2001:db8:1234:*`). Die Adresse wird nur mit dieser Liste
verglichen, nie gespeichert.
- Sobald du `/stats.html` einmal mit dem Schlüssel geöffnet hast, merkt sich
dieser Browser `sbw.noCount` und schickt gar nichts mehr.

Unabhängig davon zählt der Server nichts, was sich als Automat zu erkennen gibt:
Skripte (`curl`, `wget`, `python-requests`, `node-fetch`, `undici`, `axios`),
Headless-Browser (`headless`, `playwright`, `puppeteer`, `selenium`, `lighthouse`)
und Crawler. Der Freebuff-Browser und eigene Testaufrufe fallen damit raus, ohne
dass eine Adresse nötig wäre — nützlich, weil sich die eigene IP beim WLan-Wechsel
ändert.

Lokal läuft alles ohne Konto: `npm start` schreibt die Zähler nach
`.stats/local.json` (nicht eingecheckt), Schlüssel ist `dev`.

Gesendet wird ein anonymer Beacon: eine Zufalls-ID pro Browser, kein Name, keine
Adresse. Besucher zählen pro Tag und Browser einmal, Runden zählt nur der Host
(sonst würde jede Gast-Verbindung mitzählen). Ohne Upstash-Variablen bleibt die
Seite bei 0 und sagt das auch.

---

## Tests

```bash
node tools/test-round.mjs   # Countdown, Wurf, Treffer, Kill, Respawn, Schutz, Ablehnungen
```

Der Test läuft die autoritative Simulation (`public/shared/sim.js`) ohne Browser
durch und prüft Treffer, Punktestand, Respawn-Timer und Spawn-Schutz.

## Performance

Das Spiel hält die Bildrate selbst: Ein Governor skaliert die Renderauflösung
(1.00× → 0.60×) und schaltet bei Bedarf Bloom, Schneefall, Glitzer und Nebel
ab, ohne Simulation oder Netzwerk zu verändern. Die aktuelle Stufe steht in der
optionalen FPS-Anzeige (`F`).

## Lokal starten

```bash
npm install          # nur für den Dev-Server nötig
npm start            # http://localhost:5173
```

Der Server (`serve.mjs`) liefert nur Dateien aus `public/` aus.
Three.js, PeerJS und die UI-Schriften (Knewave, Barlow Condensed, DM Sans)
liegen bereits gebündelt unter `public/vendor/`, im Spielbetrieb wird also
nichts von einem CDN geladen.

### Debug-Modus

`http://localhost:5173/?debug=1` aktiviert Test-Hooks:

```js
__sbw.G              // Spielzustand
__sbw.step(1/60)     // einen Frame manuell simulieren
__sbw.startHost()    // Map-Auswahl öffnen
__sbw.startRide()    // Runde in der gewählten Map starten
__capture(900)       // Screenshot als Data-URL
```

---

## Deployment (Vercel)

1. Projekt mit dem GitHub-Repo verbinden.
2. **Root Directory:** `public`
3. **Framework Preset:** Other / kein Build-Schritt
4. Deploy – fertig. Es werden ausschließlich statische Dateien ausgeliefert.

`public/vercel.json` setzt langfristiges Caching für die Vendor-Dateien.

---

## Projektstruktur

```
snowdown/
├─ public/
│  ├─ index.html          Menü, HUD, Pause, Death-Screen
│  ├─ styles.css          UI-Design
│  ├─ src/
│  │  ├─ main.js          Loop, Input, Wurf, Post-Processing, HUD
│  │  ├─ scene.js         Terrain, Wald, Hütte, Licht, Schneefall
│  │  ├─ character.js     Spielermodelle & First-Person-Hand
│  │  ├─ fx.js            Partikel, Fußspuren, Einschläge
│  │  ├─ audio.js         Sound-Effekte (WebAudio) + Loop des Lobby-Tracks
│  │  ├─ net.js           PeerJS-Host/Gast, Raumcodes
│  │  └─ presence.js      Map-Spielerzahlen über den PeerJS-Broker
│  ├─ shared/
│  │  ├─ world.js         acht Map-Layouts, Terrain, Spawns, Hindernisse
│  │  └─ sim.js           autoritative Simulation (Host)
│  ├─ assets/music/       Lobby-Track (Frost Waltz, CC BY 4.0)
│  ├─ vendor/             three.js r187, peerjs
│  └─ vercel.json         Header & Caching für Vercel
└─ serve.mjs              Dev-Server
```

---

## Technik-Highlights

- **Rendering:** HDR-Render-Target (HalfFloat) → Threshold/Bloom → ACES-Tonemapping,
  kalte Farbkorrektur, Filmkorn, Vignette, chromatische Aberration.
- **Welt:** prozedurales Terrain mit Vertex-Farben, Fichten-Instancing in Clustern,
  Schneekappen, Wurzeldriften, gefrorener See mit Rissen, Hütte mit Rauch & Eisenzapfen.
- **Atmosphäre:** Custom-Sky-Shader mit Sonnenscheibe und Cirrus, exponentielle
  Distanznebel, 7.500 Schneeflocken (GPU-Punkte) und glitzernde Eiskristalle.
- **Physik:** parabelfliegende Schneebälle mit Sub-Stepping, Boden-/Objekt-/Körper-
  Kollision, Host-autoritativ mit Spawn-Schutz.
- **Figuren:** prozedurale Stilisierung mit großem Kopf, klobigen Fäustlingen und Stiefeln;
  der Kopf ist **eine** modellierte Fläche (Schädel, Brauenwulst, Wangen, Kinn, Nase) statt
  gestapelter Kugeln, Augen und Mund sind hochauflösende Decals auf der echten Oberfläche,
  Mütze und Haaransatz sind berechnete Profile; Kugelgelenke an Schulter, Ellbogen, Hüfte
  und Knie verhindern Lücken bei jeder Beugung.
- **Animation:** gewichtsbasierter Lauf-Zyklus (Fersenkontakt → Abdruck → Abstoß), Becken-
  und Oberkörper-Gegendrehung, Armpendel mit Ellbogenbeuge, Lean in Kurven, Blinzeln,
  Atem-Idle mit gelegentlichem Blick, Wurf in Schlüsselposen (Ausholen → Schnapp → Nach-
  schwingen) und Treffer-Flinch; alle Übergänge werden weich geblendet.
- **Game Feel:** Zeitlupen-Freeze beim Aufladen, Ziellinie mit Aufschlagring, FOV-Kick,
  Kamera-Recoil, Landestaub, Fußspuren und Atemwolken.
- **Sound:** Schritte, Wurf, Einschläge und UI-Töne live per WebAudio synthetisiert;
  dazu ein kleines Winter-Radio links unten (Play/Pause, Skip) mit zehn Weihnachtsstücken,
  „Jingle Bells“ zuerst.

---

## Musik

Zehn Weihnachtsstücke aus zwei Quellen: Band-Aufnahmen der
**United States Air Force Band** und **United States Navy Band** (gemeinfrei) sowie
Stücke von **Kevin MacLeod** ([incompetech.com](https://incompetech.com)) unter
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
Sie liegen als `public/assets/music/radio/*.mp3` im Projekt und laufen über das Radio
links unten: `public/src/radio.js` hält die Playlist („Jingle Bells“ zuerst) und den `<audio>`-Player,
Play/Pause und Skip gehen per Klick oder mit `P` und `N`.

„Deck the Halls“, „We Wish You a Merry Christmas“, „Go Tell It on the Mountain“,
„Joy to the World“ (Bands) sowie „Jingle Bells“, „Angels We Have Heard on High“,
„Dance of the Sugar Plum Fairy“, „Silent Night“, „It Came Upon a Midnight Clear“,
„Holiday Weasel“ (Kevin MacLeod) – Karols, mal mit Bläsern, mal mit Glockenspiel.
Der Credit steht zusätzlich im Info-Panel des Spiels.

---

© 2026 · Ein Treffer. Tot.
