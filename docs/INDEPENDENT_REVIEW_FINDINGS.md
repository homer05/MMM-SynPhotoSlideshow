# Independent Review findings IR46–IR50

**Branch:** `feature/reliable-playback`  
**Recorded:** 2026-12-14  
**Purpose:** Keep the operator definitions intact across model changes and context compaction. The text below is the definition that authorized this remediation. Implementation status follows each definition.

Feature Freeze stays in force. No new product features, no push, no deploy, no changes on `mm2`.

## IR46 – Journal-Recovery der Priorisierung neuer Fotos

**Priorität:** Mittel.  
**Status:** Fixed (`2b64462`).

**Datei:** `src/backend/playback/PlaybackStateStore.ts`  
**Methode:** `replayJournal()`

**Problem:**

Das ACK-Journal stellt displayed, pending und lastDisplayed wieder her, aber nicht sämtliche Eigenschaften der New-Photo-Priorisierung und Wiedergabehistorie.

Betroffen sind insbesondere:

- autoDisplayCount
- consecutiveNewcomerDisplays
- newcomerKeys
- history

**Reproduktion:**

1. Interleave-Modus mit Intervall 5 konfigurieren.
2. Sechs Bestandsfotos und ein neues Foto bereitstellen.
3. Vier Bestandsfotos erfolgreich anzeigen.
4. ACKs im Journal persistieren, ohne einen neuen vollständigen Snapshot zu erzwingen.
5. Playback State erneut laden.

**Erwartung:**

- autoDisplayCount = 4.
- Das nächste Bild ist das neue Foto.
- History enthält die bisherigen erfolgreichen Anzeigen.
- Bereits angezeigte neue Fotos bleiben nicht fälschlicherweise in newcomerKeys.

Implementiere vollständiges und idempotentes Journal Replay entsprechend der tatsächlichen PlaybackEngine-ACK-Semantik.

Erstelle Regressionstests mit echten temporären Persistenzdateien.

**Umsetzung:** Ein neu angewendeter ACK spiegelt `beginDisplay` + `acknowledge`: History (begrenzt), Entfernen aus `newcomerKeys`, `autoDisplayCount + 1`, `consecutiveNewcomerDisplays` nur bei Newcomern. Bereits in `displayed` enthaltene Keys werden übersprungen, ein zweites `load()` zählt nicht erneut. Fail-Einträge erhöhen die Zähler nicht. Test: `src/regression/playback/IR46-journal-new-photo-replay.regression.test.ts`.

## IR47 – Source- und Instance-Isolation

**Priorität:** Hoch.  
**Status:** Fixed (`7d17335`).

**Dateien:**

- `src/backend/playback/DataDirectory.ts`
- `src/backend/catalog/CatalogStore.ts`

**Problem 1:**

`resolveDataPaths()` verwendet bei vorhandenen Legacy-Dateien im flachen data-Verzeichnis weiterhin dieses Verzeichnis, selbst wenn unterschiedliche instanceKeys übergeben werden.

Dadurch können mehrere Modulinstanzen dasselbe State-, Catalog- und Journal-Verzeichnis verwenden.

**Problem 2:**

`CatalogStore.load()` akzeptiert einen Katalog ohne sourceFingerprint, obwohl ein expectedSourceFingerprint angegeben wurde.

**Anforderungen:**

- Eindeutiges Data Directory pro Instanz und Quellidentität.
- Auch explizite DATA_DIR-Konfiguration auf sichere Instanztrennung prüfen.
- Legacy-Daten ausschließlich über eine explizite, einmalige Migration übernehmen.
- Kataloge ohne eindeutig passende Source-Identität nicht automatisch als Offline-Katalog laden.
- Keine Vermischung von Accounts oder Modulinstanzen.
- Bestehenden Cache meiner produktiven Einzel-NAS-Installation erhalten.

**Regressionstests:**

- Zwei Instanzen mit unterschiedlichen instanceKeys und vorhandenen Legacy-Dateien.
- Zwei unterschiedliche Synology-Accounts.
- Katalog ohne sourceFingerprint.
- Katalog mit abweichendem sourceFingerprint.
- Katalog mit korrektem sourceFingerprint.

**Umsetzung:** Ein gesetzter `instanceKey` liegt immer unter `<data>/instances/<instanceKey>/`, auch bei `DATA_DIR` und auch wenn flache Legacy-Dateien existieren. `img_cache` liegt nicht unter `data/` und wird nicht verschoben. `PLAYBACK_MIGRATE_LEGACY_DATA=true` kopiert Katalog, Playback-State und Journal einmalig (Marker `legacy-flat-data.migrated`), löscht die Originale nicht und fasst `img_cache` nicht an. Ohne Flag bleibt die flache Ablage unangetastet und wird bei gesetztem instanceKey nicht mehr als aktive Instanz verwendet. `CatalogStore.load` verwirft fehlende und abweichende `sourceFingerprint`, wenn der Aufrufer eine erwartet. Cache-Schlüssel `thumbnail_<id>_<space>` und `original_<id>_<space>` sind unverändert. Tests: `src/regression/playback/IR47-instance-source-isolation.regression.test.ts` und das angepasste IR35-Szenario.

## IR48 – Erfolgreicher leerer Fotokatalog

**Priorität:** Hoch.  
**Status:** Fixed (`7d17335`).

**Datei:** `src/backend/SlideshowController.ts`  
**Methode:** `refreshCatalog()`

**Aktueller Code (vor der Korrektur):**

```
if (!snapshot || snapshot.entries.length === 0) return;
```

**Problem:**

Ein erfolgreicher Catalog Scan ohne Fotos wird ignoriert.

Dadurch kann die alte Wiedergabeliste aktiv bleiben, obwohl alle Fotos aus den konfigurierten Quellen entfernt wurden.

**Anforderungen:**

- Fehlgeschlagene Scans vom erfolgreichen leeren Katalog unterscheiden.
- Erfolgreich leeren Katalog auf die Playback Engine anwenden.
- Alte Pending-Bilder entfernen.
- Keine unkontrollierten leeren Wiedergabezyklen.
- Nach späterer Wiederbefüllung des Katalogs automatisch fortfahren.

Erstelle einen Controller-Integrationstest:

Nichtleerer Katalog → erfolgreicher leerer Refresh → später erneut nichtleerer Katalog.

**Umsetzung:** Scans mit Status ungleich `complete` kehren zurück und lassen die Liste stehen. Ein vollständiger Snapshot mit null Einträgen wird per `reconcile` angewendet, Pending wird geleert, und es wird kein nächstes Bild angefordert. Ein späterer nichtleerer Katalog nutzt den bestehenden Refresh und fordert nur dann das nächste Bild an, wenn vorher weder Pending noch In-Flight existierten. Test: `src/regression/frontend/IR48-empty-catalog-refresh.regression.test.ts` (echter `SlideshowController`, ACK, dann leerer Refresh, dann Wiederbefüllung).

## IR49 – Vollständige Controller-Serialisierung

**Priorität:** Hoch.  
**Status:** Fixed (`7d17335`).

**Datei:** `src/backend/SlideshowController.ts`  
**Methode:** `getNextImageReliable()`

**Problem:**

`displayInFlight` wird erst nach der asynchronen Persistierung einer Cycle Transition gesetzt.

Während `await playbackStore.commitCycleTransition()` kann ein weiterer NEXT-Aufruf die bisherige Single-Flight-Prüfung passieren.

**Anforderungen:**

- Reservierung des Display-Vorgangs vor sämtlichen relevanten asynchronen Operationen.
- Vollständige Serialisierung der Cycle Transition.
- Keine konkurrierenden automatischen Bildwechsel.
- Keine mehrfachen In-Flight-Tokens.
- Kontrollierte Fehlerbehandlung bei fehlgeschlagener Persistenz.
- Keine rekursiven Deadlocks durch die Transition Queue.

Erstelle einen Regressionstest mit verzögerter commitCycleTransition-Promise und konkurrierenden NEXT-Aufrufen.

Der Test muss den tatsächlichen SlideshowController verwenden und darf den zu überprüfenden Zustandsübergang nicht mocken.

**Umsetzung:** `displayInFlight` wird gesetzt, bevor `commitCycleTransition` awaited wird. Schlägt die Persistenz fehl, wird das Flag gelöscht und `persistenceBlocked` gesetzt. Externe `getNextImage`-Aufrufe laufen über die Transition-Queue. Interne Folgebilder nutzen `requestNextImage()` und rufen bei bereits betretener Queue direkt `getNextImageReliable()` auf, damit die Queue nicht auf sich selbst wartet. Test: `src/regression/frontend/IR49-cycle-transition-single-flight.regression.test.ts` (echter Controller, echte Engine, verzögerte echte Store-Methode, zwei gleichzeitige NEXT).

## IR50 – Deployment und Rollback abschließend korrigieren

**Priorität:** Hoch.  
**Status:** Documented. Procedure verified on the dev PC in a temporary copy. Not executed on `mm2`.

Die aktuelle `docs/DEPLOYMENT.md` enthielt weiterhin:

```
cp -a MMM-SynPhotoSlideshow MMM-SynPhotoSlideshow.bak-DATUM
```

Das kopiert den vollständigen 22-GB-Image-Cache.

Zusätzlich wurde eine direkte rsync-Installation über dem produktiven Modul als Alternative angeboten.

Beide Verfahren sind für diese Installation nicht die gewünschte Strategie.

**Staging-Prozedur:**

1. Neue Version in einem separaten Verzeichnis außerhalb des produktiven Moduls vorbereiten.
2. Native ARM64-Abhängigkeiten installieren.
3. Vollständigen Build im Staging-Verzeichnis durchführen.
4. Build und relevante Tests prüfen.
5. Erst danach MagicMirror-Prozess `mm` kontrolliert stoppen.
6. Produktiven Modulordner reversibel umbenennen.
7. Bestehende Runtime-Daten ohne vollständige Cache-Kopie sicher übernehmen beziehungsweise einbinden.
8. Neue Version aktivieren.
9. Health Checks durchführen.
10. Bei Fehlern reversibel auf die alte Version zurückschalten.

**Erhalten:**

- `.env`
- `img_cache` (22 GB)
- `photo_metadata.json`
- `photo_metadata.json.backup`
- Legacy-Tracker-Dateien
- Alten produktiven Code
- Alte produktive `node_modules`
- Eventuell vorhandene persistente Runtime-Daten

Keine destruktiven Löschoperationen.

Keine gleichzeitigen Writer auf gemeinsam verwendete Runtime-Daten.

Beachten, dass `npm ci --omit=dev` aufgrund des postinstall-Builds ohne Rollup und TypeScript möglicherweise fehlschlägt. Eine funktionierende Build- und Runtime-Installationsstrategie verifizieren.

Keine tatsächliche Ausführung auf mm2.

**Umsetzung:** [DEPLOYMENT.md](DEPLOYMENT.md) und [ROLLBACK.md](ROLLBACK.md). `cp -a` des Modulbaums und `rsync` über den laufenden Baum sind entfernt. Verifiziert im temporären Verzeichnis auf dem Dev-PC (nicht auf mm2): `npm ci --omit=dev` endet mit Exit 1, weil `postinstall` `rollup -c` ausführt und Rollup eine devDependency ist. `npm ci`, `npm run build`, `npm prune --omit=dev` erzeugt `MMM-SynPhotoSlideshow.js` und `node_helper.js`, behält axios, sharp und exiftool-vendored und entfernt rollup sowie typescript.
