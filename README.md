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

Geplant: Etappe 2 Fruchtbarkeit und Erinnerungen, Etappe 3 Schlachtplanung und Archiv-Export, Etappe 4 Futter und Exporte.

## Technik

Reine Web-App (HTML, CSS, JavaScript) ohne Build-Schritt, läuft über GitHub Pages und danach offline (Service Worker). Daten in IndexedDB im Browser. PDF mit [jsPDF](https://github.com/parallax/jsPDF) und [jsPDF-AutoTable](https://github.com/simonbengtsson/jsPDF-AutoTable) (MIT-Lizenz, im Ordner `vendor`).

Bei jeder neuen Version die Zahl `VERSION` in `sw.js` und `APP_VERSION` in `js/app.js` erhöhen, damit das Handy die neue Version lädt.
