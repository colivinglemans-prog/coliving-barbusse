# Chauffage — Heatzy Pilote Pro

> Référence détaillée du chauffage (API Heatzy, scheduling, alertes, dashboard, mode été, transitions) — complément de [CLAUDE.md](../CLAUDE.md), qui en résume les règles critiques. À lire avant de modifier ou d'expliquer le code de ce sujet.

## Heatzy Pilote Pro

- **API** : Gizwits (`https://euapi.gizwits.com`), App ID `c70a66ff039d41b4a220e198b0fcc8b3`
- **Auth** : Email/password → token 7 jours (lazy refresh dans `lib/heatzy.ts`)
- **15 radiateurs** sur 4 zones : RDC (5), Chambre RDC (1), 1er étage (6), Dernier étage (3) ; tous appairés (Chambres 3 et 7 ré-appairées, vérifié le 2026-11-07)
- **Modes** : `cft` (confort), `eco`, `fro` (hors-gel), `stop`, `presence` (via `derog_mode: 3`)
- **Températures par défaut** : confort 19°C (20°C dernier étage), éco 15°C (printemps)
- **Température API** : valeurs en dixièmes (179 = 17.9°C), diviser par 10
- **Config** : `data/heatzy-zones.json` (device IDs, zones, nightMode, mapping Beds24)

### Logique scheduling (une seule source : `lib/heating-schedule.ts`)

**`expectedHeatingMode(bookings, today, hour, zone)`** rend `{ situation, mode }` — `occupied`,
`arrival-morning`, `preheat-eco`, `preheat-cft`, `turnaround`, `checkout`, `vacant` (`mode: null` :
rien d'imposé). C'est **la** règle, pure, utilisée par `heating-automation`, `heating-reset`
(`resetTarget`), `/api/dashboard/heating` (`expectedMode`, `getHeatingRules(situation, …)`) et la
sonde `heating` de la préparation d'arrivée. Elle remplace trois copies qui avaient divergé
(2026-11-07) : le dashboard annonçait hors-gel puis confort un jour de rotation, là où
l'automatisation pose l'éco de 10 h à 17 h. **La référence est l'automatisation.** Le test
`tests/heating/expected-mode.test.ts` garde les anciennes copies en oracle sur une semaine
simulée ; toute modification de la règle doit l'y faire apparaître. `lib/heatzy.ts` réexporte
ces fonctions pour les anciens imports.

**Chambres occupées** :
- 7h-20h : mode présence
- 20h-0h : confort
- 0h-5h : confort
- 5h-7h : confort

**RDC occupé (nightMode: "presence")** :
- 7h-20h : mode présence
- 20h-0h : confort
- 0h-5h : **présence** (éco si personne dans les espaces communs la nuit)
- 5h-7h : confort

**Entre deux réservations (même jour)** :
- 9h-17h : éco
- Sinon : hors-gel

**Pas de réservation** : hors-gel

**Pré-chauffage** (jour du check-in) : éco à 12h, confort à 15h (montée progressive pour éviter de faire sauter les plombs).
**Préchauffe selon l'écart** (25/12/2026, `lib/heating-preheat.ts`, en observation tant que `PREHEAT_GAP_MODE` vaut `observe`) : une zone dont la pièce la plus froide est loin de sa consigne part en confort plus tôt, au plus tôt A − 6 h (1 °C/h + 30 min, décalage de la zone compris), et y reste jusqu'à l'arrivée ; jamais un jour de rotation. Le reset, le dashboard, le forçage manuel et la préparation d'arrivée lisent la même mémoire (`earlyComfortZones`).

**Confort du soir d'arrivée** (25/12/2026, `lib/heating-evening.ts`, en observation tant que `EVENING_CFT_MODE` vaut `observe`) : le jour d'une arrivée, dès l'heure d'arrivée et tant que la zone est attendue en présence (jusqu'au confort de 20 h, décalage des étages compris), une pièce encore sous 18 °C reste en **confort** au lieu de la présence, qui la laisserait à 15 °C tant que personne n'y entre. Deux passages de suite à 18 °C ou plus la libèrent : elle repasse en présence jusqu'à 20 h. Vérandas et chambre 9 écartées (`preheatIgnore`) ; le délestage passe avant. Mémoire `barbusse:heating:evening-cft:<date>` (24 h), lue par l'automation seule : le reset et la fin d'un override remettent la présence 15 min au plus (accepté).

**Chambres restées vides** (observation, 25/12/2026) : le journal des températures garde aussi `derog_mode` (`derog`) ; `roomPresence` (`lib/heating-temps.ts`) en tire, par chambre et par jour, les relevés en mode présence et ceux où quelqu'un est détecté (un relevé ne compte que si le précédent était déjà en présence : le palier n'est pas remis à jour au retour en présence). Bilan : `scripts/room-presence.ts` (usage en tête du fichier). « Jamais vue » n'est pas « vide » (présence lisible de 7 h à 20 h seulement). Objectif ultérieur, sur accord de l'hôte : la nuit en présence pour les chambres jamais vues.

**Horaires convenus** (2026-11-16, `lib/stay-hours.ts`) : `StayDates` porte `arrivalHour` /
`departureHour` **seulement s'ils ont été convenus** (`withAgreedHours`). Arrivée anticipée A :
préchauffage aux mêmes écarts (éco A − 5 h, confort A − 2 h, `preheatHours`, borné à la journée),
occupé dès A ; `heating-reset` compte le jour comme occupé dès l'éco du préchauffage. Départ
tardif D : occupé **jusqu'à D** (au lieu de 10 h), puis rotation ou hors-gel ; la descente reste à
l'heure dans toutes les zones (pas de `staggerMinutes`). Le bandeau du dashboard l'écrit
(`agreedRule` : « Départ tardif convenu à 16 h »). Tests : `tests/heating/agreed-hours.test.ts`,
dont une non-régression complète sur table vide.

### Délestage (2026-11-09 — coupures à 9 kVA, 14 voyageurs)

15 radiateurs **ACOVA Atoll LCD 1 000 W** (fluide caloporteur), 15 kW installés pour un abonnement de 9 kVA.

- **Échelonnement** : chaque zone a un décalage signé `staggerMinutes` (`data/heatzy-zones.json`) ;
  `zoneHour(hour, minute, stagger)` donne l'heure à laquelle la zone lit la règle. **Dernier étage
  −15 min** (zone la plus froide, d'abord), **RDC et chambre RDC à l'heure**, **1er +15 min** :
  préchauffage éco 11 h 45 / 12 h / 12 h 15, confort 14 h 45 / 15 h / 15 h 15, confort du soir
  19 h 45 / 20 h / 20 h 15. **Seules les montées en chauffe sont décalées** (`staggered` : la zone en
  avance prend le mode décalé s'il chauffe plus, la zone en retard garde l'ancien s'il chauffe moins) ;
  les descentes (7 h, 10 h départ, 17 h arrivée, minuit) restent à l'heure partout. Les appelants
  passent la minute de Paris (`heating-automation`, `heating-reset`, dashboard, sonde d'arrivée).
- **Charge estimée** (`lib/radiator-load.ts`) : par radiateur, consigne du mode (`cft`, `cft1`/`cft2`
  = confort −1/−2 du mode présence, `eco`, hors-gel 7 °C), écart à la température : ≥ 1 °C ou
  `Heating_state = 1` → 100 %, régulation → 1/3, au-dessus → 0 ; **hors ligne ou illisible → 100 %**.
  Puissance `powerW` (défaut 1 000 W). Pour décider d'un délestage, la consigne retenue est celle
  que le radiateur **aura** après le passage (`expectedSetpoint`).
- **Délestage tournant** (`lib/load-shedding.ts`, `heating-automation`, situations occupé /
  préchauffage / rotation) : au-delà de `ELECTRICAL_BUDGET.radiatorCapW` (6 kW à 9 kVA, 9 kW à
  12 kVA), des zones qui visent le confort passent en **éco pour le quart d'heure**, ordre
  **dernier → 1er → chambre RDC**, jamais le RDC ; une zone délestée au quart d'heure précédent passe
  après les autres ; une zone devenue superflue est rendue. État Redis `barbusse:heating:shed`,
  respecté par `heating-reset`. ntfy priorité 3 au premier délestage du jour.
  ⚠️ **En observation** depuis sa mise en service (`LOAD_SHEDDING_MODE = "observe"`,
  `lib/electrical-budget.ts`) : le passage calcule et affiche les zones qu'il délesterait
  (`observedShedZones`), sans rien appliquer. Le 9/11 à 21 h 54, 13 radiateurs sur 15 en demande
  de chauffe donnaient 13,3 kW estimés alors que le compteur de 9 kVA tenait : l'estimation est
  pessimiste (`Heating_state` = demande du Heatzy, pas pleine puissance ; l'ACOVA régule aussi).
  À activer après calibrage (puissance max du Linky, courbe Enedis, module TIC).
- **Consignes** : celles montées au-dessus de la zone (boutons du Heatzy, laissés libres) sont
  ramenées à chaque passage de `heating-automation` (15 min) pendant un séjour.
- **Coupure de courant** (`lib/power-cut.ts`) : 3 radiateurs ou plus en ligne au passage précédent
  et hors ligne à celui-ci → coupure **soupçonnée**, sans alerte ; toujours 3 ou plus hors ligne au
  passage suivant (15 min) → ntfy **priorité 5** « Coupure de courant probable » (depuis le
  2026-11-10 : un cloud Heatzy ou une box qui décroche une minute ne réveille plus personne) ; tous
  revenus → « Courant revenu » en **priorité 1**, seulement si l'alerte était partie. Une coupure non résolue est oubliée après 6 h (circuit resté coupé) ; une
  nouvelle chute pendant une coupure ouverte relance l'alerte. **Tous** les radiateurs hors ligne :
  titre « Coupure de courant ou box Internet » (box ou cloud Heatzy en panne, indiscernables).
  Pendant une coupure, l'alerte « n'ont pas pris leur mode » est tue.
- La situation globale (libellés, consignes ramenées, délestage) n'est pas décalée : écarts d'un
  quart d'heure sur les montées, cosmétiques.
- **Avant de passer le délestage en actif** : `expectedMode` du dashboard et la sonde d'arrivée
  ignorent les zones délestées (une zone en éco y paraîtrait en écart).
- **Dashboard** : charge estimée, plafond et zones délestées sous la règle active
  (`barbusse:heating:load`, lue aussi par l'automation du ballon pour l'appoint).

**Reset (`heating-reset`, toutes les 4 h)** : un **jour d'arrivée compte comme occupé dès 12 h**
(`resetTarget`) — mode du préchauffage (ou éco en rotation), consignes remises seulement si
elles ont été montées. Avant le 2026-11-07, les passages de 12 h et 16 h remettaient le
hors-gel par défaut et coupaient le préchauffage jusqu'au quart d'heure suivant.

### Fonctions utilitaires

- `lib/heating-schedule.ts` : `expectedHeatingMode`, `heatingSituation`, `isOccupiedAt`,
  `getOccupiedMode(zone, hour)`, `getBetweenReservationsMode(hour)`, `resetTarget`,
  `getHeatingRules(situation, hour, nextCheckIn)`
- `lib/heatzy.ts` : client Gizwits, `getLockedDevices()` (Redis `heatzy:locked-devices`, repli
  `LOCKED_DEVICES`), mode été
- `data/heatzy-zones.json` : `unpaired: true` marque un radiateur dont le module n'est plus
  appairé — ignoré par la préparation d'arrivée, toujours piloté par l'automatisation. Aucun
  aujourd'hui.

### Alertes des crons chauffage (ntfy, anti-répétition)

`heating-health` (connectivité) et `heating-automation` (radiateurs qui refusent leur mode,
`failures[]`) passent par `nextAlertState` du socle, état dans Redis
`barbusse:alert:heating-health` / `barbusse:alert:heating-automation` (`lib/alert-memory.ts`) :
une notification à l'ouverture, une quand un nouveau radiateur tombe, une en **priorité 1** au
rétablissement — **jamais deux fois à gravité égale** (`heating-health` renvoyait la même alerte
toutes les 30 min). `sendHeatingAlert(subject, body, priority = 4)` (`lib/alerts.ts`).

Depuis le 2026-11-10 (règle commune, voir `docs/surveillance.md`) : `heating-health` ne compte un
radiateur qu'**hors ligne deux contrôles de suite** (`reportAlerts`, `confirmAfter: 2`) et ignore
ceux d'une coupure soupçonnée ou signalée ; les erreurs des crons `heating-health`,
`heating-automation` et `heating-reset` passent par `reportCronRun` (deux passages en erreur
avant l'alerte, une seule tant que l'erreur dure, retour en priorité 1 au premier succès).

Depuis le 2026-11-14 :
- **`alerts: false`** sur un appareil de `data/heatzy-zones.json` (`alertIgnoredDids`,
  `lib/heatzy.ts`) : le radiateur reste piloté par l'automatisation et le reset, mais n'entre plus
  dans aucune alerte — `heating-health`, « n'ont pas pris leur mode » (ni dans le décompte ni dans
  le corps), détection de coupure, préparation d'arrivée (traité comme `unpaired`). **Véranda D**,
  panne connue sans conséquence (décision de l'hôte). Retirer le champ une fois le radiateur réparé.
- **Priorité de `heating-health`** : gravité de chaque radiateur 3 si la maison est vide, 4 si des
  voyageurs sont là ou arrivent d'ici demain (`getBookingsAround`, `guestsAround`) ; l'envoi part
  en 4 dès que plusieurs radiateurs **confirmés** sont en défaut, ou si Beds24 est illisible
  (option `priority` de `reportAlerts`, décidée sur les confirmés pour qu'un radiateur vu une
  seule fois ne relance pas l'alerte ouverte).

### Alertes (basées sur température + comportement)

**Sans réservation** :
- `Heating_state=1` + temp > 10°C → "Chauffe sans réservation"
- temp > cft_temp + 3°C → "Température anormale"

**Avec réservation** :
- Pas en mode présence (journée) → warning
- `Heating_state=1` + temp < consigne - 5°C → "N'atteint pas la consigne"
- `Heating_state=0` + temp < consigne - 3°C → "Ne chauffe pas"
- temp > cft_temp + 3°C → "Température anormale"

**Toujours** : offline, consigne modifiée par voyageur

### Dashboard chauffage (`/dashboard/heating`)

- **Cartes résumé** : en ligne, hors ligne, total, actions requises
- **Règles actives** : bandeau bleu avec règle actuelle + prochaine
- **Contrôle global** : 5 boutons mode (admin only)
- **Zones** : carte par zone avec boutons mode + grille devices
- **Carte device** : mode, temp actuelle → consigne, tendance ↑↓, badge "Chauffe", indicateur présence (vert/gris + durée), alertes erreur/warning, bouton lock
- **Toggle admin/viewer** : prévisualiser la vue viewer
- **Polling** : refresh 30s, tendance basée sur historique 5 min côté client
- **Lock** : verrouiller un device en hors-gel (ignoré par crons), liste Redis `heatzy:locked-devices`
  (repli `LOCKED_DEVICES`). Depuis le 2026-11-16, chaque verrou porte une date de fin
  (`heatzy:locked-until`) : le départ du séjour en cours, sinon du prochain, fixé au clic.
  `heating-automation` le lève ce jour-là, une fois la maison libérée, et notifie en priorité 2.
  Un jour de rotation, un verrou posé pour les arrivants n'est donc plus levé au départ des
  partants. Un verrou sans date garde l'ancienne règle (levé au premier départ). Logique pure :
  `lib/heating-locks.ts`. La carte affiche « jusqu'au départ du JJ/MM ».
- **Override temporaire** (2026-11-30, admin) : sur la carte d'un radiateur, un mode (Confort, Éco,
  Présence, Hors-gel — jamais Stop) et une durée (1, 2, 3, 4, 6, 8, 12 ou 24 h), **même hors
  séjour**. Hachage Redis `heatzy:override` (radiateur → `{ mode, until, setAt }`), route
  `POST /api/dashboard/heating/override` `{ deviceId, mode, hours }` / `DELETE ?deviceId=`
  (`denyNonAdmin`). Pendant l'override, `heating-automation` **réapplique le mode à chaque
  passage** (un bouton du Heatzy ne le défait pas ; ni consignes ramenées ni délestage pour lui),
  `heating-reset` l'ignore, le dashboard n'en tire aucune alerte de chauffe et la préparation
  d'arrivée l'écarte comme un verrouillé. À l'échéance, le passage suivant (≤ 15 min) le rend à
  l'automatisation avec le mode du moment (`resetTarget` : hors-gel maison vide) et notifie en
  **priorité 2** ; « Annuler » le fait tout de suite. Verrou et override s'excluent : la route
  refuse un override sur un radiateur verrouillé (409), poser un verrou efface l'override. Mode
  été : l'override n'est ni appliqué ni levé avant la fin du mode été. Logique pure :
  `lib/heating-overrides.ts` (`tests/heating/overrides.test.ts`). Bandeau « Forcé en Confort
  jusqu'à 18 h 30 ». **Par zone** (2026-12-08) : bloc « Réglages temporaires de la zone » de la
  carte de zone, `POST … { zoneId, mode, hours }` / `DELETE ?zoneId=` : le même override posé sur
  chaque radiateur de la zone, les verrouillés sautés et nommés dans la réponse ; l'annulation
  par zone ne touche que les radiateurs forcés.
- **Consigne confort temporaire** (2026-12-08, admin ; né d'un séjour par gel, « RDC à 20 °C
  pendant 2 h ») : monter la consigne confort d'un radiateur ou d'une zone de 19,5 à 22 °C
  (demi-degrés, **au-dessus de la consigne de la zone seulement**), pour 1 à 24 h. **Distincte de
  l'override et cumulable** : l'override tient le mode, la consigne temporaire la température ;
  chacune finit à son heure, poser l'une ne lève pas l'autre. La consigne éco ne bouge pas.
  Hachage Redis `barbusse:heatzy:setpoint-boost` (radiateur → `{ cftTemp, until, setAt }`,
  dixièmes de °C), route `POST /api/dashboard/heating/setpoint-boost` `{ deviceId | zoneId, temp,
  hours }` / `DELETE ?deviceId= | ?zoneId=` (`denyNonAdmin`, 409 en mode été ou si aucun radiateur
  ne peut monter). Envoyée tout de suite aux radiateurs ; ensuite `heating-automation` et
  `heating-reset` la prennent pour consigne de la zone (`zoneWithBoost`) : reposée si le radiateur
  s'en écarte, jamais « ramenée ». À l'échéance, `heating-automation` remet les consignes de la
  zone (quel que soit le mode) et notifie en **priorité 2** ; « Annuler » / « Remettre la
  consigne habituelle » le fait tout de suite (sur une zone : seulement les radiateurs qui en
  ont une). **Fin garantie** : la consigne n'est effacée de Redis qu'une fois les consignes de la
  zone acceptées ; refusées, elle reste échue et le passage suivant réessaie (sous un override,
  rien d'autre ne ferait redescendre le radiateur), la ntfy part une seule fois, à la remise.
  Annuler ou **verrouiller** le radiateur la rend échue (`endBoost`) avant la remise. Le cron
  relit la consigne juste avant de la reposer ou de l'effacer : annulée ou reposée depuis le
  dashboard pendant son passage, il n'y touche pas. Tenue aussi maison vide et quand le mode
  forcé est refusé. Mode été : le formulaire n'est pas proposé.
  Logique pure : `lib/heating-boosts.ts` (`tests/heating/boosts.test.ts`) ; crons :
  `tests/heating/boost-crons.test.ts` ; routes : `tests/heating/boost-routes.test.ts`. Bandeau « Confort à 20 °C jusqu'à 14 h », avec « sans
  effet » quand le radiateur est en éco, hors-gel ou stop.

### Présence

- **Détection** : `derog_mode=3` + `mode` commence par `cft` = présence détectée
- **Limitation** : capteur ne remonte son état que en mode présence (`derog_mode=3`)
- **Diminution** : affiche l'écart cft_temp - eco_temp quand personne n'est détecté
- **Comportement normal** : `cur_signal=fro` quand personne ≠ problème fil pilote
- **Paliers** (non documentés par Heatzy) : `cft` (présence), puis `cft1`, `cft2` (confort −1 / −2 °C),
  puis `eco` quand la pièce se vide. Le dashboard lit `cft1`/`cft2` comme une présence,
  `lib/radiator-load.ts` comme une pièce vide : la détection du départ ne compte que `cft` et
  **journalise le palier brut** pour trancher sur les départs observés.

### Détection du départ (phase B, en observation depuis le 2026-11-20)

- **But** : savoir à quelle heure la maison se vide vraiment le jour du départ, pour couper le
  chauffage à ce moment-là (phase C) plutôt qu'à heure fixe. **En observation, le chauffage ne
  change jamais** : `heating-automation` pose ses modes, puis observe.
- **Quand** : le jour d'un départ, de 5 h à l'heure de départ + 30 min (11 h 30 en standard,
  16 h 30 pour un départ convenu à 16 h). Pas en mode été (aucune présence remontée).
- **Signaux** : présence des radiateurs lus par le passage (aucun appel Heatzy de plus), état de
  la serrure, journal Nuki depuis la veille 18 h (porte verrouillée seulement), message de départ
  du voyageur dans le fil Beds24 (un passage sur deux, jamais le texte gardé).
- **Règle** (`departureTransition`, `lib/departure-detection.ts`) : porte verrouillée **après une
  ouverture du jour même, à partir de 5 h** (`OBSERVE_FROM_HOUR` : un retour de soirée à 2 h,
  verrouillé de l'intérieur, n'est pas une sortie) **et** 3 passages sans présence, ou message
  de départ → « partis », à l'heure du verrouillage. Ensuite, **toutes** les ouvertures depuis le
  constat sont examinées (`returnAfter`) : le code du séjour qui rouvre → « revenu », même si le
  ménage ouvre après lui ; une ouverture à la main ne compte que si personne d'autre n'est entré
  depuis le constat.
- **État** : `barbusse:departure:<id>` (7 jours), inscrit à chaque écriture dans l'index
  `barbusse:departure-index` (ensemble, 7 jours) que lit le calendrier — plus de SCAN de la base.
- **Journal** : `barbusse:departure-journal:<jour>` (14 jours), présence par radiateur avec son
  palier, serrure, événements, message. Le lendemain :
  `node --env-file=.env.local scripts/departure-journal.mjs 2026-12-06`.
- **Notification** (priorité 2, une fois) : « Départ estimé à 8 h 42 (observation : chauffage non
  modifié) ».
- **Interrupteur** : `DEPARTURE_DETECTION=observe|live|off` (défaut `observe` ; `live` pas encore codé).

### Mode été (chauffage suspendu)

- **Toggle** : bouton "Activer le mode été" dans `/dashboard/heating` (admin only). Bandeau ambre persistant tant qu'actif avec bouton "Désactiver".
- **Effet** : tous les radiateurs passent en `stop` (fallback `fro` si firmware ne supporte pas stop ou device offline). Les crons `heating-automation` et `heating-reset` deviennent no-op (`{ skipped: "summer-mode" }`). Les alertes "chauffe sans réservation" / "ne chauffe pas" sont masquées.
- **Cron `heating-health` reste actif** : surveillance connectivité conservée (utile pour repérer un device tombé avant l'automne).
- **Flag** : stocké en Redis (`heatzy:summer-mode`), cache 60s.
- **API** :
  - `GET /api/dashboard/heating/summer-mode` → `{ enabled }`
  - `POST /api/dashboard/heating/summer-mode { enabled: true|false }` → si `true`, tente `stop` puis fallback `fro` device par device, tolérant aux pannes individuelles (continue si un radiateur est offline). Retourne `{ success, enabled, stopped, fallbackFro, failed: [{name, reason}] }`.
- **Helpers `lib/heatzy.ts`** : `getSummerMode()`, `saveSummerMode(enabled)`.

## Logique check-in/check-out (transitions)

**Jour du check-in** :
- 0h-12h : hors-gel (pas encore de pré-chauffage)
- 12h-15h : éco (pré-chauffage progressif)
- 15h-17h : confort (pré-chauffage final)
- **17h+** : réservation active (mode présence, occupé)

**Jour du check-out** :
- **0h-10h** : encore considéré occupé (voyageur sur place, prépare ses affaires)
- **10h+** : transition vers le mode suivant :
  - Check-in même jour → "entre deux réservations" (éco 9h-17h, sinon hors-gel)
  - Sinon → "pas de réservation" (hors-gel)

La condition `isCurrentlyOccupied` :
```
(arrival < today && departure > today)
|| (arrival === today && departure > today && hour >= (arrivalHour ?? 17))
|| (departure === today && hour < (departureHour ?? 10))
```
(`arrivalHour` / `departureHour` : horaires convenus, absents sans accord.)

Elle n'existe plus qu'une fois : `isOccupiedAt` dans `lib/heating-schedule.ts`, derrière
`expectedHeatingMode`. Exception voulue : `heating-reset` traite le jour d'arrivée comme occupé
dès 12 h.

## Cron Jobs (via cron-job.org)

Le reset ne relit pas les radiateurs après application : un échec de commande n'apparaît que
dans `failures` de sa réponse. Les échecs de `heating-automation`, eux, partent par ntfy.
