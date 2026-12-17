# Recovery-Guard – Operator-Runbook

Dieses Runbook wird vom Entwicklungsrechner aus nicht ausgeführt. Es verbindet
sich nicht mit `mm2` und ändert PM2 nicht. Die bisherige Startdefinition von
`mm` ist hier nicht bekannt. Sie darf nicht angenommen werden. Jeder Platzhalter
`<recorded-...>` bleibt stehen, bis die Preflight-Aufzeichnung ihn ersetzt.
Die aktive PM2-Prozessdefinition wird über `pm2 jlist` als strukturierte JSON-Liste
gelesen und mit `scripts/pm2-process.mjs` auf Prozess `mm` ausgewertet
(`pm_exec_path` bzw. `script`, `ELECTRON_ENABLE_GPU`). Ein künstliches
`script=`/`gpu=`-Textformat reicht für die produktive Prüfung nicht. Zugangsdaten
und die vollständige PM2-Umgebung werden nicht ausgegeben.

G51-08 bleibt bis Gate 5.5 offen: der Marker wirkt erst, wenn der Wrapper die
tatsächliche PM2-Startdefinition von `mm` ist.

Keine Zugangsdaten und keine vollständige PM2-Umgebung in Tickets, Logs oder
dieses Dokument schreiben. `ELECTRON_ENABLE_GPU=1` bleibt erhalten. `sonos`
wird nicht geändert. `--update-env` wird nicht verwendet.

## 1. Bisherige Startdefinition aufzeichnen

Auf `mm2`, erst nach einer eigenen Freigabe. Die Ausgabe bleibt lokal, Modus
`600`, und wird nicht committet.

```bash
umask 077
mkdir -p "$HOME/mm2-pm2-preflight"
pm2 describe mm >"$HOME/mm2-pm2-preflight/mm-before.txt"
pm2 describe sonos >"$HOME/mm2-pm2-preflight/sonos-before.txt"
pm2 jlist >"$HOME/mm2-pm2-preflight/jlist-before.json"
pm2 prettylist >"$HOME/mm2-pm2-preflight/prettylist-before.json"
```

Aus `jlist-before.json` den Eintrag `name=mm` und aus `mm-before.txt` nur diese
Felder in die Checkliste übernehmen:

- Benutzer
- Arbeitsverzeichnis
- Interpreter
- Script-Pfad
- Argumente
- ob `ELECTRON_ENABLE_GPU` den Wert `1` hat

Die übrigen Variablen nicht abschreiben. Fehlt eines der sechs Felder, ist die
Preflight-Bedingung nicht erfüllt und die Umstellung beginnt nicht.

## 2. Lokale Sicherung

```bash
cp -a "$HOME/mm2-pm2-preflight/mm-before.txt" \
  "$HOME/mm2-pm2-preflight/mm-before.txt.bak"
pm2 save
cp -a "$HOME/.pm2/dump.pm2" "$HOME/mm2-pm2-preflight/dump-before.pm2"
sha256sum "$HOME/mm2-pm2-preflight/mm-before.txt" \
  "$HOME/mm2-pm2-preflight/dump-before.pm2" \
  >"$HOME/mm2-pm2-preflight/SHA256SUMS"
```

Die Sicherung enthält Geheimnisse. Sie bleibt auf dem Host.

## 3. GPU-Konfiguration prüfen

In `mm-before.txt` muss `ELECTRON_ENABLE_GPU` den Wert `1` haben. Ist das Feld
nicht sichtbar, die Umstellung abbrechen. Den Wert nicht neu setzen und nicht
mit `--update-env` schreiben.

## 4. Guard außerhalb des Live-Moduls installieren

Der Guard ersetzt die PM2-Definition in diesem Schritt nicht.

```bash
install -d -o pi -g pi -m 755 /home/pi/mm2-release
install -m 755 scripts/pm2-mm-guard.sh /home/pi/mm2-release/pm2-mm-guard.sh
sha256sum /home/pi/mm2-release/pm2-mm-guard.sh
```

`/home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow` enthält danach weder den
Guard noch den Wrapper.

## 5. Vollständiger Wrapper

`/home/pi/mm2-release/pm2-mm.sh` hat genau diesen Inhalt. `<recorded-interpreter>`
und `<recorded-arguments>` kommen aus der Checkliste. Sie werden nicht erfunden.

```bash
#!/bin/sh
set -eu
live=/home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow
state=/home/pi/mm2-release/state
deployment_id=""
if [ -f "$state/deployment.json" ]; then
  deployment_id=$(sed -n 's/.*"deploymentId"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' \
    "$state/deployment.json" | head -n 1)
fi
/home/pi/mm2-release/pm2-mm-guard.sh \
  --live "$live" \
  --blocking "$state/blocking" \
  --health-auth "$state/health-auth" \
  --deployment-id "$deployment_id" \
  --state-dir "$state"
exec <recorded-interpreter> <recorded-arguments>
```

Prüfen, bevor PM2 umgestellt wird:

```bash
test -x /home/pi/mm2-release/pm2-mm.sh
grep -F 'pm2-mm-guard.sh' /home/pi/mm2-release/pm2-mm.sh
grep -F 'exec <recorded-interpreter>' /home/pi/mm2-release/pm2-mm.sh && exit 1
sha256sum /home/pi/mm2-release/pm2-mm.sh /home/pi/mm2-release/pm2-mm-guard.sh
```

Die zweite `grep`-Zeile muss fehlschlagen, sobald der Platzhalter ersetzt ist.
Der Wrapper setzt keine Umgebung und ruft `pm2` nicht auf.

## 6. Nur den Prozess mm umstellen

Die gespeicherte PM2-Definition behält Benutzer, Arbeitsverzeichnis,
Interpreter, Argumente und Umgebung. Geändert wird nur das Startscript auf
`/home/pi/mm2-release/pm2-mm.sh`. Der konkrete Befehl ist der aus der
Checkliste abgeleitete `<recorded-start>` mit diesem neuen Script-Pfad.
`--update-env` ist verboten.

```bash
<recorded-start>
pm2 save
```

## 7. Aktive Definition und Resurrection prüfen

```bash
pm2 describe mm >"$HOME/mm2-pm2-preflight/mm-after.txt"
pm2 prettylist >"$HOME/mm2-pm2-preflight/prettylist-after.json"
grep -F '/home/pi/mm2-release/pm2-mm.sh' "$HOME/mm2-pm2-preflight/mm-after.txt"
grep -F 'ELECTRON_ENABLE_GPU' "$HOME/mm2-pm2-preflight/mm-after.txt"
grep -F '/home/pi/mm2-release/pm2-mm.sh' "$HOME/.pm2/dump.pm2"
```

`ELECTRON_ENABLE_GPU` muss `1` bleiben. Die übrigen Variablen nicht ausgeben.
`dump.pm2` und `prettylist-after.json` nicht in ein Ticket kopieren.

## 8. Negativer Start mit Blocking-Marker

```bash
install -d -m 755 /home/pi/mm2-release/state
printf '%s\n' '<recorded-deployment-id>' >/home/pi/mm2-release/state/blocking
pm2 stop mm
pm2 start mm
pm2 describe mm >"$HOME/mm2-pm2-preflight/mm-blocked.txt"
```

Erwartet: der Guard schreibt `blocked-journal` und endet mit Status 1. `mm`
wird nicht `online`. Danach den nur für diese Prüfung angelegten Marker
entfernen, wenn kein Rollback ihn braucht:

```bash
rm -f /home/pi/mm2-release/state/blocking
```

## 9. Autorisierter Start während eines Health Checks

Der Health Check schreibt `health-auth` selbst. Der Operator legt diese Datei
nicht von Hand an. Erwartet wird `allow-health` und danach ein `online`-Prozess,
dessen Script weiterhin der Wrapper ist und dessen `ELECTRON_ENABLE_GPU` `1` ist.
Nach dem Check ist `health-auth` wieder entfernt.

## 10. Rückkehr zur bisherigen Definition

Wenn die Umstellung fehlschlägt oder zurückgenommen wird:

```bash
pm2 stop mm
<recorded-start-previous>
pm2 save
pm2 describe mm >"$HOME/mm2-pm2-preflight/mm-restored.txt"
```

`<recorded-start-previous>` ist der vor Schritt 6 aufgezeichnete Start, nicht
eine neue Annahme. `mm-restored.txt` muss denselben Script-Pfad, dieselbe
Argumentliste, denselben Interpreter, dasselbe Arbeitsverzeichnis und denselben
Benutzer wie `mm-before.txt` zeigen. `ELECTRON_ENABLE_GPU` bleibt `1`.

## 11. sonos bleibt unverändert

```bash
pm2 describe sonos >"$HOME/mm2-pm2-preflight/sonos-after.txt"
pm2 pid sonos
```

Script, Argumente, Interpreter, Benutzer und Arbeitsverzeichnis von `sonos`
stimmen mit `sonos-before.txt` überein. Die PID darf sich nur ändern, wenn
`sonos` aus einem anderen Grund neu gestartet wurde. Diesen Grund protokollieren.
Einen Unterschied an `sonos`, den diese Umstellung verursacht hat, sofort mit
der gesicherten Definition zurücksetzen.

## 12. Fehlgeschlagene Guard-Integration

1. `mm` mit `<recorded-start-previous>` wieder starten.
2. `pm2 save` ausführen.
3. `mm-restored.txt` gegen `mm-before.txt` prüfen.
4. `sonos-after.txt` gegen `sonos-before.txt` prüfen.
5. Den Blocking-Marker entfernen, wenn er nur für den negativen Test angelegt wurde.
6. Wrapper und Guard unter `/home/pi/mm2-release` liegen lassen, aber nicht als Startscript verwenden.
7. Die lokalen Sicherungen nicht löschen und nicht veröffentlichen.

Bis diese Schritte auf `mm2` ausgeführt und ihre Ergebnisse geprüft sind, bleibt
G51-08 offen. Ein Reboot ist damit nicht als abgesichert nachgewiesen.
