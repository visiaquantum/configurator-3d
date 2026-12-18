# Contratto GLB e manifest del catalogo

Versione 2 · 5 novembre 2026. Formato dei file che il cliente consegna (GLB) e
che scriviamo insieme al cliente (manifest), letti dalla libreria senza codice
specifico per prodotto. Implementazione: `src/lib/io/productCatalog.ts`
(costruzione del catalogo), `src/lib/assembly/manifest.ts` (schema),
`src/lib/io/itemSnaps.ts` (marker), `src/lib/io/anchors.ts` (ancoraggi),
`src/lib/io/catalogCheck.ts` (controllo). Esempio reale:
[`catalog/manifest.json`](../catalog/manifest.json).

## 1. GLB (T06)

### Unità, assi, origine

| Regola | Prodotti | Veicoli |
| --- | --- | --- |
| Unità | metri, scala 1:1 | metri, scala 1:1 |
| Asse verticale | +Y | +Y |
| Origine | libera: il configuratore usa il centro del corpo visibile | centro del pianale |
| Orientamento | pezzi tra i fianchi: larghezza lungo X, fronte verso +Z; fianchi: profondità lungo X (dietro 0 → fronte), altezza Y, faccia esterna a Z = 0, gemello verso −Z | marcia lungo Z |

Un GLB non in metri si accetta solo con una correzione `scale` legata al file
(§ 5); il controllo del catalogo segnala ingombri sotto 2 mm o sopra 5 m.

### Nome e cartella

- Nome file = codice prodotto: `KDW40236.glb`.
- Una sottocartella per categoria (`MONTANTI/`, `ORIZZONTALI/`, `ANTINE/`,
  `ACCESSORI/`); i veicoli nella cartella principale o in `VEICOLI/`.
- L'id di catalogo è il codice normalizzato: minuscole, solo lettere e cifre
  (`PTBM-31.glb` → `ptbm31`). Due file che si normalizzano allo stesso id sono
  un errore bloccante (`code-duplicate`).

### Marker di aggancio

```
SNAP_<TIPO>__<NOME>        es. SNAP_FRONTALE__END_A, SNAP_SOVRAPPOSIZIONE__TESTA
```

- `<TIPO>`: famiglia di aggancio (`FRONTALE`, `POSTERIORE`, `LATERALE`,
  `TERRA`, `SOVRAPPOSIZIONE`, `APPOGGIO`…). Diventa il `kind`, in minuscolo.
- `<NOME>`: id del punto, unico nel file e uguale a ogni riesportazione. Diventa
  l'id, in minuscolo (`END_A` → `end_a`). Solo lettere, numeri e `_`.
- Il marker è un cubetto di circa 1 mm **centrato sulla superficie di
  contatto**, al centro del foro di fissaggio, su una faccia e non su uno
  spigolo. Tolleranza del controllo: 0.2 mm dal piano della faccia.
- Prodotti appesi ai fianchi: il marker sta sulla faccia della staffa che
  appoggia contro la lamiera, a entrambe le estremità.
- Fianchi forati: nessun marker sui fori; li genera la colonna di fori (§ 3).
- I nomi si leggono come scritti nel GLB, prima che il caricatore aggiunga
  `_1` ai nomi ripetuti: un nome ripetuto è un errore (`marker-duplicate`).
- Marker vecchi `SNAP_<TIPO>` / `SNAP_<TIPO>-N`: ancora letti, numerati
  nell'ordine del file (`frontale-1`, `frontale-2`…), e segnalati
  (`marker-legacy`): una riesportazione li rinumera.

### Regole e veicoli

- Regole nel nome del nodo: `RULE_MIRRORPAIR_D<mm>.<mm>…`,
  `RULE_AUTOSNAPGRID` (vedi [glb-conventions.md](glb-conventions.md)).
- Veicoli: un solido `Body_interior` che delimita il vano; un cubetto
  `anchor_<NOME>` per ogni ancoraggio a pavimento, appoggiato sul pianale: la
  posizione è il **centro della geometria** del cubetto, non l'origine del
  nodo; porte come nodi separati con nome stabile.

### Esportazione reale del cliente

Il controllo del catalogo gira sui GLB attuali del cliente (SolidWorks,
`public/models`): sono leggibili, in metri, con marker vecchi numerati e
cubetti appoggiati sulla faccia (centro 0.5 mm fuori). Il rapporto li elenca
(`marker-legacy`, `marker-off-surface`); le correzioni del manifest li rendono
utilizzabili. Una prima esportazione con i nomi `SNAP_<TIPO>__<NOME>` va
verificata con `npm run catalog:check` appena il cliente la fornisce.

## 2. Identità e revisioni (T07)

| Cosa | Regola |
| --- | --- |
| Prodotto | id = codice normalizzato; `code` nel manifest deve normalizzarsi al `catalogId` |
| Punto | id stabile dal nome del marker, dalla colonna (`<colonna>-<n>`) o dal manifest; unico nel prodotto |
| Connettore | id unico nel prodotto; i progetti salvati lo registrano in ogni collegamento |
| Schema manifest | `version: 2` (la libreria legge anche la 1, solo connettori) |
| Schema progetto | `version: 1`, più il campo facoltativo `catalog: { revision, enclosureId }` |
| Revisione del catalogo | `rev-<12 hex>`: hash di manifest e SHA-256 dei GLB; stesso contenuto, stessa revisione |
| Conservazione | ogni revisione pubblicata resta in `revisions/<id>/` con indice, manifest, rapporto; i GLB sono indicizzati per hash e il backend li conserva per revisione |

Un progetto si riapre con la revisione con cui è stato composto; se non è più
disponibile l'utente lo vede e decide (§ 6 di [gestione-catalogo.md](gestione-catalogo.md)).

## 3. Manifest (T08, T09)

```jsonc
{
  "version": 2,
  "revision": "rev-…",                      // scritto alla pubblicazione
  "categories": { "ANTINE": "Antine" },     // nome leggibile delle cartelle
  "products": [ /* § 3.1 */ ],
  "enclosures": [ /* § 3.3 */ ],
  "samples": [ /* § 3.4: assiemi del controllo */ ]
}
```

### 3.1 Prodotto

| Campo | Unità / frame | Significato |
| --- | --- | --- |
| `catalogId`, `code` | — | identità (§ 2) |
| `label`, `description`, `category`, `instructions[]` | — | testo per l'utente; `category` prevale sulla cartella |
| `connectors[]` | — | come e con chi si aggancia: `snapId`/`snapKind`, `compatibleWith`, `capacity`, `insertionDepth`, `insertionAxis`, `clearance`, `snapTolerance`, `bomComponents` |
| `colliders[]` | m, frame collider | volumi per collisioni e ingombro |
| `bom` | — | codice e descrizione in distinta |
| `points[]` | m, frame GLB | punti che il contratto tiene fuori dal GLB |
| `holeColumns[]` | m, frame GLB | colonne di fori (§ 3.2) |
| `sideHoleSnaps` | boolean | rileva le coppie INT/EST dei fori sulle facce verticali X/Z, escludendo alto/basso; usa la geometria reale |
| `snapRepeats[]` | m, frame GLB | `id`, `snapId`, `pitch`, `label?`: ripete un marker GLB fino al limite del corpo; disattiva `auto-snap-grid` sul prodotto |
| `mirrorPair` | frame GLB | `axis` verso il gemello, `distances` (m) che sostituiscono quelle del GLB |
| `bays[]` | m | campate (distanze della coppia) in cui il pezzo entra; assente = qualsiasi |
| `anchorPoints[]` | id di punti | punti di base con cui il prodotto si ancora al veicolo (§ 3.5); oggi solo i fianchi |
| `anchorOffset` | m, frame scena | `{ "x": 0, "z": 0 }`: il prodotto può stare a distanza dall'ancoraggio del veicolo a cui è agganciato (§ 3.5); oggi solo i fianchi |
| `oppositeTwin` | id di connettore | `{ "connector": "rail-face" }`: il prodotto sta in coppia affacciata sul suo supporto e se ne può creare il gemello specchiato sul lato opposto (§ 3.6); oggi solo la traversa `XHA40100` |
| `variantOf`, `variantLabel` | id di prodotto, testo | il prodotto è una variante di un altro (§ 3.7): `variantOf` nomina il prodotto base, `variantLabel` il nome della variante («Con bombolette»; sul base, il suo: «Vuoto») |
| `directions` | frame GLB | direzione di aggancio di marker del GLB, per id o tipo |
| `assetCorrections[]` | — | dati per un file preciso (§ 5) |
| `review` | — | `confirmed`, `by`, `date`, `notes`: conferma del cliente delle regole meccaniche |

Compatibilità, capacità, collider, tolleranze e distinta sono quelli della
versione 1, invariati.

### 3.2 Colonna di fori

```json
{ "id": "front", "kind": "frontale", "label": "Foro anteriore",
  "first": [0.363, 0.018, -0.017], "pitch": [0, 0.036, 0],
  "normal": [0, 0, -1],
  "sheet": { "outward": [1, 0, 0], "thickness": 0.0015 } }
```

| Parametro | Definizione |
| --- | --- |
| `first` | centro del **primo** foro sulla faccia **esterna** della lamiera, frame GLB, m. È l'origine della colonna |
| `pitch` | vettore da un foro al successivo: asse e verso della colonna, modulo = passo |
| `count` / `length` | numero di fori, oppure distanza massima del centro dell'ultimo foro da `first`; assenti = tutti i fori il cui centro sta dentro il corpo lungo `pitch` |
| id | `<id>-1` … `<id>-N` numerati da `first`: stabili finché `first` e `pitch` non cambiano |
| `normal` | direzione di aggancio di ogni foro, verso il pezzo che riceve |
| `sheet` | lamiera forata: i fori vengono spostati di `thickness` contro `outward`, sulla faccia **interna**, dove appoggiano le staffe |

Colonne anteriore e posteriore sono colonne separate, ciascuna con il proprio
`kind` (`frontale`, `posteriore`), il proprio `first` e il proprio `outward`
(verso l'esterno della propria lamiera).

### 3.3 Veicolo

`id`, `label`, `code`, `description`, `dimensions` (vano, m), `floor`
(pianale), `anchors[]`, `doors` (porte animate), `assetCorrections[]` con
`scale`, `dimensions`, `floor`, `anchors`; `review`. Vale ciò che il GLB non
porta: `Body_interior` e `anchor_<NOME>` nel GLB rendono superflui vano e
ancoraggi.

### 3.4 Assiemi campione

Passi `{ id, product, position?, yaw? }` (pezzo libero),
`{ id, product, point, on, at }` (aggancio), `{ id, twinOf, distance }`
(gemello), più `expectConnections`. Il controllo li compone con la stessa
matematica dell'editor e li valida; non è una funzione dell'applicazione.

### 3.5 Ancoraggio al veicolo

```json
"anchorPoints": ["stack-bottom", "base_retro"],
"anchorOffset": { "x": 0, "z": 0 }
```

Regole dei prodotti che si ancorano al veicolo: oggi i fianchi.

**`anchorPoints`** elenca gli id dei punti di base del prodotto, uno per
estremità della base (sui fianchi «Base su fianco», sul fronte, e «Base su
fianco · retro», specchiato a X = 0). Devono esistere nel prodotto, altrimenti
il controllo segnala `point-missing`. Un punto di base:

- compare tra i punti di «Aggancia nella scena» anche senza connettore;
- scelto come punto iniziale, propone come destinazione **solo gli ancoraggi
  del veicolo**; scelto l'ancoraggio si indicano le distanze e si conferma
  sull'anteprima. Se il punto ha anche un connettore compatibile con un pezzo
  in scena (la base che si sovrappone alla testa di un altro fianco), il
  pannello offre «Aggancia invece a un componente»;
- è l'unico punto con cui il prodotto si aggancia a un ancoraggio quando lo si
  rilascia lì vicino trascinandolo (niente centro né spigoli).

**`anchorOffset`** dice su quali assi la distanza dall'ancoraggio è regolabile.
Senza la regola il prodotto sta sull'ancoraggio.

| Parametro | Definizione |
| --- | --- |
| `x` | distanza in profondità, di traverso al veicolo, m |
| `y` | distanza in altezza dall'ancoraggio, m; positiva verso l'alto. I fianchi non la dichiarano: la base resta all'altezza dell'ancoraggio |
| `z` | distanza in larghezza, lungo il veicolo (asse di marcia), m |
| assi | solo quelli elencati sono regolabili; almeno uno |
| valore | distanza da cui parte un nuovo aggancio; `0` = sull'ancoraggio |

Frame della scena, non del GLB: la distanza non ruota con il prodotto. Chi
configura la indica nel passo «Distanze» dell'ancoraggio guidato e la cambia
poi nell'Inspector, sotto la posizione del componente («Distanza
dall'ancoraggio», in cm). Il valore resta nel progetto, sul vincolo
`snapToAnchor` (`point`, `offset: [x, y, z]` in m), e l'assieme agganciato si
sposta insieme. Una distanza che porta fuori dal vano viene ridotta a quella
che ci sta.

Sui fianchi il punto anteriore `stack-bottom` è dichiarato nel manifest
(correzione legata all'hash del file, § 5): il marker `SNAP_SOVRAPPOSIZIONE`
del CAD non ha nome stabile. Il punto posteriore `base_retro` è un marker del
GLB. In `YSI03036` e `YSI01131` è aggiunto a mano:

```jsonc
{ "name": "SNAP_TERRA__BASE_RETRO",          // tipo terra, id base_retro
  "mesh": <cubetto del marker SNAP_SOVRAPPOSIZIONE>,
  "translation": [0, -0.0005, 0],            // specchiato a X = 0, centrato sulla faccia di base
  "extras": { "normal": [0, -1, 0], "label": "Base su fianco · retro" } }
```

Vale solo il blocco JSON del file: la geometria è invariata. I file hanno un
hash nuovo, quindi le correzioni dei tre fianchi nel manifest puntano al nuovo
hash. Una riesportazione dal CAD perde il marker: va messo nel modello CAD con
lo stesso nome, oppure riaggiunto, e gli hash delle correzioni riallineati.
Il vecchio `SNAP_TERRA-7`, nello stesso punto ma 0.5 mm sopra la faccia, resta
nel file e ora si legge come `terra-1`.

I fianchi da 360 mm consegnati il 9/12/2026 (`YSI01436`, `YSI01836`,
`YSI02136`, `YSI02436`, `YSI02736`, `YSI02836`) portano già dal CAD un marker
`SNAP_TERRA` a ogni estremità della base (X = 0 e X = 0.36), ma l'esportatore
ne lascia uno senza nome, e non sempre lo stesso. All'importazione, sempre nel
solo blocco JSON: il marker a X = 0 prende il nome `SNAP_TERRA__BASE_RETRO`,
la traslazione e gli `extras` qui sopra; quello a X = 0.36, dove manca, il
nome `SNAP_TERRA-8` che ha negli altri file (si legge `terra-1`, coincide con
`stack-bottom` e non è un punto di base). Va rifatto a ogni riesportazione,
finché il CAD non dà ai due marker nomi stabili.

### 3.6 Gemello specchiato sul lato opposto

```json
"oppositeTwin": { "connector": "rail-face" }
```

Regola dei prodotti che stanno in coppia affacciata sullo stesso supporto:
oggi la traversa `XHA40100`, una sui fori anteriori interni del fianco e una
sui posteriori, con le ali rivolte l'una verso l'altra (come nel `KIT01`).

**`connector`** è l'id del connettore del prodotto con cui è appeso al
supporto; deve esistere tra i suoi `connectors`, altrimenti il controllo
segnala `reference-unknown`. Quando il prodotto è agganciato con quel
connettore, l'Inspector offre «Crea specchiato sul lato opposto»:

- il foro di destinazione è quello dello stesso supporto che **guarda in
  direzione opposta** al foro in uso, dritto di fronte (entro 5 mm), tra i
  punti che il connettore può occupare per `compatibleWith`. Sui fianchi:
  da `front-N` a `back-N` e viceversa, stessa altezza;
- il gemello è lo stesso prodotto con `mirrored` invertito (specchiato lungo
  X del GLB), agganciato a quel foro con le stesse regole di ogni aggancio:
  capacità del foro, campate, collisioni;
- non nasce se il prodotto non è ancora agganciato, se di fronte non c'è un
  foro, se il foro è occupato o se il gemello urterebbe un altro pezzo: il
  pulsante resta spento e dice perché;
- creato, è un componente come gli altri: un solo annulla lo toglie, e non
  resta legato al primo (si sposta, si sgancia e si elimina da solo).

Perché il gemello possa agganciarsi, il connettore del supporto sul lato
opposto deve accettare quello del prodotto: per la traversa, `side-back-hole`
dei fianchi elenca `rail-face` e viceversa. La traversa non specchiata non
entra sui fori posteriori dello stesso fianco: ruotata di 180° sporgerebbe
fuori dalla coppia e urta il fianco.

### 3.7 Varianti di un prodotto

Una variante è lo stesso prodotto in un altro stato: carico di ciò che porta
(il portabombolette `PTBM-31` con le bombolette), aperto, con un accessorio
montato. Ha un GLB suo, quindi un ingombro suo, ed è una voce del catalogo a
tutti gli effetti (`catalogId`, `code` = nome del file); `variantOf` la lega al
prodotto base:

```json
{ "catalogId": "ptbm31", "code": "PTBM-31", "label": "PTBM-31", "variantLabel": "Vuoto", "connectors": [ … ] },
{ "catalogId": "ptbm311", "code": "PTBM-31-1", "variantOf": "ptbm31", "variantLabel": "Con bombolette",
  "description": "PTBM-31 con le bombolette inserite…", "colliders": [ … ] }
```

**Eredità.** La variante prende dal base ciò che non dichiara: `connectors`,
`description`, `category`, `instructions`, `points`, `holeColumns`,
`sideHoleSnaps`, `snapRepeats`, `mirrorPair`, `bays`, `anchorPoints`,
`anchorOffset`, `oppositeTwin`, `directions`, `review`. Un campo dichiarato
sostituisce per intero quello del base (i `connectors` non si fondono). La
`label` è, se assente, «label del base · `variantLabel`». La **distinta**
(`bom`) è quella del base: la variante è lo stesso articolo a preventivo, e
due varianti dello stesso prodotto fanno una riga sola; dichiarare `bom` sulla
variante solo se è un articolo diverso. **Non** si ereditano `colliders` e
`assetCorrections`, che descrivono un file preciso: una variante senza
`colliders` urta con il parallelepipedo del suo corpo. Li risolve
`parseAssemblyManifest`: il resto della libreria legge definizioni complete; il
manifest pubblicato resta quello scritto.

**Vincoli.** Il base non è a sua volta una variante; `variantOf` nomina un
prodotto esistente (altrimenti il manifest è rifiutato). Solo una variante può
omettere `connectors`.

**GLB.** Stesso modello del base con i corpi in più: stessa origine, stessi
assi, marker nella stessa posizione. Se una riesportazione rinomina un marker
(`SNAP_FRONTALE` → `SNAP_FRONTALE_EST`), la variante ridichiara il connettore
con lo **stesso `id`** e il nuovo `snapKind`/`snapId`. I `colliders` della
variante sono nel frame collider del **suo** GLB (origine al centro del suo
corpo, che con il carico si sposta): il corpo del base va riportato con il
centro corretto, più un volume per il carico. Il controllo segnala
(`variant-mismatch`, avviso) un connettore del base che la variante non ha e
un punto che non sta dove sta nel base, a meno di 1 mm.

**Nell'editor.** Il componente cambia variante sul posto (Ispettore →
«Variante»; `setItemVariant`, `variantPreview`): cambia il `catalogId`, il
punto con cui è appeso resta dov'è, gli agganci passano al punto con lo stesso
id o, se manca, a quello dello stesso connettore; un aggancio senza punto
corrispondente viene rilasciato. In una coppia specchiata cambia anche il
gemello. Un componente bloccato non cambia variante. Il cambio non è rifiutato
se l'ingombro maggiore urta qualcosa: lo dice la validazione, ed è lo scopo
della variante. Nei progetti salvati non c'è alcun campo nuovo: la variante è
il `catalogId` del componente.

## 4. Coordinate e precedenze (T10)

| Frame | Origine e assi | Dove si usa |
| --- | --- | --- |
| GLB | quelli del file | `points`, `holeColumns`, `mirrorPair.axis`, `directions`, correzioni |
| Collider (prodotto) | centro del corpo visibile (marker esclusi), assi del GLB, metri dopo la scala | `CatalogItem.snapPoints`, `colliders`, `clearance` |
| Scena | metri, Y in alto, base del pezzo in `position` | progetti salvati |

Precedenze, applicate **una volta sola** dalla funzione generica
`prepareProductAsset`:

1. Punti del manifest (`holeColumns`, `points`, punti delle correzioni)
   sostituiscono i marker del GLB con lo stesso id e i marker dei tipi delle
   colonne e delle correzioni.
2. I marker restanti del GLB valgono così come sono; la loro direzione è quella
   di `directions` se dichiarata, altrimenti quella dedotta dalla faccia su cui
   stanno. Senza faccia univoca e senza direzione il controllo segnala
   `direction-ambiguous`.
3. `auto-snap-grid` (fori dedotti dalla geometria) solo dove dichiarato.

Arretramenti: l'unico è quello della lamiera, `sheet.thickness` contro
`sheet.outward`, applicato ai fori. I pezzi appesi non arretrano: il loro
marker è già sulla faccia della staffa. Così la stessa correzione non può
essere applicata due volte; il controllo `sheet-overlap` e il test sui GLB
reali lo verificano.

## 5. Correzioni per asset precedenti (T11)

Quanto serve solo perché un GLB attuale non rispetta il contratto sta in
`assetCorrections`, con l'hash del file (almeno 12 caratteri) e il motivo:

```json
"assetCorrections": [{
  "asset": "b7a051daae02be89",
  "reason": "Marker numerati, su una sola estremità, cubetto appoggiato sulla faccia…",
  "points": [ { "id": "end-a", "kind": "frontale", "position": [-0.49, 0.0119, 0.17925], "normal": [-1, 0, 0] } ]
}]
```

Vale solo per quel file. Quando il cliente riesporta il GLB, la correzione non
si applica più e il controllo lo segnala (`correction-stale`): il nuovo file
deve rispettare il contratto. I requisiti dei nuovi GLB sono quelli del § 1.

Prodotti pilota descritti in `catalog/manifest.json`: fianco `ysi03036`
(colonne di fori anteriore e posteriore, coppia specchiata, correzione per i
punti di sovrapposizione), cassetto `kdw40236` (campata 1014, correzione per le
due estremità sulla faccia della staffa), antina `kld41000` (idem). Viteria in
distinta (`connectors[].bomComponents`): **codici da fornire dal cliente**; il
formato è pronto, i dati no.
