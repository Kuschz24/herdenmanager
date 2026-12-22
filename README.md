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
- Nachtrag-Datei (erste Zeile „Herdenmanager-Nachtrag“, dann `Ohrmarke;Name;Art;Datum;Wert;Notiz`): Arten TU (positiv/negativ), Belegung (Wert „geschätzt“ möglich), Kalbung, Brunst, Kastration (Wert „entfällt“ möglich), Schlachttermin, Behandlung (Wert = Wartezeit in Tagen, Notiz = Mittel), Tier (neues Tier, Datum = Geburt, Wert z. B. `Rolle=Kalb, Geschlecht=M, Rasse=PI, Amme=AT…, Zugang=TT.MM.JJJJ`), Abgang (Wert = Abgangsart; Tier kommt ins Archiv). Ergänzt nur, Vorschau mit Abwahl.
- Nachtrag mit mehreren Angaben im Wert, getrennt mit `|`: Belegung `Stier=…`, Behandlung `Art=Impfung|Durch=Tierarzt|Mittel=…`, Abgang `Art=Schlachtung|Kalt=…|HK=U|FK=2|Preis=…|Brutto=…` oder `Art=Verkauf zur Weitermast|Händler=…|Gewicht=…|Preis=…`. Bei vorhandenen Tieren und Belegungen werden nur leere Felder (Stier, Mutter/Amme, Geburt …) ergänzt.
- Belegung gilt als gescheitert nach negativer TU oder wenn vor der nächsten Kalbung noch einmal belegt wurde
- Liste ohne Neues: deutlicher Hinweis „Keine Änderungen“, nur Knopf „Zurück“
- Kalbeliste mit PDF, Wartezeit-Sperre beim Tier, Tierliste-PDF mit trächtig und erwarteter Kalbung
- Alle Abstände unter Mehr → Einstellungen, Brunstintervall und Trächtigkeitsdauer auch je Kuh

## Stand: Etappe 3

- Schlachtplanung je Kalb: Zieltermin 6 Wochen vor der nächsten Kalbung der Mutter bzw. Amme (±2 Wochen), Vorschlag immer am Schlachttag (Dienstag) und mindestens 8 Tage vor dem 1. Geburtstag; ein Tipp übernimmt den Vorschlag, jeder andere Tag ist möglich (nur Warnungen)
- Warnungen: unter 9 Monaten zu jung, über 1 Jahr zu alt, weniger als 8 Tage vor dem 1. Geburtstag, Feiertag am Dienstag, Wartezeit
- Mutter noch nicht belegt: geschätzte Kalbung (vorläufig); Mutter wird nicht mehr belegt: nur Altersgrenze
- Sammeltransport-Vorschläge (höchstens 2 Wochen Abweichung, möglichst gleichmäßig verteilt), Erinnerung „Schlachttermin planen und anmelden“ ab positiver TU der Mutter, Erinnerung bei zwei Kälbern an einer Kuh 3 Wochen nach Geburt bzw. Zugang
- Gegenseitige Hinweise Mutter ↔ Kalb bei „wird nicht mehr belegt“ und Schlachttermin
- Schlachtabrechnung (PDF „Gutschrift - Schlachttiere“) einlesen, auch über „Teilen“: Gewicht, Handels- und Fettklasse, Preise, Abzüge; PDF hängt am Tier; Eingabe von Hand möglich
- Verkauf zur Weitermast mit Händler, Gewicht, Gesamtpreis und Beleg
- Archiv mit Kennzahlen (Ø Schlachtalter, Gewicht, Preis, Klassen) und ZIP-Export je Jahr oder Zeitraum (CSV für Excel, Fotos, Abrechnungen)

Geplant: Etappe 4 Futter und Exporte.

## Technik

Reine Web-App (HTML, CSS, JavaScript) ohne Build-Schritt, läuft über GitHub Pages und danach offline (Service Worker). Daten in IndexedDB im Browser. PDF mit [jsPDF](https://github.com/parallax/jsPDF) und [jsPDF-AutoTable](https://github.com/simonbengtsson/jsPDF-AutoTable) (MIT-Lizenz, im Ordner `vendor`). Schlachtabrechnungen werden mit [pdf.js](https://github.com/mozilla/pdf.js) 4.10.38 (Apache-2.0, `vendor/pdfjs`) am Handy gelesen.

Bei jeder neuen Version die Zahl `VERSION` in `sw.js` und `APP_VERSION` in `js/app.js` erhöhen, damit das Handy die neue Version lädt.
