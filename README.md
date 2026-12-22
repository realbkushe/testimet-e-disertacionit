# Testimet e disertacionit

Kjo paketë shoqëron Shtojcën C të disertacionit **«Implementimi i rrjedhës së funksionimit të bizneseve në teknologjinë e regjistrave të shpërndarë»**. Ajo përmban provat për prototipin AL-Delivery, prototipin BeeTraceability dhe prototipin e recetës elektronike. Tabelat CSV dhe grafikët krijohen automatikisht nga çdo ekzekutim i benchmark-ut.

## 1. Ekzekutimi i benchmark-ut të plotë

Shpaketoni arkivin dhe hapni terminalin në dosjen ku ndodhet skedari `benchmark-i-plote.sh`. Për konfigurimin e Kapitullit V përdorni Ubuntu 22.04, Node.js 20.19 ose një version më të ri të serisë 20, Python 3 me `venv`, OpenSSL dhe Docker me Docker Compose. Në Windows mund të përdorni Ubuntu përmes WSL2, me integrimin e Docker të aktivizuar. Nisja e parë kërkon lidhje me internetin për të shkarkuar paketat dhe imazhet e rrjeteve.

```bash
bash benchmark-i-plote.sh
```

Skripti përgatit kontratat, llogaritë dhe të dhënat e provës. Ai nis me radhë mjedisin që i përket secilit prototip dhe e mbyll pasi përfundojnë matjet përkatëse.

| Prototipi | Mjedisi i matjes |
|---|---|
| Prototipi AL-Delivery | Hardhat |
| Prototipi BeeTraceability | Thor Solo |
| Prototipi i recetës elektronike | Hyperledger Fabric |


```bash
bash benchmark-i-plote.sh --quick
```

Mund të ekzekutoni edhe benchmark-un e plotë vetëm për një prototip. Për prototipin BeeTraceability mund të përdorni komandën e mëposhtme.

```bash
bash benchmark-i-plote.sh --target beetraceability
```

Për dy prototipet e tjera përdorni `al-delivery` ose `e-prescription` në vend të `beetraceability`.

## 2. Prova lokale dhe demonstrimi i rrjedhave

Nëse doni të provoni paketën në një kompjuter pa Docker, mund të përdorni modalitetin lokal. Me Node.js dhe Python të instaluar, nga e njëjta dosje mund të ekzekutoni me radhë komandat e mëposhtme.

```sh
npm ci --ignore-scripts
npm run setup:prototipet
python -m pip install -r figurat/requirements.txt
npm run prove
```

Nëse Python-i në sistemin tuaj hapet me `python3`, përdorni `python3` në komandën e instalimit. Prova lokale përdor Ganache për prototipin AL-Delivery dhe prototipin BeeTraceability. Për prototipin e recetës elektronike, ajo ekzekuton *chaincode*-in me një regjistër në memorie. Mjedisi i përdorur shënohet në rezultatet e secilës seri.

Për të parë si funksionon një rrjedhë nga fillimi në fund, mund të përdorni komandën e demonstrimit.

```sh
npm run demonstrim
```

Demonstrimi ndjek skenarët e plotë, si hapja dhe vendimmarrja për një transferim. Benchmark-u mat operacione të veçanta, si koha e konfirmimit të një kërkese që është përgatitur më parë. Përmbledhja e demonstrimit ruhet në `summary/demonstrim.csv`.

## 3. Ku gjenden rezultatet?

Në fund të ekzekutimit, terminali shfaq shtegun e dosjes së provës. Si parazgjedhje, çdo ekzekutim merr një dosje të re brenda `rezultate/`.

| Skedari ose dosja | Çfarë mund të gjeni aty |
|---|---|
| `summary/serite.csv` | Një rresht për çdo seri, me prototipin, profilin, nivelin e njëkohshmërisë dhe rezultatet |
| `summary/grupet.csv` | Përmbledhjen e përsëritjeve për secilin konfigurim |
| `summary/manifest.json` | Mjedisin, pajisjen dhe parametrat e përdorur gjatë provës |
| `raw/` | Rezultatin dhe kontrollet e secilit operacion të matur |
| `figurat/` | Grafikët në PNG dhe SVG, përfshirë treguesit R1–R7, kapacitetin përpunues dhe vonesën |

Për një lexim të parë, mund të hapni `summary/serite.csv` në Excel dhe pastaj të shihni grafikët në `figurat/`. Kur krahasoni dy ekzekutime, manifesti ju ndihmon të kontrolloni nëse janë përdorur të njëjtat mjedise dhe të njëjtët parametra.

## 4. Çfarë matet gjatë benchmark-ut?

Benchmark-u i plotë përdor tri profile. **WRITE** përfshin veprime që ndryshojnë gjendjen, **READ** përfshin lexime dhe **MIXED** ndërthur të dyja sipas përbërjes së përcaktuar për secilin prototip. Kur një veprim ka nevojë për një objekt që ekziston tashmë, skripti e përgatit përpara matjes. Për shembull, një kërkesë transferimi hapet paraprakisht kur operacioni që do të matet është konfirmimi i saj.

Çdo profil provohet me deri në **1, 5, 10 dhe 25 operacione aktive njëkohësisht**, me pesë përsëritje për secilin konfigurim. Çdo seri ka 100 operacione paraprake dhe 1000 operacione të matura. Për të tre prototipet, matrica e plotë përmban **180 seri dhe 180000 operacione të matura**.

Treguesit **R1–R6** tregojnë sa prej kontrolleve funksionale të zbatueshme u përmbushën. **R7** tregon përqindjen e operacioneve që përfunduan me rezultat teknikisht të vlefshëm. Për shembull, një refuzim i kryer sipas rregullave mund të jetë një operacion teknikisht i vlefshëm. Kontrolli funksional shqyrton edhe nëse refuzimi pati pasojën e pritur në rrjedhë.
