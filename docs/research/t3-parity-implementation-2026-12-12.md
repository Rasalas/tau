# T3-Code-Abgleich vom 12. Dezember 2026

Ausgangspunkt war Tau `68939f443e`. Zwischen dem [letzten Abgleich](t3-parity-implementation-2026-10-29.md) und dem geprüften [T3-Code-Stand `b4a938febcf`](https://github.com/pingdotgg/t3code/tree/b4a938febcf7780272e4440aaf0d4052e9687666) liegen 10.671 Commits. Die Auswahl konzentriert sich auf Antigravity, häufige Bedienwege und große Arbeitsbereiche. Sie deckt keinen vollständigen Funktionsvergleich aller Clients und Anbieter ab.

## Antigravity und Google-Konten

[Google erlaubt in Abschnitt 6](https://antigravity.google/terms/) eine eigene Oberfläche für die unveränderte Antigravity-Laufzeit über unterstützte Schnittstellen wie ACP. Die direkte Verwendung der Anmeldedaten außerhalb der Laufzeit und der Einsatz als reiner Modellproxy sind untersagt. Google nennt als mögliche Folge eine Sperre des Antigravity-Zugangs und schließt in diesem Abschnitt Auswirkungen auf das übrige Google-Konto aus.

- Tau verwendet [`agy acp`](https://antigravity.google/docs/ide/extensions/acp/) aus einer expliziten Konfiguration, vom PATH oder aus einer eigenen, per SHA-256 und Größe geprüften Installation. Die Version 1.5.29 stammt aus dem [ACP-Register](https://github.com/agentclientprotocol/registry/blob/main/antigravity-acp/agent.json). T3 Code priorisiert ebenfalls [die lokale CLI](https://github.com/pingdotgg/t3code/commit/82a879acd97).
- Die [Anmeldung](https://github.com/pingdotgg/t3code/commit/944d1820e2b) startet in den Einstellungen. Google übernimmt den Codeaustausch. Tau prüft bei einer eingefügten Rücksprungadresse das Ziel und den zur Anmeldung gehörenden Zustand. Die bisherige Profilablage für Gespräche bleibt erhalten. Der Wechsel vom alten ACP-Server erfordert eine neue Anmeldung. Eine gemeinsame Anmeldung im Systemschlüsselbund kann auch die CLI im Terminal betreffen.
- Pi darf einen Antigravity-Abonnementzugang auch bei wiederhergestellten Threads und Hintergrundaufgaben nicht direkt verwenden. Die Sperre gilt im Host. Gemini-API-Schlüssel und Agent Platform bleiben verfügbar.
- Die Verbrauchsanzeige ist eine bewusste Freigabe pro Anmeldung. T3 Code hat [interne Google-Endpunkte entfernt](https://github.com/pingdotgg/t3code/commit/96423cb5e26), [die CLI angebunden](https://github.com/pingdotgg/t3code/commit/2674f6dcaae) und [den Entzug der Freigabe berücksichtigt](https://github.com/pingdotgg/t3code/commit/a279138b98a). Tau verwendet ausschließlich das ab Version 1.5.22 [dokumentierte `agy usage --json`](https://antigravity.google/docs/cli/reference/). Es sendet dafür keinen Modellprompt.
- Bei dateibasierter Anmeldung verweist ein temporäres Verzeichnis auf das ACP-Profil. Nur die CLI öffnet die Anmeldedatei. Tau kopiert kein Token und liest keine E-Mail-Adresse daraus. Die Anzeige verwendet eine zufällige Kennung, daher werden gleiche Google-Konten auf unterschiedlichen Geräten nicht automatisch zusammengeführt. Bei verweigertem Zugriff oder einem Anmeldewechsel enden die Abfragen. Bereits angezeigte Werte können bis zur nächsten Aktualisierung im Cache bleiben.

Die [Einrichtung](../runtimes.md#antigravity) beschreibt die Schritte für bestehende Installationen. Die [Oktober-Recherche](antigravity-quota-2026-10.md) dokumentiert den inzwischen überholten Stand.

## Bedienung und Performance

| Bereich | Umsetzung in Tau | Referenz in T3 Code |
| --- | --- | --- |
| Terminal | Suche im aktuellen Terminal samt Verlauf, kurzer Auswahl als Suchtext, Tastaturnavigation und begrenzten Hervorhebungen | [Terminalsuche](https://github.com/pingdotgg/t3code/commit/36697b5046f) |
| Modellauswahl | Ein eindeutiger Suchbegriff wie `agy` führt bei fehlenden Modellen zu Installation oder Anmeldung. Unbekannte Anbieter lassen sich aus der Suche hinzufügen. Kontrastmodus und reduzierte Bewegung werden berücksichtigt. | [Anbieter](https://github.com/pingdotgg/t3code/commit/c91e94830d2), [Kontrast](https://github.com/pingdotgg/t3code/commit/7a2f70e2631), [Bewegung](https://github.com/pingdotgg/t3code/commit/994feb8fb86) |
| Seitenleiste | Identische Thread- und Projektzeilen bleiben bei einer erneuten Verbindung erhalten. Einzelne Thread-Zugriffe nutzen einen Index. Werkzeugereignisse lösen keinen vollständigen Durchlauf der Thread-Liste aus. | [Erneute Verbindung](https://github.com/pingdotgg/t3code/commit/5074e01102b) |
| Projekte und Verbrauch | Projektfilter bereiten die Auswahl einmal vor. Die Suche nach dem zuletzt aktiven Projekt überfliegt Threads und Projekte jeweils einmal. Der Verlauf der Limits vermeidet doppelte Schreibvorgänge für bereits gespeicherte Messungen. | [Große Projektlisten](https://github.com/pingdotgg/t3code/commit/247dbcafd1b) |

Tau komprimiert den JavaScript-Code seiner mitgelieferten Desktop-Kits nach der Auflösung gemeinsam genutzter Module. Fehlerberichte behalten Funktionsnamen und Quellzuordnungen. Eigene Erweiterungen durchlaufen weiterhin den bisherigen Build.

## Grenzen der Prüfung

Die reale CLI wurde auf macOS mit Apple Silicon bis zum Google-Anmeldelink geprüft. Anmeldungen, abgelehnte Zugriffe und Limitdaten wurden mit lokalen Testprogrammen simuliert. Ein Test mit 10.000 synthetischen Threads prüfte wiederholte Indizes, Zeilenzugriffe und Werkzeugereignisse. Er misst die Datenhaltung im Client und erlaubt keine Aussage zur gesamten Startzeit.

## Nachtrag vom 13. Dezember 2026 zur Modellwahl

T3 Code hat unter anderem [die Anbietersuche nach Aktualität sortiert](https://github.com/pingdotgg/t3code/commit/3fcb5a5d98c), [Akzente in der Suche berücksichtigt](https://github.com/pingdotgg/t3code/commit/5ebac101a63) und [Escape bei fokussiertem Favoriten repariert](https://github.com/pingdotgg/t3code/commit/39ec862ef73). Tau berücksichtigt diese Fälle in der Modellwahl. Das [neue Codex-Standardmodell](https://github.com/pingdotgg/t3code/commit/5769aab5fc8) ist ein Beispiel für den Unterschied zwischen Verfügbarkeit und Auswahl. Tau übernimmt die vom Konto gemeldeten Modelle und lässt die eigene Auswahl bestehen.

- Der Host lädt die zuletzt geprüften Einträge von der Festplatte. Ein Hintergrundlauf prüft die Verzeichnisse nach sechs Stunden und die Listen der Laufzeiten stündlich. Eine manuelle Aktualisierung holt auch während einer laufenden Cache-Abfrage eine frische Antwort. Meldet eine Laufzeit eine fehlende Anmeldung, werden ihre bisherigen Angebote ausgeblendet.
- Wie bei [Antigravity in T3 Code](https://github.com/pingdotgg/t3code/commit/dde7b49df16) liefert die laufende ACP-Sitzung die unterstützten Denkstufen. Tau merkt sie sich pro Modell und Konto, meldet Änderungen an die Entwurfsansicht und übernimmt beim Modellwechsel nur gültige Einstellungen.
- Der [Pages-Workflow](../../.github/workflows/pages.yml) untersucht alle sechs Stunden 23 Anbieter in den veröffentlichten Pi-Daten. Er prüft die [npm-Signatur](https://docs.npmjs.com/about-registry-signatures/) und den Paket-Hash. Er übernimmt nur Chatmodelle mit einer kompatiblen vorhandenen Vorlage. Die Signierung mit dem Tau-Schlüssel erfolgt in einem separaten Job. Die [Betriebsdokumentation](../runtimes.md#publishing-model-data) beschreibt Ausnahmen und Grenzen.
- Im lokalen Probelauf mit Pi 1.10.0 ergaben sich 375 Einträge einschließlich der fünf bestehenden Ausnahmen. Alle Einträge ließen sich in einer laufenden und einer neu erzeugten Pi-Laufzeit auflösen. Auch der unveränderte Leser von Tau 0.7.47 prüfte die Testsignatur und ergänzte 370 Modelle. Fünf der 375 kannte die mitgelieferte Pi-Version bereits. Das öffentliche Verzeichnis von [models.dev](https://models.dev/) belegte im lokalen Cache rund 0,54 MB. Die Zahlen beziehen sich auf den geprüften Stand. Sie sagen nichts über die Freischaltung einzelner Modelle für ein bestimmtes Konto aus.
- In einer isolierten Desktop-Instanz mit Testschlüssel zeigte **New releases** die jüngsten verfügbaren Modelle zuerst. GPT-5.5 blieb ausgewählt. Die manuelle Aktualisierung zeigte im Offlinebetrieb den Status und den Zeitpunkt des letzten erfolgreichen Abrufs. Für diesen Test wurde keine Modellanfrage versendet.

Der automatische Veröffentlichungsweg wird nach Integration auf `main` und dem ersten erfolgreichen Pages-Lauf wirksam. Für den lokalen Test wurden weder Produktionsschlüssel verwendet noch neue Kataloge veröffentlicht. Ein neuer Anbieter, ein neues API-Protokoll oder ein geänderter Anmeldeweg kann weiterhin eine Anpassung der Laufzeit erfordern.

### Weitere Bedienwege

Beim [weiteren Abgleich bis `2e81399f165`](https://github.com/pingdotgg/t3code/tree/2e81399f165ed9670ff8684c57dc173be07f3296) wurden auch [Projektfilter](https://github.com/pingdotgg/t3code/commit/c7cf6ecf7c3) und [Rechnernamen in der Seitenleiste](https://github.com/pingdotgg/t3code/commit/ff273bb91d9) geprüft. Tau bestimmt die Schreibrichtung für die Namen separat, damit bei arabischen und hebräischen Bezeichnungen der Anfang sichtbar bleibt und die Anordnung der Bedienelemente stabil bleibt. Ein Test prüft Auswahl und Suche mit einem arabischen Projektnamen. Der Sprung von der Verbrauchsanzeige direkt zu den Limits und die Textansicht für M4-Makros waren in Tau bereits vorhanden.

Der nächste Abschnitt zum [Abgleich der Bedienwege](#weitere-prüfungen-am-13-dezember) behandelt die mobile Tastatur und unterbrochene Git-Operationen.

### Neue Modelle ohne laufende Tau-Veröffentlichungen

Der Abgleich berücksichtigt auch [die Trennung von Modellgrößen bei T3 Code](https://github.com/pingdotgg/t3code/commit/da5bf963034), [Hinweise auf CLI-Updates](https://github.com/pingdotgg/t3code/commit/7b57b723d3b) und den [Eintrag für GPT-6.3 Astra](https://github.com/pingdotgg/t3code/commit/36df167dc70). Die T3-Code-Schnittstelle für Codex kennt die Felder `upgrade` und `upgradeInfo.model`. Tau prüft den gemeldeten Nachfolger gegen die aktuelle Modellauswahl. Fehlt bei der Suche ein Modell und liegt für die passende CLI ein Update vor, zeigt Tau das auf Desktop und Telefon an. Ein Update allein garantiert keinen Zugang.

- Der Host vergleicht erfolgreiche Antworten derselben Laufzeit. Neue IDs ohne Veröffentlichungsdatum bekommen nach dem ersten Abgleich einen eigenen Zeitstempel. Dadurch kann auch ein Anbieter ohne öffentliches Verzeichnis neue Modelle melden. Ein konkretes Veröffentlichungsdatum hat Vorrang. Die Markierung läuft nach vier Wochen aus.
- Die Versionsprüfung berücksichtigt Anbieter, Modellreihe, Größe, Variante und Abrechnung. Sie erkennt beispielsweise den Schritt von Gemini 3.9 Pro zu 3.10 Pro. Eine andere Modellreihe löst höchstens einen neutralen Hinweis aus. Bei bekannten höheren API-Preisen führt **Review** zur gefilterten Auswahl. Die Entscheidung bleibt beim Nutzer.
- [GitHub deaktiviert Zeitpläne in öffentlichen Repositories nach 60 Tagen ohne Aktivität](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows). Deshalb kann der neue Host die Daten für 23 unterstützte Pi-Anbieter auch direkt aus dem signierten npm-Paket lesen. Die Signatur, der SHA-512-Hash und die lokal vorhandenen API-Vorlagen begrenzen die Übernahme. Beim Neustart prüft der Host das gespeicherte Paket erneut. Ein eigenes Katalogziel deaktiviert diesen Weg.
- Mit Pi 1.10.0 ergaben die direkte Ergänzung des bisherigen Katalogs und der Pages-Generator dieselben 375 Kombinationen aus Anbieter, Modell-ID und Vorlage. Ohne Netzwerk blieb die Liste nach einem Neustart vollständig. In der isolierten Desktop-App erschien für GPT-6.2 Astra ein Hinweis auf GPT-6.3 Astra. **Switch** wechselte das Modell im Entwurf. Die Veröffentlichungsdaten waren simuliert. Der Test verwendete weder ein echtes Konto noch einen Modellaufruf.

Bestehende Installationen brauchen für diese Hinweise und die direkte npm-Abfrage einmalig die neue Client- und Host-Version. Der signierte Katalog bleibt für ältere kompatible Installationen nutzbar. Änderungen an Anmeldeverfahren, API-Protokollen, Paketformaten oder Vertrauensschlüsseln können weitere Updates erfordern.

## Weitere Prüfungen am 13. Dezember

Verglichen wurde [T3 Code bis `522e9aa9ced`](https://github.com/pingdotgg/t3code/tree/522e9aa9cedfe2d95a32d944c74ebba5850546dd). Die Tabelle nennt die geprüften Abläufe und ihre Grenzen.

| Bereich | Ergebnis in Tau | Bezug |
| --- | --- | --- |
| Git | Commit, Merge und Aufräumen prüfen den Zustand des betroffenen Worktrees. Die Prüfung erkennt unterbrochene Sequenzen, Bisect, Indexsperren und Merge-Autostash, auch bei sauberer Statusausgabe. Tests prüfen einen echten Merge mit Autostash, einen laufenden Bisect und ein Repository mit Reftable. | [Unterbrochene Sequenz](https://github.com/pingdotgg/t3code/commit/0e250fa6f6c), [Autostash](https://github.com/pingdotgg/t3code/commit/443f5075015) |
| Dateien | Dateibefehle behandeln Sonderzeichen wie `*` als Teil des Namens. Die Bereinigung lässt befüllte Submodulverzeichnisse stehen, auch ohne `.gitmodules`. Das gilt vorsorglich ebenfalls für initialisierte Submodule. | [Dateien in Gitlinks](https://github.com/pingdotgg/t3code/commit/e7d149165d1) |
| Mobile Vorschau | Die Touch-Oberfläche kennt die Position sichtbarer Textfelder aus dem letzten geänderten Bild. Sie kann die lokale Tastatur bei der Berührung öffnen und maskiert Eingaben bis zur Bestätigung. Lesende Verbindungen erhalten keine Feldgrenzen. Eingebettete Frames und Shadow-DOM brauchen gegebenenfalls einen zweiten Tipp. | [Tastatur in der Vorschau](https://github.com/pingdotgg/t3code/commit/7986bf8a1a9) |
| Push | **Only when a thread needs me** unterdrückt reine Erfolgsmeldungen auf allen gekoppelten Telefonen dieses Hosts. Die Einstellung wurde zwischen einem isolierten Desktop und einem lokalen Chromium-Client im iPhone-Layout in beiden Richtungen geprüft. | [Benachrichtigungsauswahl](https://github.com/pingdotgg/t3code/commit/ee8afcedf00) |
| Reviews | Ein einzelner Link öffnet die Anfrage in der Suche direkt. Die Ansicht zeigt die GitHub-Entscheidung getrennt von einzelnen Stimmen. Bei bestätigten Leserechten oder Triage-Rechten erklärt sie den Einfluss der eigenen Freigabe auf [verpflichtende Reviews](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches#require-pull-request-reviews-before-merging). | [Links](https://github.com/pingdotgg/t3code/commit/90e275a07a0), [Review-Status](https://github.com/pingdotgg/t3code/commit/fdb7477d599) |
| Anhänge | **Resize large images** gilt pro Gerät. Ohne Verkleinerung bleiben die Eingabedaten erhalten. Bei der Verkleinerung großer PNGs liest Tau die Abmessungen vorab aus 24 Bytes und spart die Base64-Kopie des Originals. | [Bildgröße](https://github.com/pingdotgg/t3code/commit/02669201107) |
| Pi-Import | Bei erkannten Skill-Blöcken stammt der Titel aus dem anschließenden Benutzertext oder dem Skill-Namen. Der Sitzungsindex liest gezielt die bisherigen Platzhalter noch einmal. | [Pi-Importe](https://github.com/pingdotgg/t3code/commit/34977e48f58) |

Bei der [Modellaktualisierung](../runtimes.md) holt ein geöffneter Picker eine überfällige Hintergrundprüfung nach. Fehlerhafte öffentliche Quellen erhalten zunächst nach einer Minute einen weiteren Versuch. Bei fortlaufenden Fehlern verdoppelt sich die Wartezeit bis höchstens eine Stunde. Erfolgreich geprüfte Quellen behalten ihre normale Laufzeit. Ein Test simuliert acht Stunden Ruhezustand, gleichzeitige Aufrufe und die Rückkehr einer ausgefallenen Quelle. Die Nachfolgersuche kann eine passende Zwischenversion empfehlen, wenn die höchste Version das bisherige Kontextfenster verkleinern würde.

Der erste Tastaturtest verwendete simulierte Touch-Ereignisse. Beim anschließenden Versuch in der nativen App trat ein zusätzlicher Fehler auf. Der Abschnitt zur iOS-App beschreibt den Befund und die Korrektur. Ein physisches iPhone, die Zustellung über echte Push-Dienste und ein vollständiger Vergleich aller Plattformen und Funktionen bleiben offen. Die Tests haben keine Reviews auf externen Repositories abgegeben.

### Lokale Prüfergebnisse

Der gemeinsame Durchlauf umfasste 960 Tests in 64 ausgewählten Testdateien. Zusätzlich liefen 137 Komponententests mit 30 Millisekunden künstlicher Renderverzögerung. Die Typprüfungen für Renderer, Electron, Kits, Erweiterungsschnittstelle und Mobilclient sowie der Bau der Dokumentation und aller drei Clients waren erfolgreich. Oxlint meldete auf den geänderten Dateien keine Fehler und 16 bereits zuvor vorhandene Warnungen.

Die komprimierten JavaScript-Dateien des Renderers blieben mit 579.410 von 580.000 Bytes für Desktop und 591.364 von 592.000 Bytes für Web knapp unter den bestehenden Grenzen. Die Aufteilung der Hilfsfunktionen für Senden und mobile Navigation sparte beim letzten Vergleich eine Datei pro Build, 493 Bytes auf dem Desktop und 512 Bytes im Web. Diese Werte betreffen die übertragenen Größen. Sie messen keine Reaktionszeiten.

## Abgleich mit T3 Code bis 89870612ff0

Seit dem vorigen Vergleich enthält der [geprüfte Stand von T3 Code](https://github.com/pingdotgg/t3code/tree/89870612ff04952c230126723b0f8679eba798a9) 64 weitere Commits. Die folgenden Ergebnisse beziehen sich auf einzelne Bedienwege.

### Modellwahl und Aktualisierung

- **New releases** zeigt auf dem Telefon die neuesten Einträge über alle Laufzeiten hinweg. Die zweite Zeile unterscheidet beispielsweise Pi mit API-Abrechnung von Codex mit Abo. Suche und Favoriten lassen sich damit kombinieren. Die Liste verwendet dieselben Modellgruppen wie der Desktop und spart auf dem Telefon den Aufbau der Desktopzeilen.
- **Refresh models** steht direkt unter der mobilen Suche. Ein Gerät, das während einer laufenden Prüfung aktualisiert, erhält das Ergebnis desselben Durchlaufs. Auch die Hinweise für npm, [Homebrew](https://github.com/pingdotgg/t3code/commit/b55844a66ca) und Cursor berücksichtigen eine neue Prüfung. Die Installation bleibt ein eigener Vorgang.
- Wechselt die registrierte Konfiguration während einer Abfrage, übernimmt der Host die verspätete Modellliste der alten Konfiguration nicht. Auch eine fehlgeschlagene Abfrage greift nur auf die im aktuellen Prozess passende Liste zurück. Beim Start dienen gespeicherte Listen weiterhin als erste Anzeige.
- Der Test mit deaktivierten Downloads zeigte GPT-6.3 Astra im lokalen Katalog. Die App nannte den Zeitpunkt der letzten erfolgreichen Prüfung und behielt die Auswahl. Das belegt die Anzeige im Offlinebetrieb. Welche Modelle ein Konto tatsächlich ausführen darf, entscheidet die jeweilige Laufzeit. Bei Antigravity kommt die Liste aus einer Sitzung der offiziellen CLI.

### iOS-App und Push

Die native App wurde im iPhone-Duo-Simulator mit einer isolierten Desktop-Instanz gekoppelt. In der Fernvorschau erreichte der erste Tipp das Textfeld der lokalen Testseite. Ein nachträglicher Mausklick von WebKit nahm dem Eingabefeld auf dem Telefon sofort wieder den Fokus. Tau unterbindet diesen zusätzlichen Klick in der bedienbaren Touch-Vorschau. Danach öffnete sich die Tastatur mit dem ersten Tipp, der Text kam auf der Seite an und ein Passwortfeld aktivierte die geschützte Eingabe. Die Modellauswahl beachtet den seitlichen Bildschirmrand, damit der Favoritenfilter erreichbar bleibt.

Der Verbindungstest bestand alle 81 Schritte einschließlich Verschlüsselung, Signaturprüfung und Widerruf. APNs, FCM und das Relay liefen lokal mit Testschlüsseln. Die Kopplung wurde widerrufen und die Test-App entfernt. Ein physisches Telefon, echte Push-Zustellung und ein persönliches Google-Konto waren nicht Teil des Tests.

### Weitere Bedienwege und Prüfungen

In der [Threadsuche](https://github.com/pingdotgg/t3code/commit/4480110b575) wechseln Cmd+G und Cmd+Shift+G zwischen älteren und neueren Treffern. Auf Windows und Linux übernimmt Ctrl die Rolle von Cmd. Im isolierten Desktop wechselte die Anzeige von 1 auf 2 und zurück, ohne die Branch-Auswahl zu öffnen. Die Bildansicht verarbeitet [Trackpad-Gesten](https://github.com/pingdotgg/t3code/commit/d3a977ea515) für das geöffnete Bild. [Lange Branch-Namen](https://github.com/pingdotgg/t3code/commit/89870612ff0) können in den mobilen Commit- und Anfrageformularen sowie in Bestätigungen umbrechen.

490 Tests in 36 ausgewählten Dateien liefen erfolgreich. Von diesen Tests liefen 109 zusätzlich mit 30 Millisekunden Renderverzögerung. Alle fünf betroffenen Typprüfungen, Desktop-, Web- und iOS-Simulator-Builds waren erfolgreich. Oxlint meldete in der Auswahl acht Hinweise zur Barrierefreiheit und keine Fehler. Das komprimierte JavaScript benötigte 579.781 von 580.000 Bytes für Desktop und 591.802 von 592.000 für Web. Die Reserve ist klein. Ein vollständiger Funktions- und Leistungsvergleich über alle Plattformen steht aus.
