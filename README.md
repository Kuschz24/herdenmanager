# Herdenmanager

Offline-App fürs Handy (Android) für die Mutterkuhhaltung: Tierkartei, AMA-Import, Notizen, Fotos, Tierliste als PDF und Datensicherung.

**Wichtig:** Dieses Repository enthält nur den Programmcode. Alle Tierdaten, Notizen und Fotos liegen ausschließlich auf dem Handy und in den eigenen Sicherungsdateien. Bitte keine echten Tierlisten (CSV) oder Sicherungsdateien hier hochladen.

## Stand: Etappe 1

- Tierkartei mit Stammdaten, Rolle (Kuh, Kalb, sonstiges Tier), Zitzen bei Kühen
- AMA-Tierliste (CSV aus eAMA) importieren und später erneut abgleichen. Der Import ergänzt nur und überschreibt keine eigenen Eingaben still.
- Mutter und Kalb verknüpft, mit Kennzeichen leiblich oder Ammenkalb (Herkunft, Zukaufdatum, Preis)
- Notizen und Fotos je Tier
- Abgang (Schlachtung, Verkauf zur Weitermast, Verendung) ins Archiv
- Tierliste als PDF zum Drucken oder Teilen
- Datensicherung als Datei (Teilen an Google Drive oder pCloud, oder Download für den PC), Erinnerung alle 7 Tage, Zurückspielen
- „Zuletzt erfasst“ auf der Startseite (Anzahl einstellbar)

## Stand: Etappe 2

- Ereignisse je Tier: Brunst (nicht genutzt, auch von smaXtec per Hand übernommen), Belegung, Trächtigkeitsuntersuchung, Kalbung (Kalb gleich anlegen), Behandlung mit Wartezeit, Kastration, eigene Termine
- Fruchtbarkeit je Kuh: Stand (nicht belegt, belegt, trächtig, leer), erwartete Kalbung, Zieltag Belegung, nächste Brunst, Zwischenkalbezeit, Belegungen je Trächtigkeit
- Termine: automatisch aus den Ereignissen, Reiter „Termine“ (heute, morgen, 7 und 30 Tage) mit PDF, Hinweis auf der Startseite
- Listen importieren: AMA-Tierliste und RDV-Liste einzeln oder zusammen, gemeinsame Vorschau; Sammel-TU nach dem Tierarztbesuch
- Nachtrag-Datei (erste Zeile „Herdenmanager-Nachtrag“, dann `Ohrmarke;Name;Art;Datum;Wert;Notiz`): Arten TU (positiv/negativ), Belegung (Wert „geschätzt“ möglich), Kalbung, Brunst, Kastration (Wert „entfällt“ möglich), Schlachttermin, Behandlung (Wert = Wartezeit in Tagen, Notiz = Mittel), Tier (neues Tier, Datum = Geburt, Wert z. B. `Rolle=Kalb, Geschlecht=M, Rasse=PI, Amme=AT…, Zugang=TT.MM.JJJJ`), Abgang (Wert = Abgangsart; Tier kommt ins Archiv). Fügt nur hinzu, Vorschau mit Abwahl.
- Liste ohne Neues: deutlicher Hinweis „Keine Änderungen“, nur Knopf „Zurück“
- Kalbeliste mit PDF, Wartezeit-Sperre beim Tier, Tierliste-PDF mit trächtig und erwarteter Kalbung
- Alle Abstände unter Mehr → Einstellungen, Brunstintervall und Trächtigkeitsdauer auch je Kuh

Geplant: Etappe 3 Schlachtplanung und Archiv-Export, Etappe 4 Futter und Exporte.

## Technik

Reine Web-App (HTML, CSS, JavaScript) ohne Build-Schritt, läuft über GitHub Pages und danach offline (Service Worker). Daten in IndexedDB im Browser. PDF mit [jsPDF](https://github.com/parallax/jsPDF) und [jsPDF-AutoTable](https://github.com/simonbengtsson/jsPDF-AutoTable) (MIT-Lizenz, im Ordner `vendor`).

Bei jeder neuen Version die Zahl `VERSION` in `sw.js` und `APP_VERSION` in `js/app.js` erhöhen, damit das Handy die neue Version lädt.
