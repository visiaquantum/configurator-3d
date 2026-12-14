# Sviluppo della libreria

Note per chi lavora sul codice di `configurator-3d`. Per integrare il componente in un sito vedere il [README](../README.md).

## Sviluppo e verifiche

Usare Node.js 24 e `npm ci`, poi:

```sh
npm run dev
npm run lint
npm test
npm run build:demo
```

`npm test` compila la libreria, esegue i test con Vitest (con soglie minime di copertura) e i quattro script di verifica degli snap e degli assiemi sui GLB reali. I test importano direttamente i sorgenti di `src/lib`; soltanto `tests/package.test.mjs` usa il bundle compilato, per verificare gli export pubblici e che importi solo le peer dependency dichiarate. `npm run test:coverage` produce il rapporto HTML in `coverage/`. `npm run test:e2e` avvia Vite e verifica con Playwright, in Chromium con WebGL software, la pagina `tests/browser` (due configuratori isolati, sola lettura, recupero da un errore GLB, esportazione PDF e inquadratura isometrica) e l'applicazione di prova (composizione manuale dall'interfaccia, salvataggio e riapertura, revisione mancante, export della parete del preventivo 99003819 e tempi di avvio e rendering). La prima volta serve `npx playwright install chromium`. `npm test` controlla anche che il bundle resti entro 72 kB gzip (`npm run check:size`). La CI, su ogni pull request e sui push in `main`, esegue audit delle dipendenze, lint, test, build della demo, i test Playwright e la preparazione dell'esempio di integrazione, che viene installato dal pacchetto compilato e verificato con il suo `tsc`. `npm run build:lib` produce soltanto ESM e dichiarazioni in `dist/`; la demo viene compilata separatamente in `dist-demo/`. Entrambe le directory sono generate e ignorate da Git.

`tests/movement.test.mjs` verifica anche i comandi condivisi da mouse, gizmo e Inspector: movimento rigido degli assiemi, annullamento dell'anteprima, agganci e undo. Non richiede WebGL: i test controllano le pose Three.js e il progetto serializzato. Gli eventi del browser sono coperti dai test Playwright e dalla verifica manuale.

`tests/commands.test.mjs` verifica senza React né WebGL le regole di dominio estratte dai componenti: mappa delle scorciatoie, comandi dell'Inspector (rotazione, ancoraggio al vano e distanza dall'ancoraggio, sgancio, distanza della coppia specchiata, aggiunta di prodotti), opzioni di distanza calcolate dal catalogo e compatibilità dichiarata dal manifest.

`tests/product-metadata.test.mjs` copre la preparazione condivisa dei GLB, le coordinate di collider e snap, la cache per configurazione, l'isolamento tra store e la migrazione dei progetti legacy nei diversi ordini di caricamento. Include i modelli reali YSI02436 e KIT01.

I prodotti usati nella scena vengono caricati per `catalogId`. `scene/productAsset.ts` prepara un modello condiviso senza modificarne la sorgente; `ProductInstances` pubblica dimensioni, snap e regole insieme attraverso `hydrateProduct`, prima di montare le istanze. Ogni istanza mantiene materiali e trasformazioni propri. La telemetria `asset-load` dei prodotti segnala il caricamento per prodotto, anziché per pezzo inserito.

I collegamenti tra pezzi hanno un solo modello, il grafo di `assembly/graph.ts`: ogni giunto lega due punti di snap ed è *risolto* (un `Connection` con i connettori del manifest) oppure *in sospeso* (un `snapToItem` che il manifest non ha ancora confermato: manifest assente, metadati non ancora caricati o connettori non compatibili). Nel progetto in memoria i giunti risolti stanno in `connections` e quelli in sospeso come `snapToItem` sul pezzo sorgente; il `snapToItem` che duplica un giunto risolto esiste solo nel file esportato, per i lettori che conoscono soltanto quel formato. `exportProject()`, `getProject()`, `onChange` e `onSave` restituiscono questa forma persistita; `state.project` è la forma di editing, con ogni giunto una sola volta. Movimento, rotazione, agganci guidati e magnetici, collisioni, validazione e Inspector leggono tutti il grafo tramite `jointsOf` / `selectJoints`.

`assembly/resolveJoints.ts` risolve i giunti in sospeso appena i due prodotti di ciascun giunto hanno snap e regole idratati (anche un array vuoto) e il manifest è disponibile, senza passi di undo. Ogni giunto si risolve da solo: uno non risolvibile resta in sospeso, non viene mai scartato e non blocca gli altri. Con un manifest caricato viene segnalato come errore «Collegamento non riconosciuto dal manifest tecnico», che impedisce la distinta finché non lo si sgancia. Il formato dei file non cambia.

Con il server locale attivo, `/tests/browser/index.html` permette di verificare a mano due canvas indipendenti, scale del vano diverse, sola lettura, undo e recupero dopo un errore GLB. Il pulsante “Genera PDF” mostra il risultato dell'API di esportazione. Gli stessi controlli girano in CI con `npm run test:e2e`.

Il pacchetto è `UNLICENSED` e privato (`"private": true`): si distribuisce come tarball di `npm pack`. Non contiene i modelli del cliente né l'HDR della demo. Non occorrono credenziali di pubblicazione per modificare o verificare il codice locale.

## Aggancio visuale e controlli

Il click sinistro seleziona un componente e apre le sue proprietà: nella demo nella scheda «Componente» della sidebar destra (il catalogo resta nella scheda accanto), con `showInspector` attivo nel pannello sopra la scena. Per unirlo a un altro pezzo usare il tasto destro → **Aggancia nella scena**, oppure il pulsante nell'Inspector:

La guida dell'operazione (aggancio, ancoraggio, aggiunta su un foro, serie) si apre nella stessa scheda della sidebar, che ne prende il nome («Aggancio», «Ancoraggio», «Aggiungi», «Serie») e torna in primo piano a ogni passo; i suoi elenchi di punti e componenti hanno un campo «Cerca» (tutte le parole, in qualsiasi ordine, senza distinguere maiuscole e accenti; `Esc` lo svuota, a campo vuoto annulla l'operazione), e la ricerca del catalogo resta fissa in cima alla scheda «Catalogo»; con `showOperationPanel` attivo sta invece sopra la scena, in alto a sinistra.

1. Cliccare uno snap azzurro sul componente di partenza.
2. Passare sui pezzi compatibili, che si evidenziano in azzurro, e cliccare il destinatario.
3. Passare su uno snap del destinatario per vedere l'anteprima verde o rossa; cliccare per confermare un aggancio valido.

Il pannello mostra il nome del punto e il motivo di un eventuale rifiuto. **Indietro** cambia la scelta; **Esc** annulla senza modificare il progetto. Gli elenchi espandibili di punti e destinatari consentono le stesse operazioni da tastiera. La vista resta orbitabile. Durante l'aggancio il vano diventa trasparente, poi torna all'impostazione precedente; esportazione, gizmo e trascinamento dei pezzi sono sospesi.

L'anteprima considera l'intero assieme, i punti occupati, i connettori, gli item bloccati e le collisioni. La conferma crea un solo passo di undo. È possibile comporre un assieme temporaneamente fuori dal vano e poi ruotarlo o spostarlo: il messaggio di ingombro resta visibile e blocca la distinta PDF finché non viene risolto.

Le sessioni di aggancio sono locali allo store e non entrano nel JSON. Per pannelli host sono disponibili `beginAttachment(store, itemId)`, `chooseAttachmentPoint`, `chooseAttachmentTarget` e `backAttachment`; `store.getState().setAttachment(null)` annulla la sessione. Un eventuale `label` nei punti `catalog.snapPoints` fornisce un nome leggibile senza cambiare l'ID persistente.

Il menu **Esporta** raccoglie PNG, GLB e PDF. L'applicazione di prova (`src/App.tsx`) non contiene dati di prodotto: carica la revisione pubblicata del catalogo (`/catalog/current.json`), costruisce le voci con `buildCatalogFromIndex` e offre ricerca su codice, nome e descrizione, categorie e istruzioni dal manifest, filtro di compatibilità con il motivo dell'esclusione, elenco dei pezzi presenti, apertura e download del JSON con la revisione del catalogo.

L'interfaccia usa pannelli chiari o scuri, una scena neutra e accenti blu per le azioni principali. Le anteprime statiche in `public/catalog/previews/<sha>.png` sono generate dai GLB alla pubblicazione del catalogo (`npm run catalog:publish`, Chromium senza GPU), una per contenuto di file: non aggiungono canvas WebGL alla sidebar e si rigenerano solo quando il GLB cambia. Mostrano solo i corpi dei prodotti, con una finitura neutra per rendere leggibile la geometria. Le anteprime non modificano i materiali della scena né dei file esportati.

Il selettore **Chiaro / Scuro** nella testata della demo aggiorna interfaccia, sfondo della scena e griglia senza azzerare il progetto. La scelta viene ricordata nel browser; al primo avvio si usa la preferenza del sistema. Con storage disabilitato il selettore continua a funzionare per la sessione corrente. Nella libreria il tema è controllato dall'host tramite `<Configurator3D theme="light" />` o `theme="dark"` (default `light`), con palette indipendenti per ciascuna istanza. Il tema non viene scritto nel JSON di progetto e non cambia le luci o i materiali dei prodotti.

## Architettura

I componenti React presentano lo stato e collegano gli eventi; le decisioni stanno in moduli verificabili senza montare React.

| Modulo | Responsabilità |
| --- | --- |
| `assembly/graph.ts` | Grafo dei giunti: lettura, scrittura, vicini, membri di un assieme, adattatori di import/export di `snapToItem`. |
| `assembly/manifest.ts`, `assembly/resolveJoints.ts` | Connettori del manifest, compatibilità, scoperta dei giunti a una posa, risoluzione dei giunti in sospeso. |
| `assembly/validation.ts`, `assembly/pairSpacing.ts` | Validazione geometrica e tecnica; distanze proponibili per una coppia specchiata. |
| `state/projectSlice.ts` | Progetto persistente e cronologia: l'unica parte che undo/redo attraversa. |
| `state/resourceSlice.ts` | Catalogo, manifest, metadati dei prodotti, limiti del vano, errori degli asset e riferimenti Three.js. |
| `state/interactionSlice.ts`, `state/reset.ts` | Selezione, aggancio in corso, gesti, preferenze di vista, cache derivate, e cosa azzera ogni tipo di cambiamento. |
| `state/selectors.ts` | Dati derivati per snapshot del progetto (grafo, pezzi fissi, anchor effettivi); da usare con `useShallow` nei pannelli. |
| `scene/commands.ts`, `scene/itemMovement.ts`, `scene/connectionPreview.ts`, `scene/attachment.ts` | Comandi di editing condivisi da Inspector, tastiera, handle imperativo, mouse e gizmo. |
| `scene/liveDrag.ts` | Anteprima durante il gesto sui gruppi Three.js live; non salva nulla. |
| `scene/Item.tsx`, `ui/*`, `Configurator3D.tsx` | Rendering, eventi e ciclo di vita React. |

Lo store di ogni configuratore compone le tre slice in un unico stato, così un comando aggiorna progetto, interazione e cache in una sola notifica. Cronologia, file esportato e `onChange` contengono soltanto il progetto: selezione, anteprime, caricamenti e riferimenti Three.js non creano passi di undo. Le correzioni dovute al caricamento (posizione risolta dall'anchor, riposizionamento dentro il vano appena i limiti sono noti) aggiornano il progetto senza aggiungere passi.

### Aggiungere un prodotto o una regola

1. Copiare il GLB nella cartella del catalogo (`public/models/<CATEGORIA>/<CODICE>.glb`), con marker `SNAP_<TIPO>__<NOME>` centrati sulle superfici di contatto (vedi [docs/contratto-glb-manifest.md](contratto-glb-manifest.md)).
2. Descrivere il prodotto in `catalog/manifest.json`: testi, connettori (`snapId` o `snapKind`), `compatibleWith`, capacità, tolleranze, clearance, collider, distinta e, se serve, colonne di fori, coppia specchiata, campate e direzioni. Quando un connettore dichiara `compatibleWith`, è il manifest a decidere la compatibilità: un nuovo tipo di punto non richiede modifiche al codice. Senza manifest la compatibilità deriva da `MATING_RULES` in `scene/mating.ts`.
3. `npm run build:lib && npm run catalog:check`, poi `npm run catalog:publish`: la revisione pubblicata in `public/catalog/` è ciò che la demo carica. Procedura completa e API in [docs/gestione-catalogo.md](gestione-catalogo.md).
4. Il catalogo inline (`CatalogItem[]` con `snapPoints`) resta supportato per gli host che non usano il catalogo pubblicato; i punti dichiarati sostituiscono i marker del GLB dei tipi indicati da `replaceSnapKinds`.
5. Una regola parametrica nuova (oltre a `mirror-pair` e `auto-snap-grid`) richiede invece una funzione pura in `scene/` o `assembly/`, un comando in `scene/commands.ts` e i relativi test; i componenti si limitano a mostrarne le opzioni.

## Coordinate e dati tecnici

- L'asse verticale è Y; posizioni e lunghezze runtime sono in metri; gli Euler XYZ sono in radianti.
- `catalog.size`, i collider, gli offset e le dimensioni delle clearance e `insertionDepth` del manifest sono espressi nelle unità del prodotto e moltiplicati una sola volta per `catalog.scale`.
- `PlacedItem.position` è il riferimento di base: il centro del collider si trova a `position.y + bodyHeight / 2`. La sua rotazione è applicata attorno al centro.
- Gli snap dichiarati in `catalog.snapPoints` sono già in metri, nel frame centrato del collider. Gli snap estratti dal GLB vengono scalati e trasformati in questo frame durante il caricamento.
- Le dimensioni idratate del corpo stabiliscono il riferimento degli snap anche quando il manifest contiene piccoli collider locali. I centri dei collider e gli offset delle clearance vengono riflessi per gli item specchiati.
- Tolleranze di aggancio e distanze delle regole mirror-pair sono in metri. L'aggancio usa la tolleranza più restrittiva dei due connettori e controlla che le normali, quando disponibili, siano opposte.
- `enclosure.dimensions`, quando presente, definisce un volume interno in metri, centrato su X/Z con base Y=0. In alternativa il volume è delimitato da `enclosure.floor` (un pavimento di carico in metri, disegnato nel modello: dalla sua faccia superiore fino alla sommità del modello) o dal nodo `Body_interior`. `enclosure.anchors` dichiara gli anchor in metri e prevale su quelli trovati nel GLB; `enclosure.doors` elenca i nodi porta che il pulsante **Apri** anima, che compare solo se il vano ne dichiara. Senza limiti interni la validazione segnala che l'ingombro richiede verifica.

I collider sono AABB conservative dei box ruotati: non sostituiscono una verifica CAD delle superfici reali. La validazione verifica connettori, capacità, tolleranze, cicli, collider e clearance dichiarati nel manifest. La qualità dei dati tecnici resta necessaria per un risultato affidabile.

Gli snap certificati dal catalogo sostituiscono i marker GLB dello stesso tipo. Gli id dei punti di un prodotto sono sempre unici: un punto del GLB che ripete un id viene rinumerato (`face`, `face-2`, …), quelli del catalogo restano invariati. `autoSnapGrid: false` nel catalogo disattiva anche una regola di foratura dichiarata nel GLB. I parametri numerici degli extras (tolleranze, dimensioni dei fori, normali) non validi, nulli o negativi vengono ignorati a favore dei valori predefiniti. I fori automatici richiedono contorni chiusi interni a una superficie; piccoli poligoni pieni e sottoalberi nascosti non vengono trattati come fori. Il rilevamento viene memorizzato per GLB, scala e regola, così più istanze riutilizzano il risultato.

Convenzioni dei modelli: [docs/glb-conventions.md](glb-conventions.md).

## Importazione, migrazione ed esportazione

`parseProject` accetta un oggetto o JSON, migra la versione legacy 0 alla versione 1 e rifiuta versioni future o malformate, ID duplicati, riferimenti a item mancanti, scale e dimensioni non positive e vincoli incompleti. I cataloghi e i manifest supportano la versione 1 e vengono validati anche quando passati inline. `ProjectParseError`, `CatalogParseError` e `AssemblyManifestError` elencano tutti i problemi in `issues`, ciascuno con il percorso JSON del valore errato. URL remoti e asset vengono caricati con gestione degli errori; le richieste dei dati vengono annullate quando cambia la sorgente o il componente viene smontato.

I vecchi `snapToItem` vengono convertiti giunto per giunto, appena sono caricati gli snap e le regole dei due prodotti coinvolti. Un collegamento non risolvibile resta in sospeso, viene segnalato e impedisce l'esportazione tecnica. Gli ID dei fori derivati dalla geometria possono cambiare quando si modifica un GLB o si corregge il rilevamento: per progetti persistenti preferire snap certificati con ID espliciti. I vecchi agganci basati su falsi fori devono essere corretti.

L'API espone `addItem`, `removeItem`, `selectItem`, `setProject`, `undo`, `redo`, `getProject`, `getValidation`, `exportPNG`, `exportGLB` e `exportPDF`.

PNG e GLB richiedono modelli caricati senza errori. PDF/BOM richiedono anche un manifest completo e l'assenza di errori bloccanti; la geometria viene ricontrollata al momento dell'esportazione. Il caricamento non viene mostrato come una configurazione valida. Le esportazioni sullo stesso store vengono eseguite in sequenza e ripristinano la selezione. Se il progetto cambia durante l'operazione, l'esportazione viene rifiutata e può essere ripetuta.

Il GLB contiene le geometrie esportabili, esclude wireframe e marker dell'interfaccia, conserva i transform mondiali e non modifica materiali o oggetti live. Il PDF divide descrizioni lunghe e tabelle su più pagine, ripetendo l'intestazione. L'helper `exportProjectPDF` usato direttamente produce un documento con stato “verifica tecnica non eseguita”: il chiamante può indicare `validated: true` solo dopo aver verificato asset, manifest e geometria correnti.

La scena usa un ambiente procedurale locale a bassa risoluzione con illuminazione diffusa e pannelli di riflessione su tutti i lati. Passare `environmentUrl` per un HDR servito dall'host oppure `null` per disabilitare i riflessi; le luci dirette restano attive. La demo passa esplicitamente il proprio HDR locale. Nessun URL `/hdr/...` viene richiesto implicitamente dalla libreria. `onTelemetry` è facoltativo e locale: l'host decide se e dove inviare gli eventi.

### Aggancio con mouse/touch e scorrimento sui fori

Il flusso guidato seleziona punto iniziale, destinatario e punto finale.
La selezione finale tramite scena o elenco apre un'anteprima persistente;
«Conferma aggancio» rivalida e registra l'operazione. Spostare il puntatore
fuori dal punto non cambia la destinazione selezionata. L'elenco mostra
inizialmente i punti compatibili, con un filtro per includere quelli esclusi.
Il picking usa il centro proiettato più vicino; un trascinamento sul marker
non viene interpretato come una scelta. Su touch i bersagli sono più ampi.

Il pannello del componente montato espone «Sposta su» / «Sposta giù».
`snapStepPreview` separa il componente dai supporti con serie `snapRepeats`,
calcola il foro immediatamente adiacente della stessa serie per ciascun
aggancio e verifica capacità, compatibilità, collisioni e contenimento.
`stepItemSnap` registra posizioni e agganci con una sola operazione undo.
I fianchi e gli altri prodotti appesi restano fermi; i componenti collegati
al pezzo spostato seguono il suo movimento. Un foro occupato, un'estremità,
un passo non verticale o discordante, un vincolo o un errore di validazione
blocca l'intero comando. Non si saltano fori. Sono preservati INT/EST,
connettori, doppio aggancio e specchiatura. Il comando opera anche se il
supporto è bloccato, purché i componenti effettivamente spostati siano liberi.
Le sedi specifiche del KIT prive di una serie ripetuta non offrono questo comando.

Un componente appeso alla faccia esterna del fianco (fori `laterale_est`) ha
anche «← Retro» / «Fronte →»: `snapStepPreview(..., 'across')` e
`stepItemSnap(..., 'across')` lo portano alla fila di fori accanto, alla stessa
quota (`holeColumnStep` in `scene/holeRows.ts`). Il passo è quello dei fori
rilevati dal GLB, 50 mm sui fianchi Syncro. Valgono gli stessi controlli dello
spostamento verticale. Il comando non compare su fori interni, sulle lamiere
frontale e posteriore (una sola fila) e sulle righe `snapRepeats` senza fori
rilevati.
