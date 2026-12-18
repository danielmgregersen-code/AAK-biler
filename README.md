# Biler – vask, tjek og service

Webapp, der erstatter de individuelle bilskemaer og masterarket i Excel.

* **Bilansvarlige** logger ind med navn og PIN-kode, vælger en bil og bliver ført igennem vasken trin for trin:
  dato → km-stand → udstyr / sort mappe / vildtfløjte → skader og silhuettegning → (er bestilt skade udbedret?) → dæk → service/syn → skade bestilt på værksted → opsummering.
  Dæk, service og skade kan også rettes uden en vask (knappen **Ret oplysninger** på bilen).
* **Centrale medarbejdere (administratorer)** får:
  * **Overblik** – hvor mange biler der er vasket i måneden (samlet og pr. bilansvarlig), forfalden service, service snart, bestilte skader og bemærkninger fra seneste vask.
  * **Alle biler** – en tabel som masterarket, med filtre, sortering, farvemarkering, månedskolonner (km/dato) og eksport til Excel (CSV).
  * **Brugere**, **Lister** (svarer til DimValg: modeller, værksteder, drivmidler, adresser) og **Indstillinger** (varslingsgrænser).
  * **Historik** – alle ændringer på bilerne (hvem, hvornår, fra → til).

Appen virker på telefon, tablet og pc og kan lægges på hjemmeskærmen som en app.

## Kør appen

Kræver [Node.js](https://nodejs.org) version 22.5 eller nyere. Der er ingen andre afhængigheder (databasen er SQLite, som er indbygget i Node).

```bash
npm start
```

Åbn http://localhost:3000. Første gang oprettes brugeren **Administrator** med PIN-koden `0000` (eller værdien af miljøvariablen `ADMIN_PIN`). Skift den med det samme under *Menu → Skift PIN-kode*.

### Prøv med demodata

```bash
npm run demo
npm start
```

Demodata er opdigtede. Log ind som *Anna Demo* (PIN `1234`) eller *Administrator* (PIN `0000`).

Der findes også en demo, der kører helt i browseren uden server: `public/demo.html`. Den bruger `public/demo-api.js`, som efterligner API'et med opdigtede data i hukommelsen (de nulstilles ved genindlæsning). Status- og demologikken deles med serveren via `public/shared/`.

## Indlæs de rigtige data fra Excel

Masterarket konverteres til JSON med et lille Python-script og indlæses derefter:

```bash
pip install openpyxl
python3 tools/masterark_til_json.py MasterarkBiler_2026.xlsx DimValg.xlsx > import.json
npm run import -- import.json 1234
```

* Bilansvarlige oprettes automatisk ud fra kolonnen *Navn* og får PIN-koden fra sidste argument (her `1234`). Giv dem hver deres PIN under *Brugere*.
* Månedskolonnerne (km/dato) bliver til vaske i historikken. Udstyrs- og skadetjek regnes som udført til og med den måned, der står i masterarket.
* Adresser med "(VASK HVER 2. MÅNED)" får vaskeinterval *hver 2. måned*, så de ikke står som manglende i måneder uden vask.
* Importen kan køres igen: biler opdateres ud fra regnr., og vaske, der allerede findes, springes over. **Bemærk:** en ny import overskriver de felter, der står i Excel-filen, også hvis de er rettet i appen.

> Excel-filer, JSON-filer og databasen er udelukket fra git (`.gitignore`), så navne og registreringsnumre ikke havner i repositoriet.

## Drift

| Miljøvariabel | Betydning | Standard |
|---|---|---|
| `PORT` | Port, serveren lytter på | `3000` |
| `DATA_DIR` | Mappe til databasen | `./data` |
| `ADMIN_PIN` | PIN til den første administrator | `0000` |
| `COOKIE_SECURE` | Sæt til `1`, når appen kører bag HTTPS | – |

* Kør appen bag HTTPS (fx en reverse proxy eller en hostingtjeneste som Azure App Service), og sæt `COOKIE_SECURE=1`.
* Al data ligger i én fil: `data/aak-biler.db`. Tag backup af den mappe, eller hent en fuld sikkerhedskopi under *Indstillinger*.
* Databasen kræver en server med vedvarende disk (ikke en "serverless" løsning, der nulstiller filer).

## Sikkerhed

* PIN-koder gemmes som scrypt-hash. Efter 8 forkerte forsøg spærres brugeren i 15 minutter.
* Sessioner er HttpOnly-cookies (SameSite=Strict), og skrivende kald skal være JSON fra samme side.
* Bilansvarlige kan kun rette dæk, service og skade, og kun slette deres egne vaske inden for 7 dage. Alt andet kræver en administrator.

## Udvikling

```bash
npm test
```

```
server/   Node-server: API (api.js), database (db.js), login (auth.js), import
public/   Webappen (HTML/CSS/JS uden byggetrin)
tools/    Konvertering af Excel til import-JSON
test/     Integrationstest
```
