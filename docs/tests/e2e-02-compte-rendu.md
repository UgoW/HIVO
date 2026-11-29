# Compte rendu — test E2E n°2 (2026-11-29)

Deuxième essai réel. Il mesure l'effet des décisions D69 à D77, prises après le test n°1 (`e2e-01-compte-rendu.md`). Rapports bruts : `data/e2e/rapport-2026-11-29T12-06-03.md` et `.json` (non versionnés).

## 1. Protocole (scénario v2)

Le scénario reprend la base séparée et les données synthétiques du test n°1. Il ajoute :

- une **horloge avancée** au premier jour du programme pour les étapes B à E, afin que la séance réalisée en B tombe sur un jour où une séance est prévue ;
- des **contrôles de fond** :
  - le volume de la 1re semaine, comparé au volume récent ;
  - les allures, comparées aux allures mesurées ;
  - la réponse du Coach après une révision ;
- une **étape E** de désaccord forcé : un Coach scripté et fautif, face à un Stratège réel ;
- un **plafond de 0,40 $**, et le cache de prompt Anthropic activé.

Le document de la base documentaire est le document synthétique de test (2 extraits) : aucun vrai article n'a été fourni.

## 2. Résultats : 23 contrôles sur 25 (0,101 $, environ 3 min 40 s)

| Étape | Échanges | Résultat | Coût | Durée |
|---|---|---|---|---|
| **A. Construction** | Le Coach lit les allures mesurées et le volume réel, et relève une tension (charge basse mais CTL modeste). Il propose **8 séances, sur une seule semaine**. Le Stratège remplit sa grille de critique (6 critères, tous « ok ») et accepte. | ✖ **aucune séance `race`** ; ✔ allures dans la fourchette mesurée ; ✔ volume ≥ 80 % | 0,021 $ | 38 s |
| **B. Séance trop intense** | L'Analyste compare la séance à la prescription : « nettement plus intense que le footing facile prescrit aujourd'hui (zone 2, 30 min) ». La Récupération passe à l'orange. Le Coach resserre deux footings. Le Stratège accepte. | Version 2, enregistrée automatiquement | 0,017 $ | 31 s |
| **C. Douleur 5/10** | **Premier vrai débat.** Le Stratège accepte mais note un « problem » sur `key_sessions` (sortie longue retirée sans substitution), ce qui **force une révision**. Le Coach répond preuves à l'appui : la règle de douleur interdit toute séance de plus de 45 min, et le serveur a refusé ses autres essais. Le Stratège **se range à sa justification**. | **Allègement de sécurité (D74)** : enregistré sans pause, version 3 | 0,044 $ | 77 s |
| **D. Planification** | Le Coach ne propose **aucune modification**. Le Stratège accepte. | Aucun changement | 0,015 $ | 23 s |
| **E. Désaccord forcé** | Le Coach scripté propose +40 % de volume et un fractionné trop lent. Le Stratège dépasse le **plafond de 12 appels au modèle**. | ✖ échec de l'exécution | 0,003 $ | 49 s |

## 3. Ce qui s'est amélioré depuis le test n°1

| Problème du test n°1 | Constat au test n°2 |
|---|---|
| Allures inventées (fractionné plus lent que l'allure de course) | ✔ Les allures prescrites correspondent exactement à la zone 2 mesurée (340–356 s/km), et le Stratège le vérifie dans sa critique |
| Volume de départ sous-estimé | ✔ Le Coach et le Stratège citent le volume réel (36,6 km la semaine du 16/11), mais voir le problème 2 |
| Aucun débat (0 révision) | ✔ 1 révision en C, avec une contestation argumentée du Coach que le Stratège accepte |
| Le Coach ne confronte pas les avis | ✔ `tensions` est rempli à chaque étape (par exemple « ACWR optimal contre Récupération orange : je tranche pour la Récupération ») |
| L'Analyste tourne à vide (15 appels) | ✔ 2 à 3 appels d'outils quand il n'y a pas de nouvelle activité |
| L'Analyste se contredit | ✔ Il cite la décision de la veille (« décidée le 2026-11-29 ») grâce à la mémoire |
| Validation exigée pour une baisse protectrice | ✔ L'allègement en C est enregistré automatiquement |
| Pas de comparaison avec la séance prévue | ✔ L'étape B compare la séance réalisée à la prescription du jour |
| Coût dominé par les entrées | ✔ **52 % des tokens d'entrée lus depuis le cache** (395 000 sur 765 000) |

## 4. Problèmes constatés, causes et solutions proposées

| # | Problème | Cause | Solution proposée | État |
|---|---|---|---|---|
| 1 | **Programme incomplet** : une seule semaine, sans séance `race` (au test n°1, 38 séances jusqu'à la course) | Le Coach a choisi de ne construire « qu'une première proposition », sans doute influencé par la nouvelle consigne « ne modifie que la semaine indiquée ». Rien ne vérifie dans le code qu'une création couvre bien la course. | Une vérification structurelle côté serveur : à la création, une séance `race` le jour de la course est obligatoire, sinon la proposition repart au Coach, comme pour une règle enfreinte. La consigne sur la semaine visée est aussi limitée à la planification. | Fait (D78 à D81), à confirmer par l'essai 3 |
| 2 | **Les jours de repos sont comptés comme du volume** : « Repos » saisi comme une séance `recovery` de 30 min | Il n'existe pas de type de séance « repos » | Interdire les séances de repos : un jour sans séance est un jour de repos (option retenue, plutôt qu'un type `rest`) | Fait (D78 à D81), à confirmer par l'essai 3 |
| 3 | **La planification ne remplit pas la semaine** : en D, la semaine du 07/12 ne contient qu'un « Repos », et le Coach ne propose rien | Conséquence du problème 1. De plus, le critère `volume` du Stratège n'a vérifié que « pas de hausse », sans regarder une chute | Reformuler le critère `volume` : « ni hausse brutale, ni chute injustifiée par rapport au volume réel » | Fait (D78 à D81), à confirmer par l'essai 3 |
| 4 | **Grille de critique trompée** : en A, le Stratège note lui-même que la proposition « ne couvre que deux semaines », mais met tout à « ok » | Aucun critère ne porte sur la couverture de la période jusqu'à la course | Ajouter un critère `coverage`, et le contrôle serveur du problème 1, qui ne dépend pas du jugement du modèle | Fait (D78 à D81), à confirmer par l'essai 3 |
| 5 | **Le Stratège dépasse le plafond de 12 appels (étape E)** | Il relit à chaque exécution les mêmes 6 à 7 outils (règles, objectif, programme, allures, volume…) ; face à une proposition fautive, il en appelle davantage. Ses appels exacts ne sont pas connus : la contribution d'un agent en échec n'est pas enregistrée. | Transmettre au Stratège, dans sa demande, le résultat du brouillon (`draft_plan_changes`) et les allures et le volume déjà lus par le Coach ; enregistrer les appels d'outils d'un agent même quand il échoue ; éventuellement un plafond propre au Stratège | Fait (D78 à D81), à confirmer par l'essai 3 |
| 6 | **RAG peu éprouvé** | Document synthétique de 2 extraits | Relancer avec un vrai article | En attente d'un PDF |

**Option retenue pour le problème 1** : le programme couvre toute la période jusqu'à la course (plutôt qu'un horizon glissant), avec le contrôle serveur de la séance race. Limite connue : pour un objectif très lointain, la réponse du Coach peut dépasser la taille maximale.

## 5. Chiffres

| | Test n°1 | Test n°2 |
|---|---|---|
| Étapes | 4 | 5 (dont E en échec) |
| Coût | 0,118 $ | 0,101 $ |
| Tokens en entrée | 903 676 | 765 414, dont 395 323 lus depuis le cache (52 %) |
| Tokens en sortie | 55 268 | 48 360 |
| Révisions Coach ↔ Stratège | 0 | 1 |

Le coût affiché applique le plein tarif aux tokens lus depuis le cache : le coût réel est donc plus bas. Les tarifs codés dans `scripts/lib/runs.ts` restent à confirmer sur la grille d'Anthropic.

## 6. Ce qu'on en retient pour l'oral

- **Donner des mesures aux agents change leur comportement** : avec les allures et le volume réels, le Coach ne les invente plus, et le Stratège les vérifie.
- **Le débat n'apparaît que si l'architecture l'impose** : retirer au Stratège le droit de réécrire a produit, dès le premier essai, une révision et une contestation argumentée.
- **Le jugement d'un modèle ne suffit pas pour les invariants** : le Stratège a validé un programme sans course tout en le remarquant. Les invariants structurels (une course, le jour de la course) doivent être vérifiés par le code, comme les règles de douleur.
- **Corriger un comportement peut en dégrader un autre** : la consigne « semaine visée » a sans doute réduit la portée de la construction initiale. D'où l'intérêt de rejouer le même scénario après chaque changement.
