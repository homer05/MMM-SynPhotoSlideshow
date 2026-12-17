# IR53 – Release-Deployment: Architektur nach Review

Stand: Phase 4. Verbindlich sind die Zielarchitektur und die Findings
IR53-A01 bis IR53-A19. Implementiert sind die gemeinsame Bibliothek, die
Release-Vorbereitung, der Deploy-Ablauf, `rollback-release.sh` und der
Recovery-Guard als Script. Die Existenz des Rollback-Scripts hebt die
produktive Sperre nicht auf. Deploy und Rollback verweigern jeden produktiven
Lauf, bis eine separate Gate-5-Freigabe vorliegt. Ein isolierter Mock ist nur
außerhalb von `/home/pi/MagicMirror` zulässig. Diese Phase legt die
Freigabedatei nicht an.

Die aktuelle produktive Installation hat keine Release Identity. Ihr Stand ist
`UNKNOWN`. Es wird kein Commit-Hash für sie erfunden. Der Guard ist auf `mm2`
nicht verdrahtet. Stromausfall-Sicherheit wird nicht behauptet.

## Getrennte Bäume

| Baum                        | Rolle                                           |
| --------------------------- | ----------------------------------------------- |
| Git-Mirror                  | einziger Ort für Fetch und Auflösung eines Refs |
| Staging `<root>/<sha>/tree` | gebauter, noch nicht aktiver Release            |
| Live-Modul                  | laufende Installation, kein Git-Checkout        |
| Backup                      | umbenannter vorheriger Codebaum                 |
| Runtime-Daten               | Allowlist im Live-Modul, siehe A18              |

Der Image-Cache wechselt nur per Rename auf demselben Dateisystem. Ein
unterschiedliches Device beendet den Vorgang. Es gibt kein Kopieren und kein
`rm -rf` des Caches. Externe Runtime-Pfade, die nicht im Live-Modul liegen,
werden nicht verschoben und nicht überschrieben.

Ein Code-Rollback stellt den vorherigen Codebaum wieder her und behält den
neueren Datenbaum. Der Snapshot vor dem Deployment ist forensisch. Er ist
keine Daten-Rollback-Quelle.

## Zustandsmaschine

```text
PREPARED
  -> PREFLIGHT_PASSED
  -> SERVICE_STOPPED
  -> STATE_CAPTURED
  -> BACKUP_CREATED
  -> RELEASE_ACTIVATED
  -> RUNTIME_DATA_RESTORED
  -> SERVICE_STARTED
  -> HEALTHCHECK_PASSED
  -> IDENTITY_WRITTEN
  -> COMMITTED
```

Abweichende Enden: `ROLLBACK_REQUIRED`, `ROLLED_BACK`, `ROLLBACK_BLOCKED`.

Ein Rollback verwendet dieselbe Deployment-ID, dieselbe Transaktions-ID und
denselben Lock. Er beginnt keine zweite Transaktion auf denselben
Runtime-Daten.

```text
ROLLBACK_REQUIRED
  -> ROLLBACK_PREFLIGHT_PASSED
  -> ROLLBACK_SERVICE_STOPPED
  -> ROLLBACK_STATE_CAPTURED
  -> FAILED_RELEASE_ARCHIVED
  -> PREVIOUS_RELEASE_RESTORED
  -> ROLLBACK_RUNTIME_RESTORED
  -> ROLLBACK_SERVICE_STARTED
  -> ROLLBACK_HEALTHCHECK_PASSED
  -> ROLLBACK_IDENTITY_RESTORED
  -> ROLLED_BACK
```

`ROLLBACK_BLOCKED` ist der dauerhafte Fehlerzustand. Ein erneuter Lauf
gibt die gespeicherte Diagnose aus und führt keine weitere Mutation aus. Es
gibt keinen automatischen zweiten Rollback-Versuch.

Die Position der Bäume kommt aus dem Journal, den Operation-IDs und dem
Dateisystem. Der zuletzt gespeicherte Zustandsname allein entscheidet nicht,
welches Verzeichnis der vorherige Code ist. Ein bereits erfolgreich
verschobener Pfad wird nicht erneut verschoben. Ein vorhandenes Ziel wird
nicht überschrieben und nicht gelöscht.

`STATE_CAPTURED` ist die autoritative Zustandsaufnahme, nachdem alle Writer
gestoppt sind. `IDENTITY_WRITTEN` liegt zwingend vor `COMMITTED`. Ein
`COMMITTED` ohne gelesene und geprüfte Release Identity ist unzulässig.

`prepare-release.sh` schreibt nur `PREPARED`, und nur nachdem die Gates
durchgelaufen sind. Ein Abbruch lässt den Staging-Baum stehen. Er wird nicht
gelöscht. Ein erneuter Lauf bricht ab, weil das Verzeichnis existiert.

## IR53-A01 Write-Ahead-Journal

Jede kritische Rename-Operation schreibt zuerst `INTENT` und erst nach
erfolgreicher Ausführung plus Prüfung `DONE`. Der Dateiinhalt wird vor `DONE`
per `fsync` synchronisiert. Das Parent-Directory wird ebenfalls synchronisiert.
Unter Linux ist ein Fehler dabei ein Abbruch. Unter Windows ist
Verzeichnis-`fsync` nur für isolierte Tests zulässig und wird dort
protokolliert. Auch mit `fsync` ist das keine Stromausfall-Garantie.

Recovery liest das Journal und vergleicht es mit dem Dateisystem:

| Journal                                | Dateisystem                               | Ergebnis                                          |
| -------------------------------------- | ----------------------------------------- | ------------------------------------------------- |
| INTENT                                 | Quelle da, Ziel fehlt                     | `pending-intent`, Wiederholung ist zulässig       |
| INTENT                                 | Quelle fehlt, Ziel da                     | `DONE` nach Prüfung nachziehen (`recovered-done`) |
| DONE                                   | Quelle fehlt, Ziel da                     | `consistent`                                      |
| DONE oder INTENT                       | beide da, keins da, oder DONE passt nicht | `ambiguous`, Abbruch                              |
| Ziel existiert schon vor der Operation | unverändert                               | Abbruch, kein Überschreiben                       |

Der letzte Journalstatus allein reicht nicht. Auf Linux hält `flock` die
Sperre. Eine vorhandene Sperre wird nie entfernt, auch nicht bei einer toten
PID. `mkdir` ist nur der isolierte Windows-Testersatz und gibt eine fremde
Sperre nicht frei.

## IR53-A02 Boot und PM2

`scripts/pm2-mm-guard.sh` prüft einen Blocking-Marker, das Live-Verzeichnis
einschließlich Symlink-Komponenten und die Datei `.env`. Eine passende
Health-Autorisierung ergibt `allow-health`. Sonst ist nur `allow` eine
Startfreigabe.

Der PM2-Prozess `mm` darf produktiv nur über diesen Guard starten. Die
Verdrahtung auf `mm2` ist nicht vorgenommen. systemd, PM2-Startup und
produktive Startscripts werden nicht verändert. Bis der Wrapper die wirksame
Startdefinition ist, kann ein Neustart einen unvollständigen Baum starten.
Diese Phase behauptet keine Stromausfall-Sicherheit.

Eine bestehende Installation ohne Release Identity bleibt startbar, wenn der
Baum intakt ist und kein Blocking-Marker existiert.

## IR53-A03 Effektiver Wiedergabestatus

`playback-state.json` kann älter sein als `playback-journal.log`. Die
Diagnose kompiliert die bestehende `PlaybackStateStore.load()`-Implementierung
und ruft sie auf. Die Replay-Regeln werden nicht nachgebaut.

Regeln, die dadurch gelten: Sequenz kleiner oder gleich Watermark wird
übersprungen. `cycle` und `compact` schieben nur das Watermark. Falsche
Source oder falsche `cycleId` werden übersprungen. `fail` setzt Retry oder
Quarantäne. `ack` übernimmt einen Key einmalig von pending/newcomer nach
displayed.

Ablauf später im Deploy: eine erste Aufnahme vor dem Stopp, die autoritative
Aufnahme erst nach vollständigem Prozessstopp und ohne konkurrierende Writer.
Die Diagnose legt keine fehlenden Verzeichnisse an, schreibt keine Snapshots
und ändert die Directory-Listings nicht. Schema ungleich 1 wird als
`incompatible` gemeldet, ohne `load()` aufzurufen. Backup-Dateien werden nur
gelesen, wenn die bestehende Lesefunktion das für eine unlesbare Primärdatei
bereits tut.

## IR53-A04 Semantische Invarianten

`scripts/evaluate-health.mjs` vergleicht zwei Aufnahmen. Ein Fehlschlag ist ein
Rollback-Grund. Legitime Fortsetzung ist keiner.

Unverändert bleiben müssen Instance Identity, Source Identity, Schema 1 und
`schemaStatus=ok`.

Im selben Zyklus ist unzulässig: weniger displayed, mehr unexpectedRepeats,
mehr Newcomer bei unverändertem Catalog Fingerprint, Verschwinden eines
Quarantäne-Keys, der nicht inzwischen displayed ist.

Ein Zykluswechsel darf nur `cycleId + 1` sein. displayed, Newcomer, Quarantäne
und Repeats dürfen dabei neu beginnen. `completedCycles` darf nicht sinken.
Ein Sprung um mehr als 1 und ein Rücksprung sind Fehler.

Ebenfalls legitim und daher kein Fehlschlag: neue ACKs, Abbau der
Newcomer-Queue durch erfolgreiche Anzeigen, Katalogzuwachs oder -abgang mit
Fingerprint-Wechsel, Retry-Wachstum.

Der Log-Nachweis neuer Anzeigen ist davon getrennt und verwendet einen
Byte-Offset. Historische Zeilen, Rotation und Truncation zählen nicht als
neuer Erfolg.

## IR53-A05 Kein Schema-Reset

Es gibt kein `--accept-schema-reset`. Ein abweichendes Persistenzformat bricht
Deployment und Rollback ab. Nichts wird neu initialisiert, gelöscht oder auf
einen leeren Wiedergabestatus gesetzt. Schema-Migration ist ein separates,
ausdrücklich freizugebendes Arbeitspaket.

## IR53-A06 Release Identity

Reihenfolge:

1. `HEALTHCHECK_PASSED`
2. Identity atomar schreiben und synchronisieren
3. Identity zurücklesen und vergleichen
4. `IDENTITY_WRITTEN`
5. `COMMITTED`

Die Identity enthält nur einen geprüften 40-stelligen Commit. Fehlt die Datei,
ist der installierte Stand `UNKNOWN`.

## IR53-A07 Deployment-eigene Logs

Ein Health-Check wertet nur Bytes nach dem gespeicherten Offset aus. Kürzer
gewordene Dateien sind Truncation und kein Erfolg. Prozessidentität, Startzeit,
Timeout und Initialisierungsdauer gehören zur späteren Deploy-Prüfung. Eine
historische Erfolgszeile darf den Check nicht bestehen lassen.

## Konfiguration und Prozessgrenzen

Effektive Pfade folgen der bestehenden Priorität: PM2-Umgebung vor `.env`,
`.env` vor dem Default. Erlaubt sind nur `IMAGE_CACHE_PATH`, `DATA_DIR`,
`SLIDESHOW_SPEED`, `ELECTRON_ENABLE_GPU` und
`PLAYBACK_MIGRATE_LEGACY_DATA`. Werte werden nicht ins Manifest und nicht ins
Deployment-Log geschrieben.

`DATA_DIR` default ist `<modul>/data`. `IMAGE_CACHE_PATH` default ist
`<MagicMirror-Root>/.image-cache`, also zwei Ebenen über dem Modulroot.
Relative Werte hängen am Modulroot.

Symlinks in Pfadkomponenten werden abgelehnt. Vor einem Rename müssen Quelle
und Ziel dieselbe Device-ID haben. Mountpoints werden darüber erkannt, nicht
über den Pfadtext.

Staging darf `.env`, `img_cache`, `.image-cache`, `data`,
`photo_metadata.json`, `playback-state.json`, `catalog.json` und
`playback-journal.log` weder im Archiv noch nach dem Build enthalten.

Timeouts begrenzen Install, Lint, Typecheck, Test, Build und Native-Check.
Dry-Run löst den Ref auf, prüft Remote, Betriebssystem, Architektur, Node und
freien Platz, ruft kein `npm` auf, legt das SHA-Verzeichnis nicht an, holt
nicht per Fetch und ruft PM2 nicht auf.

PM2-`stop` muss später nachweisen, dass die Writer beendet sind. Die
PM2-Umgebung bleibt einschließlich `ELECTRON_ENABLE_GPU=1` erhalten. Der
Deploy verwendet kein `--update-env`. Eine Sonos-PID, die sich ändert, ohne
dass der Deploy Sonos angefasst hat, ist eine Anomalie und kein Beweis für
einen Eingriff.

## Failure Modes

| Mode                                                     | Reaktion                                                   |
| -------------------------------------------------------- | ---------------------------------------------------------- |
| Abbruch vor dem Rename                                   | Quelle bleibt, Journal `INTENT`, Recovery `pending-intent` |
| Abbruch nach dem Rename                                  | Ziel existiert, Recovery schreibt `DONE` nach Prüfung      |
| Beide Pfade oder keiner                                  | Abbruch, `ambiguous`                                       |
| Ziel existiert bereits                                   | Abbruch, Quelle und Ziel byteweise unverändert             |
| Unterschiedliches Device                                 | Abbruch, keine Kopie                                       |
| Zu wenig Plattenplatz                                    | Abbruch vor dem Staging-Verzeichnis                        |
| Unbekannter Ref oder fremder Remote                      | Abbruch                                                    |
| `npm ci`, Test oder Build schlägt fehl                   | kein `PREPARED`, Baum bleibt liegen                        |
| Runtime-Daten im Staging                                 | Abbruch                                                    |
| Symlink in Repo, Staging oder Live                       | Abbruch                                                    |
| Lock durch lebende oder tote PID                         | Abbruch, Lock bleibt                                       |
| Integrität weicht ab                                     | keine Aktivierung                                          |
| Health-Check scheitert                                   | `ROLLBACK_REQUIRED`, kein automatischer Zweitanlauf        |
| Produktive Ausführung ohne Gate 5                        | Deploy und Rollback starten nicht                          |
| Timeout                                                  | Abbruch mit Status 124                                     |
| Schema ungleich 1                                        | Abbruch, kein Reset                                        |
| Identity vor `HEALTHCHECK_PASSED` oder ohne Commit       | Abbruch                                                    |
| `COMMITTED` ohne `IDENTITY_WRITTEN`                      | Abbruch                                                    |
| Guard sieht Marker, fehlendes Live oder fehlendes `.env` | Start verweigern                                           |
| Log kürzer als Offset oder nur historische Treffer       | kein Health-Erfolg                                         |
| Sonos-PID geändert, Deploy hat Sonos nicht angefasst     | Anomalie, Exit 0                                           |
| Sonos oder mm angefasst und PID geändert                 | `deployment-fault`                                         |
| Dry-Run                                                  | kein PM2, kein Fetch, kein SHA-Verzeichnis                 |

## Phase-4-Grenze

`deploy-release.sh` führt den Zustand von `PREPARED` bis `COMMITTED`.
`rollback-release.sh` übernimmt nicht terminale Deploy-Zustände, ein
abgeschlossenes Deployment mit `--previous` und einen unterbrochenen Rollback.
Jede kritische Umbenennung erhält eine eigene Operation-ID und ein dauerhaftes
`INTENT`/`DONE`. Der Image-Cache wird nur umbenannt, nie kopiert. Unbekannte
Dateien werden nicht gelöscht und nicht in den neuen Release übernommen. Ihr
Verbleib wird in `retained-in-backup.txt` oder `retained-in-previous.txt`
festgehalten. Vorhandene Ziele werden nicht überschrieben. PM2 erhält kein
`--update-env`. Angesprochen wird nur `mm`, nie `sonos`.

Ein produktiver Lauf bleibt verweigert, bis Gate 5 getrennt freigegeben ist.
Ein Health-Fehler des Deploys setzt `ROLLBACK_REQUIRED` und entfernt die
Health-Autorisierung, bevor ein späterer Resume den Rollback beginnt. Ein
Fehler des Rollbacks setzt `ROLLBACK_BLOCKED`. `COMMITTED` und `ROLLED_BACK`
werden gelesen und gegen die Release Identity geprüft, bevor ein
Blocking-Marker entfernt wird. Ein erneuter Lauf aktiviert denselben Baum
nicht noch einmal.

## IR53-A14 Health-Autorisierung

Eine Datei, die nur die Deployment-ID enthält, autorisiert keinen Start. Die
Autorisierung bindet Deployment-ID, Transaktions-ID, Boot-ID, PID, einen
PID-Stempel gegen Wiederverwendung, den Journalzustand
`SERVICE_STARTED` oder `ROLLBACK_SERVICE_STARTED`, den kanonischen Live-Pfad
und eine Gültigkeit von 900 Sekunden. Unter Linux kommt die Boot-ID aus
`/proc/sys/kernel/random/boot_id` und der PID-Stempel aus der Startzeit in
`/proc/<pid>/stat`. Eine Autorisierung aus einem früheren Boot oder einer
beendeten Transaktion gilt nicht. SIGKILL oder Reboot während des
autorisierten Starts hinterlässt keinen freigegebenen späteren Start.

## IR53-A15 Wirksamer PM2-Guard

Der Preflight prüft die tatsächlich hinterlegte PM2-Definition von `mm`:
Startscript, kanonischen Guard-Pfad, SHA-256 und Modus von Wrapper und Guard,
den Verweis in der Resurrection-Datei, `ELECTRON_ENABLE_GPU=1` und einen
negativen Lauf des Guards bei gesetztem Blocking-Marker. Die vollständige
PM2-Umgebung und darin liegende Zugangsdaten werden nicht ausgegeben. Die
Verdrahtung auf `mm2` ist ein späterer Operator-Schritt und ist in
[RECOVERY_GUARD_RUNBOOK.md](../RECOVERY_GUARD_RUNBOOK.md) beschrieben. Sie wird
in dieser Phase nicht ausgeführt.

## IR53-A16 Lock-Lebensdauer

Der Linux-Lock ist ein `flock` auf einem Dateideskriptor der ausführenden
Shell. Mutierende Kindprozesse (`mv`, Journal-, State- und Ketten-Schreibvorgänge)
erben denselben Deskriptor und halten den Kernel-Lock über ihre gesamte
Lebensdauer. Nur langlebige, nicht zur Transaktion gehörende Prozesse (PM2)
starten über `ir53_without_lock_fds` und erben ihn nicht. `flock -u` wird bei
der Freigabe nicht verwendet, weil es den Lock auch für noch laufende
mutierende Kinder freigeben würde; die Freigabe erfolgt durch Schließen des
Deskriptors. Ein leerer oder unbekannter `IR53_LOCK_MODE` ist kein Lock.
`eval` wird nicht verwendet. SIGINT und SIGTERM schließen den Deskriptor.
SIGKILL kann die Trap nicht ausführen; solange ein mutierendes Kind den
Deskriptor hält, bleibt der Lock wirksam. Unter Git Bash bleibt der
`mkdir`-Lock nach SIGKILL liegen und wird nicht übernommen. Ein bestandener
Windows-Mock ist kein bestandener Linux-`flock`-Test.

## IR53-A17 Wiedergabezyklus

`completedCycles` ist im Persistenzschema optional und war im beobachteten
produktiven Zustand nicht vorhanden. Die Aufnahme liest vorhandene
Journalereignisse `kind: cycle` nur diagnostisch. Sie fügt kein neues
Persistenzfeld hinzu und ändert die Playback Engine nicht. Ohne passendes
Journalereignis bleibt ein Zykluswechsel unbewiesen.

## IR53-A18 Runtime-Kollision

Die Allowlist ist `.env`, `img_cache`, `.image-cache`, `data`,
`photo_metadata.json`, `photo_metadata.json.backup`, `photo_metadata.json.tmp`,
das modul-lokale `filesShownTracker.txt` und `image_display_debug.log`, falls
vorhanden. `/home/pi/MagicMirror/filesShownTracker.txt` bleibt extern.
Existieren Quelle und Ziel, endet der Lauf. SHA-256 beider Seiten bleibt
unverändert. Unbekannte Namen bleiben im Backup und werden nicht gelöscht.
`ExifExtractor` schreibt nur `photo_metadata.json.backup`. Playback-Dateien mit
der Endung `.bak` liegen in `data/instances` und wandern mit `data`. Eine
einzelne `photo_metadata.json.bak` im Modulverzeichnis ist ein unbekannter
Name: sie bleibt liegen, wird nicht gelöscht und wird nicht in die Allowlist
aufgenommen.

## Deployment-Kette

`$BACKUP_ROOT/deployment-chain.json` bindet den kanonischen Live-Pfad, die
aktive Deployment-ID, eine offene ID und je Eintrag die Transaktion, die
vorherige ID, die Identity, den Backup-Pfad und den Zustand `OPEN`,
`COMMITTED`, `SUPERSEDED` oder `ROLLED_BACK`. Rollback ist nur für die aktive
oder die eindeutig offene Transaktion zulässig. Eine ältere ID, ein vorhandenes
Backup-Verzeichnis oder ein Zeitstempel genügt nicht. Eine mehrdeutige Kette
wird nicht repariert. Der Eintrag wird unter dem gemeinsamen Lock vor der
ersten Mutation geöffnet und erst nach dem gelesenen terminalen Zustand
fortgeschrieben.

## IR53-A19 Terminale Zustände

Nach `IDENTITY_WRITTEN` wird `COMMITTED` dauerhaft geschrieben und die
gespeicherte Identity gelesen, bevor Marker oder Autorisierung entfernt
werden. Dieselbe Reihenfolge gilt für `ROLLED_BACK`. Ein erneuter Aufruf prüft
die Identity und räumt nur noch Reste auf. Er aktiviert nicht erneut und
verschiebt keine Bäume erneut.

## IR53-A08 Lock

Auf Linux ist der gemeinsame Lock für Deploy, Rollback und Resume `flock` auf
einem Deskriptor, den die ausführende Shell bis zum Ende des Laufs hält. Die
Lock-Datei liegt außerhalb des Live-Baums. Vor jeder Umbenennung prüft der
Lauf, dass dieser Deskriptor noch offen ist und den Lock trägt. Ein zweiter
Prozess, der denselben Pfad sperren will, wird abgewiesen. SIGKILL schließt den
Deskriptor; der Kernel gibt den Lock frei. Ein Coprozess wird nicht verwendet.

Ein bestehender Lock wird nie automatisch entfernt, auch nicht bei einer toten
PID. Unter Git Bash gibt es kein `flock`. Dort bleibt `mkdir` ausschließlich
für isolierte Tests. Dieser Lock überlebt SIGKILL und wird nicht übernommen.
Die produktive Sicherheit richtet sich nach Linux, nicht nach Git Bash.

## IR53-A09 Durability

Unter Linux ist der Modus immer strikt. Datei-`fsync` und `fsync` des
Elternverzeichnisses sind Pflicht. Ein Fehler bricht ab und wird nicht
protokolliert und danach ignoriert. `INTENT` wird vor der Mutation geschrieben.
`DONE` folgt erst nach erfolgreicher Umbenennung und Prüfung. Schlägt `DONE`
fehl, bleibt der Dateisystemzustand mit dem Journal abgleichbar.

Unter Windows kann Verzeichnis-`fsync` mit `EPERM` scheitern. Das ist nur für
isolierte Entwicklungstests zulässig und ist keine Stromausfall-Garantie.
Prüfsummen und `fsync` ersetzen keine unterbrechungsfreie Stromversorgung.

## IR53-A10 Capture

`PlaybackStateStore.load()` legt das Datenverzeichnis an. Die Aufnahme kopiert
deshalb nur die Persistenzdateien in ein temporäres Verzeichnis und lädt dort.
Der Image-Cache wird nicht kopiert. SHA-256 der produktiven Dateien muss vorher
und nachher identisch sein. Die maßgebliche Aufnahme erfolgt nach dem Stopp
aller Writer. Schema und Fallback werden danach erneut gelesen. Schema
ungleich 1 führt nicht zu `load()` und nicht zu einem Reset.

## IR53-A11 Semantik

Der Health-Vergleich prüft Instanz, Quelle, Schema, Journal-Watermark und die
Foto-IDs. Dieselbe Anzahl angezeigter Fotos mit anderen IDs ist ein Fehler.
Ein erhöhter `completedCycles`-Zähler ist kein Zyklusnachweis. Ein
`cycleId`-Schritt um 1 ist nur belegt, wenn das Journal nach dem vorherigen
Watermark einen Eintrag `kind: cycle` mit dieser `cycleId`, passender Sequenz
und passender Source Identity enthält. Fehlt dieser Nachweis, ist der Wechsel
`cycle-inconclusive` und wird nicht freigegeben. Dieselbe Katalogidentität
darf angezeigte IDs nicht verlieren. Eine geänderte Katalogidentität darf
Entfernungen erklären. Retry, Quarantäne und neue ACKs folgen der bestehenden
Replay-Semantik. Historische Logzeilen zählen nicht als neue Anzeige.

## IR53-A12 Integrität

`tree.integrity.json` enthält SHA-256, Typ und Modus jeder Datei sowie das Ziel
jedes Symlinks. Ein Symlink darf den geprüften Baum nicht verlassen. Interne
npm-Symlinks bleiben zulässig. Direkt vor der Aktivierung werden die Datei und
der Baum erneut geprüft. Eine Abweichung verhindert die Aktivierung.

SHA-256 erkennt Veränderung. Es ist keine Signatur und ersetzt keine
vertrauenswürdige Release-Quelle.

Isolierte Mocks prüfen den rohen Pfad und `realpath` gegen
`/home/pi/MagicMirror`. `..`, ein Symlink in einem Elternverzeichnis und ein
Symlink als letzte Komponente werden abgewiesen. Jeder Pfad muss in einem
eigenen `IR53_TEST_ROOT` liegen. Diese Variable kann einen produktiven Pfad
nicht legitimieren. Unter Linux wird `/proc/self/mountinfo` gelesen; ein
Bind-Mount, dessen Mount-Root unter dem produktiven Baum liegt, wird
abgewiesen. Das Anlegen eines Bind-Mounts ist kein Test. Der Schutz ersetzt
keine Dateisystemrechte und keinen vertrauenswürdigen Operator.

## IR53-A13 Testprozess

`prepare-release.sh`, die Jest-Konfiguration, `package.json` und die CI
verwenden kein `--forceExit`. Timeouts beenden den Prozessbaum. Offene
Jest-Handles bleiben IR59. Testergebnis und reguläres Prozessende werden
getrennt berichtet.

## Recovery-Guard

Der wirksame PM2-Start von `mm` muss ein Wrapper außerhalb des Modulverzeichnisses
sein, zum Beispiel unter `/home/pi/mm2-release/`. Der Wrapper ruft
`pm2-mm-guard.sh` auf und startet MagicMirror nur bei Exit 0. Der Guard liest
den Blocking-Marker, das Live-Verzeichnis und `.env`. Er nimmt den
Deployment-Lock nicht.

Der Marker wird dauerhaft geschrieben, bevor `pm2 stop` läuft. Während
`SERVICE_STARTED` oder `ROLLBACK_SERVICE_STARTED` liegt eine Autorisierung,
die an Deployment, Transaktion, Boot, PID und Live-Pfad gebunden ist. Nur
diese Kombination ergibt `allow-health`. Eine Datei mit allein der
Deployment-ID genügt nicht. Nach Erfolg oder Fehler wird die Autorisierung
entfernt. Ein Reboot mit Marker und ohne gültige Autorisierung startet `mm`
nicht. Autorestart und `pm2 resurrect` treffen denselben Wrapper, sobald er
die wirksame Startdefinition ist.

Diese Verdrahtung ist auf `mm2` nicht vorgenommen. Ein Deployment verlangt
einen Nachweis aus `GUARD_PATH` und `PM2_SCRIPT`: beide reguläre Dateien,
außerhalb des Live-Moduls, der Startscript-Text verweist auf den Guard, der
Guard ist der Recovery-Guard. Ein fehlender Guard ist nur im isolierten Mock
zulässig, und auch dort nur, wenn der Test den Nachweis bewusst weglässt und
der Lauf vor der ersten Umbenennung endet.

## Durability-Grenzen

Dateisystem-`fsync` reduziert das Fenster eines Abbruchs. Es garantiert nicht,
dass Hardware, SD-Karte oder ein Cache den Schreibvorgang über einen
Stromausfall hinweg behält. Ohne verdrahteten Guard kann ein Reboot einen
halbfertigen Baum starten. Ein `ROLLBACK_REQUIRED`-Zustand wird von
`rollback-release.sh` übernommen. Das Script existiert. Seine produktive
Ausführung bleibt bis Gate 5 gesperrt.

## Produktive Nachweise (Gate 5.2+)

Die folgenden Punkte sind **nicht bestanden**, solange kein expliziter
Nachweis vorliegt. Isolierte Mocks und Entwickler-PC-Läufe zählen nicht.

| Nachweis                                                                                     | Status                                                                  |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Zwei vollständige aufeinanderfolgende Deployments mit demselben kanonischen Transaction Root | Isolierter Automatiktest vorhanden; produktiver Nachweis **NOT PASSED** |
| Lifecycle des festen State-Verzeichnisses nach `COMMITTED` und nach `ROLLED_BACK`            | Isolierter Automatiktest vorhanden; produktiver Nachweis **NOT PASSED** |
| Vollständige Verwendung der effektiven `DATA_DIR`- und `IMAGE_CACHE_PATH`-Werte              | Isolierter Automatiktest vorhanden; produktiver Nachweis **NOT PASSED** |
| Rollback-Kompatibilitätsprüfung anhand des effektiven Datenpfades                            | Isolierter Automatiktest vorhanden; produktiver Nachweis **NOT PASSED** |
| Health Check mit eindeutig neuer Prozessinstanz und erfolgreichem ACK                        | **NOT PASSED**                                                          |
| Realer PM2-Guard-Nachweis (wirksame Startdefinition von `mm`)                                | **NOT PASSED** / **NOT TESTED** auf `mm2`                               |

Native Linux-Locks, SIGINT/SIGKILL und mutierende Kindprozesse bleiben unter
Windows **NOT TESTED**; sie gelten erst nach dem externen Linux-Lauf.
