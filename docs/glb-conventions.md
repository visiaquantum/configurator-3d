# Convenzioni GLB — nodi funzione (rule nodes)

Specifica per dichiarare, dentro il GLB di un prodotto, **funzioni parametriche**
che il configuratore esegue a runtime. La logica vive nel codice
(`src/lib/scene/`); il GLB dichiara solo *quale* regola si applica e *con quali
parametri*.

La convenzione è basata esclusivamente su **glTF `extras`** (→
`Object3D.userData` in three.js). L'export SolidWorks non scrive extras: i GLB
vanno post-processati (script `gltf-transform` / iniezione JSON) oppure
rifiniti in Blender prima della pubblicazione nel catalogo.

Parsing runtime: `src/lib/io/rules.ts` (parallelo a `anchors.ts` per gli
anchor dell'allestimento).

## 1. Nodo regola

Un nodo qualsiasi della gerarchia del prodotto — Empty o mesh marker (i marker
vengono nascosti a runtime) — con `extras`:

```json
{
  "kind": "rule",
  "rule": "<id-regola>",
  "params": { }
}
```

- `kind: "rule"` — marca il nodo (parallelo a `kind: "anchor"`).
- `rule` — id della regola implementata nel codice, kebab-case
  (es. `mirror-pair`).
- `params` — oggetto JSON libero; lo schema dipende dalla regola.
  **Le lunghezze nei params sono sempre metri reali**, indipendenti dalla
  scala di export del GLB e dal campo `scale` del catalogo.

Semantica geometrica comune:

- **Posizione mondo del nodo** = punto di riferimento della regola.
- **Asse +X locale del nodo** = direzione della regola.
  `params.axis: [x, y, z]` la sovrascrive (come `normal` negli anchor).

Regole sconosciute **non sono un errore**: vengono ignorate e il prodotto
resta utilizzabile senza la funzione.

## 2. Regola `mirror-pair` (coppia specchiata)

Prodotti come **YSI02436** esistono solo in coppia: due istanze identiche,
specchiate, a distanze discrete (es. 30 / 60 / 90 cm), formano un blocco unico.

### Dichiarazione

```json
{
  "kind": "rule",
  "rule": "mirror-pair",
  "params": {
    "distances": [0.30, 0.60, 0.90]
  }
}
```

**L'asse di accoppiamento lo dichiara il cliente nel GLB**, in uno dei due
modi (vale per tutte le regole, v. §1):

- orientando il nodo in CAD così che il suo **asse +X locale** punti verso il
  gemello, oppure
- con `params.axis: [x, y, z]` negli extras (override esplicito, comodo in
  post-processing quando il CAD non controlla l'orientamento del marker).

Esempio storico (nodo iniettato nel precedente `YSI12836.glb`, sostituito
nel catalogo da `YSI02436.glb`): lo YSI si accoppia **frontalmente** verso −Z, quindi il nodo
sta sulla faccia a −Z e dichiara `axis: [0, 0, -1]`:

```json
{
  "name": "RULE_MIRRORPAIR",
  "translation": [0.18, 0.267, -0.18],
  "extras": {
    "kind": "rule",
    "rule": "mirror-pair",
    "params": { "distances": [0.3, 0.6, 0.9], "axis": [0, 0, -1] }
  }
}
```

### Dichiarazione dal solo nome nodo

Per gli export CAD che non scrivono extras basta il nome del nodo:
`RULE_MIRRORPAIR_D254.507.761.1014.1268.1521` dichiara la coppia con le
distanze in **millimetri** separate da punto dopo `_D` (i suffissi d'istanza
`-N` / `_N` sono ignorati). È il formato dei fianchi `YSI03036` / `YSI01131` / `YSI02436`.
Il manifest corrente orienta il loro asse di coppia verso −Z.

Il nome non può portare l'asse: vale il +X locale del nodo, che di solito
non è quello giusto. La voce di catalogo lo corregge con `mirrorPair`:

```json
{ "id": "ysi03036", "glbUrl": "…", "mirrorPair": { "axis": [0, 0, -1] } }
```

`mirrorPair.axis` è nel frame del GLB; `mirrorPair.distances` (metri)
sostituisce le distanze del GLB. Il punto di riferimento resta quello del
nodo: senza una regola nel GLB `mirrorPair` non ha effetto.

### Semantica geometrica

- Posizionare il nodo sulla **faccia di accoppiamento** del prodotto (quella
  rivolta verso il gemello); l'asse della regola (+X locale o `params.axis`)
  punta verso il gemello.
- **Distanza `d`** = distanza tra i punti di riferimento delle due istanze,
  misurata lungo l'asse. Con il nodo sulla faccia di accoppiamento, `d`
  coincide con la luce libera tra i due prodotti.
- Il gemello è la **stessa risorsa GLB, specchiata** rispetto al piano
  perpendicolare all'asse posto a `d/2` dal punto di riferimento. Il flip è
  applicato lungo la componente orizzontale dominante dell'asse (X = coppia
  affiancata, Z = coppia fronte-a-fronte); assi obliqui non sono supportati.

```
   istanza A            istanza B (specchiata)
  ┌────────┐ P·———— d ————·P ┌────────┐
  └────────┘      piano       └────────┘
             di specchiatura
              (a d/2 da P)
```

### Comportamento runtime (implementato)

- `io/rules.ts` estrae le regole al load del GLB e nasconde i nodi marker;
  finiscono nello store (`itemRules`, per `catalogId`).
- L'Inspector mostra i pulsanti distanza (`30 cm / 60 cm / 90 cm` dai
  `params.distances`) per gli item il cui GLB dichiara `mirror-pair`.
  Click → crea il gemello specchiato (`mirrored: true` sul PlacedItem,
  reso con scale −1 lungo l'asse di specchiatura + materiali DoubleSide).
  Ri-click su un'altra
  distanza riposiziona il gemello. «Scollega coppia» rimuove il gemello.
- Le due istanze sono legate nel project JSON da constraint reciproci
  `{ "type": "mirrorPair", "target": "<id-partner>", "distance": 0.3 }`.
- La coppia è un **blocco unico**: trascinare una metà trascina l'altra
  (sync live durante il drag e al commit, gizmo incluso); eliminare una metà
  elimina entrambe. La matematica sta in `src/lib/scene/mirrorPair.ts`.

## 3. Punti di snap prodotto (`SNAP_*`)

Sono i punti di giunzione del prodotto. Servono a due cose:

- agganciare il prodotto a un **anchor dell'allestimento** (es. il pavimento);
- agganciare il prodotto a **un altro prodotto** (montante → orizzontale →
  accessorio).

Parsing: `src/lib/io/itemSnaps.ts`. Regole di accoppiamento e matematica:
`src/lib/scene/mating.ts`.

### Dichiarazione

1. **Nome stabile** `SNAP_<TIPO>__<NOME>` — il formato di produzione
   ([contratto-glb-manifest.md](contratto-glb-manifest.md)): `<TIPO>` è il
   kind, `<NOME>` l'id del punto, unico nel file e uguale a ogni
   riesportazione (`SNAP_FRONTALE__END_A` → id `end_a`, kind `frontale`). I
   nomi sono letti come scritti nel GLB, prima che il caricatore li renda
   unici: un nome ripetuto è un errore del controllo del catalogo.
   **Nome nodo** `SNAP_<TIPO>` (case-insensitive) — convenzione dei file Sincro
   esportati finora da SolidWorks, ancora letta e segnalata come «marker senza
   nome stabile».
2. **extras** `{ "kind": "snap", "id": "<tipo>" }` (alternativa legacy, se il GLB
   viene post-processato). Per dichiarare un identificativo stabile separato
   dalla famiglia usare `{ "kind": "snap", "id": "faccia-destra", "snapKind": "laterale", "normal": [1, 0, 0] }`.
   `normal` è facoltativa, deve essere un vettore finito non nullo nel frame
   locale del nodo e viene trasformata e normalizzata durante l'estrazione.

### `kind` e `id`

Il suffisso del nome è il **kind**, cioè la famiglia di giunzione. Ogni
suffisso di istanza viene scartato — sia quello di SolidWorks (`-7`) sia
quello che three.js aggiunge quando un GLB ripete un nome nodo (`_1`):

```
SNAP_TERRA-7      → kind terra
SNAP_TERRA-7_1    → kind terra
SNAP_FRONTALE-2   → kind frontale
```

L'**id** è ciò che finisce nel project JSON. Un kind presente una volta sola
tiene l'id nudo (`terra`); un kind ripetuto viene numerato nell'ordine di
attraversamento (`frontale-1` … `frontale-10`). Così ogni punto è
indirizzabile: `KIT01` porta dieci marker `frontale` e senza numerazione
sarebbero tutti lo stesso punto.

La numerazione dipende dall'ordine dei nodi: una riesportazione che li
riordina cambia gli id e rompe manifest e progetti salvati. Per questo i nuovi
GLB usano i nomi stabili `SNAP_<TIPO>__<NOME>`; per i file esistenti il
manifest dichiara i punti in una correzione legata all'hash del file.

### Tabella di accoppiamento

Chi configura sceglie **esplicitamente** il punto di destinazione, quindi
questa tabella non decide cosa è lecito: filtra e ordina le proposte. Un
accoppiamento non elencato resta possibile spuntando «mostra anche i punti non
compatibili» nell'Inspector.

| kind | si accoppia con | significato |
|---|---|---|
| `terra` | anchor dell'allestimento | base d'appoggio a pavimento |
| `laterale` | `laterale` | montanti affiancati |
| `sovrapposizione` | `sovrapposizione` | montante sopra montante |
| `frontale` | `frontale`, `foro` | facciata: orizzontali e accessori |
| `foro` | `frontale`, `foro` | centro foro generato da `auto-snap-grid` |
| `origine` | — | solo riferimento, non accoppia |

La tabella vive in `MATING_RULES` (`src/lib/scene/mating.ts`) ed è esportata
dalla libreria.

### Posizione e normale

Il marker è un cubetto di circa 1 mm **centrato sulla superficie di
contatto**. Il punto è il **centro della geometria** del nodo marker (SolidWorks esporta i
componenti con pivot all'origine e geometria "cotta", quindi l'origine del nodo
non è significativa); se il nodo è un Empty vale la sua posizione. I marker
vengono nascosti a runtime.

La **normale** è la direzione uscente della faccia del bounding box su cui il
punto appoggia, dedotta geometricamente (i marker non portano una rotazione
utilizzabile). Un marker su uno spigolo tocca più facce contemporaneamente: in
quel caso la normale non viene dichiarata, invece di tirare a indovinare.
Un `normal` esplicito negli extras prevale sulla deduzione geometrica. Il
bounding box usato per la deduzione esclude i sottoalberi dei marker.

Gli extras del nodo possono dare anche `label`, il nome del punto mostrato a
chi configura (es. `"Base su fianco · retro"`); senza, il nome viene dal tipo.

### Constraint nel project JSON

Aggancio a un anchor dell'allestimento:

```json
{ "type": "snapToAnchor", "target": "<anchor>", "point": "terra" }
```

(in alternativa `corner: 0-3` per i vertici del collider; assente = centro).
`offset: [x, y, z]` (m, frame della scena) tiene il punto a quella distanza
dall'ancoraggio invece che sopra: lo scrivono i prodotti con le regole
`anchorPoints` / `anchorOffset` del manifest (i fianchi, ancorati da un punto
di base), vedi [contratto-glb-manifest.md](contratto-glb-manifest.md) § 3.5.

Aggancio a un altro prodotto:

```json
{ "type": "snapToItem", "target": "<id-item>", "point": "frontale-2", "targetPoint": "auto-grid-xmax-r4-c1" }
```

`point` è il punto **di questo** item, `targetPoint` quello dell'item di
destinazione. Nel file salvato è la forma compatibile di un giunto: la
libreria lo converte in un collegamento del grafo (`assembly/graph.ts`). Muovere
o ruotare un qualsiasi pezzo dell'assieme sposta rigidamente tutti i pezzi
collegati; un giunto si rompe solo con **Sgancia componente** o quando uno dei
due pezzi resta fermo mentre l'altro si sposta.

### Incastro: orientamento e compenetrazione

Agganciare non è solo traslare. Due pezzi si **incastrano** quando le rispettive
facce di accoppiamento si guardano: il configuratore ruota il pezzo attorno a Y
finché la normale del suo punto punta esattamente contro quella del punto di
destinazione (`yawToMate`). Le rotazioni provate sono i quarti di giro, gli
unici che questo configuratore committa.

Se una delle due facce è orizzontale — normale verso l'alto o il basso, come i
fori sul piano di una mensola — nessuna rotazione attorno a Y può allinearle: il
pezzo mantiene la rotazione che ha e viene solo traslato.

L'orientamento del figlio viene **ricalcolato** dalle due facce a ogni
spostamento, non accumulato come delta: ruotare il montante ruota le mensole
agganciate, e ripetere l'operazione non fa derivare l'assieme.

Due pezzi incastrati possono condividere volume **solo** nel volume di
clearance dichiarato dal connettore nel manifest tecnico. La validazione non
esclude mai in blocco le coppie legate: un'intersezione fuori da quella zona
resta una collisione rossa e blocca la BOM. La preview di drag comunica subito
se il giunto è ammesso.

## 4. Regola `auto-snap-grid` (fori come punti di snap)

Per le lamiere forate il GLB dichiara solo che serve la rilevazione dei fori;
il configuratore ne ricava i centri dalla geometria e li pubblica come normali
punti prodotto, di kind `foro` (id `auto-grid-<faccia>-r<r>-c<c>`).

### Come attivarla

Tre canali, in ordine di preferenza:

1. **Nodo con extras** — `{ "kind": "rule", "rule": "auto-snap-grid", "params": {} }`.
2. **Nodo con solo il nome** `RULE_AUTOSNAPGRID` (i suffissi `-N` / `_N` sono
   ignorati). Serve per gli export CAD che non scrivono extras: basta
   aggiungere un Empty con quel nome.
3. **Voce di catalogo** — `{ id, label, glbUrl, autoSnapGrid: true }`, quando
   il GLB non è modificabile affatto. Può anche passare i parametri, ad esempio
   `autoSnapGrid: { meshNameIncludes: ["ZDH00200"], normals: [[0, 0, -1], [0, 0, 1]] }`
   per analizzare solo le due facciate laterali delle staffe.

Quando un'interfaccia meccanica è nota e deve restare invariata tra gli export
CAD, preferire invece `snapPoints` nel catalogo: gli id e le coordinate sono
nel frame locale del collider e diventano la mappa certificata del prodotto.
Per XDS40231KM02 la mappa dei fori è al momento disabilitata in attesa delle
coordinate certificate. La griglia forata inferiore non è un'interfaccia di
montaggio e non genera snap.

### Come funziona la rilevazione

Per ogni faccia esterna si prendono i triangoli che giacciono su quel piano e
si contano gli usi di ciascuno spigolo. Uno spigolo usato da due triangoli è
interno; usato **una volta sola** delimita la superficie. Concatenando gli
spigoli di bordo si ottengono contorni chiusi semplici. La loro inclusione
reciproca distingue le sagome esterne dai fori: un piccolo poligono pieno
isolato non è un foro. Solo i contorni interni con dimensioni ammesse diventano
punti di snap; sottoalberi nascosti non vengono analizzati.

> La versione precedente cercava «quattro vertici complanari che formano un
> rettangolo». Quel test scatta su qualunque tassellatura regolare: su un
> profilo estruso da 52k triangoli produceva ~1800 fori inesistenti su una
> faccia sola, e il costo era quadratico sul numero di coordinate distinte —
> un accessorio da 8,8k triangoli non terminava. La ricerca dei contorni è
> lineare sui triangoli e riporta solo geometria che è davvero un foro.

Misure sul catalogo attuale:

| GLB | triangoli | fori | tempo |
|---|---|---|---|
| `YSI12836` (montante) | 8.836 | 42 | 11 ms |
| `XDS40231KM02` (orizzontale) | 52.472 | nessun foro automatico (mappa in revisione) | — |
| `KIT01` | 132.352 | 30 | 22 ms |
| `PTBM-31` (accessorio) | 8.883 | 0 | 7 ms |

### Parametri opzionali

```json
{
  "normal": [0, 0, 1],
  "normals": [[-1, 0, 0], [1, 0, 0]],
  "meshNameIncludes": ["ZDH00200"],
  "faces": "primary",
  "minHoleSize": 0.003,
  "maxHoleSize": 0.030,
  "planeTolerance": 0.001,
  "vertexTolerance": 0.00001
}
```

- `normal` forza una singola faccia (`+` = lato max dell'asse dominante, `-` =
  lato min); se assente vengono scansionate tutte e sei.
- `normals` è la variante multi-faccia: limita la rilevazione alle facce con
  le normali indicate e prevale su `normal`. Usarla quando soltanto alcuni
  fori del prodotto sono punti d'innesto.
- `meshNameIncludes` limita l'analisi ai mesh il cui nome contiene uno dei
  valori indicati. È utile per staffe o pannelli laterali che non coincidono
  con il bounding box esterno dell'intero prodotto.
- `faces: "primary"` limita alle due facce dell'asse più sottile, cioè i lati
  piatti di una lamiera.
- `minHoleSize` / `maxHoleSize` sono la finestra dimensionale del foro, in
  metri, applicata al suo bounding box su entrambi gli assi nel piano. È
  anche ciò che scarta la sagoma esterna del pezzo, troppo grande per
  rientrarci.
- Le tolleranze compensano export CAD non perfettamente allineati
  (`planeTolerance`) e vertici non saldati (`vertexTolerance`).

## 5. Ancoraggi dei veicoli

Un nodo `anchor_<NOME>` (o extras `kind: "anchor"`) è un ancoraggio del vano.
Se il nodo ha geometria (il cubetto esportato da SolidWorks, con il pivot
all'origine del modello) la posizione è il **centro della geometria**; se è
un Empty, la sua posizione. Normale: extras `normal`, altrimenti +Y del nodo.
Gli ancoraggi dichiarati nel manifest del veicolo prevalgono su quelli del GLB.

## 6. Aggiungere nuove regole

1. Definire l'id (`kebab-case`) e lo schema `params`.
2. Implementare la logica nel codice (estrazione già generica in
   `io/rules.ts`; aggiungere il modulo in `src/lib/scene/`).
3. Documentare qui: extras, semantica geometrica del nodo (cosa significano
   posizione e asse), comportamento runtime.

## Ripetizione dai marker INT/EST dei fianchi

I fianchi YSI03036, YSI02436 e YSI01131 usano `snapRepeats` nel manifest.
La serie parte dal centro del marker nel GLB e ne conserva tipo, profondità e
direzione; si ripete ogni 36 mm fino all'ultimo centro dentro il corpo.

```json
{
  "snapRepeats": [
    { "id": "front", "snapId": "frontale_int", "pitch": [0, 0.036, 0], "label": "Frontale interno" },
    { "id": "front-ext", "snapId": "frontale_est", "pitch": [0, 0.036, 0], "label": "Frontale esterno" },
    { "id": "lateral-int", "snapId": "laterale_int", "pitch": [0, 0.036, 0], "label": "Laterale interno" },
    { "id": "lateral-ext", "snapId": "laterale_est", "pitch": [0, 0.036, 0], "label": "Laterale esterno" }
  ]
}
```

La prima copia sostituisce il marker iniziale, senza un secondo punto coincidente.
Gli ID sono `<id>-1` … `<id>-N`; anche le copie subiscono scala e specchiatura.
Un marker mancante o un ID duplicato blocca la preparazione del modello.
Il catalogo conserva questa configurazione anche nel formato JSON per l'integrazione.

Questa regola disattiva `auto-snap-grid` sul prodotto, anche se presente nel GLB:
nessuna seconda ricerca dei fori nella mesh. Sui tre fianchi sostituisce inoltre
la vecchia colonna frontale con coordinate e spessore fissi. La funzione generica
`auto-snap-grid` resta disponibile per altri asset e integrazioni esistenti.

I connettori del manifest limitano cassetti, ripiani, antine e traverse agli
interni; PTBM-31 e PTBM-26 al laterale esterno (la facciata esterna del
fianco): i fori esterni di flangia frontale e posteriore non accettano prodotti. I punti
posteriori senza marker, la sovrapposizione, l'appoggio superiore e le sedi
nominate del KIT conservano le loro definizioni specifiche. Le sedi del KIT
sono interne e distinte dalle serie generate dai marker.

Le copie dei nuovi marker usano il centro del cubetto esportato, come gli
altri snap GLB: nessuno spostamento aggiuntivo basato su uno spessore presunto.

### Tutti i fori laterali: `sideHoleSnaps`

Il manifest dei tre fianchi abilita `sideHoleSnaps: true`. La geometria è ora
la fonte dei fori: si analizzano i contorni chiusi sulle facce verticali X/Z,
comprese le facce interne del profilo, e si abbinano le aperture allineate
sulle due facce della lamiera. Le facce con normale Y sono escluse.

Ogni foro passante rilevato riceve uno snap interno e uno esterno con normali
opposte, usando lo spessore effettivo, anche su lamiere doppie. La convenzione
del centro marker (0.5 mm dalla faccia) resta quella dei GLB attuali. I fori
sono cercati tra 3 e 30 mm, con abbinamento di facce entro 12 mm; superfici
aperte senza una seconda faccia forata non producono uno spessore presunto.
Questa modalità riguarda i profili con facce allineate agli assi del contratto.

I vecchi ID e le calibrazioni sono conservati quando corrispondono a un foro
reale. I punti del retro che assumevano una singola lamiera vengono ricollocati
sulla faccia interna effettiva della doppia lamiera. Le copie teoriche senza
un foro corrispondente sono eliminate: la ripetizione a passo fisso non
aggiunge una seconda serie di punti.

Ogni punto riporta `series`, che identifica la sua colonna fisica. «Sposta su»
e «Sposta giù» usano i fori realmente presenti nella stessa colonna, mantenendo
INT/EST e tutti i controlli di validità. Punti posteriori, frontali e laterali
conservano le famiglie e le compatibilità dichiarate dal catalogo.
