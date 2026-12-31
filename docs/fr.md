# Transport en commun de Sherbrooke (STS)

Les **prochains passages** des autobus de la Société de transport de
Sherbrooke (STS) et les **perturbations** annoncées à vos arrêts, dans Gladys.

Intégration non officielle : elle n'est ni affiliée à la STS ni approuvée par
elle. « STS » et « Société de transport de Sherbrooke » sont des marques de la
Société de transport de Sherbrooke. L'intégration n'a jamais été testée dans
un vrai Gladys : ses tests reposent sur des faux serveurs construits d'après
la documentation GTFS-Realtime et la forme du flux public de la STS (données
synthétiques).

## Démarrer en 3 étapes

Aucune connaissance technique n'est nécessaire, et aucun compte : il n'y a
**rien à créer, aucune clé**.

1. **Vérifiez l'adresse de votre maison dans Gladys** : _Paramètres →
   Maisons_. La maison doit avoir une position sur la carte. L'intégration s'en
   sert pour trouver les arrêts proches de chez vous. La position reste dans
   votre Gladys.
2. **Installez l'intégration** depuis le catalogue des intégrations, et
   acceptez l'accès à la position de la maison. Ouvrez sa page de
   configuration et cliquez sur **Enregistrer**, sans rien remplir.
3. Ouvrez l'onglet **Découverte** de l'intégration. Les 3 arrêts les plus
   proches de chez vous y sont proposés, avec leur nom et la direction des
   lignes, par exemple « STS – King / Wellington (14 → Université de Sherbrooke, 3 → Carrefour de l'Estrie, …) ».
   Cliquez sur **Ajouter** pour chacun de ceux qui vous intéressent.

C'est tout. Vous avez maintenant, pour chaque arrêt, les **prochains
passages** et les **perturbations** que la STS annonce à cet arrêt.

Le message en haut de la page de configuration indique la prochaine chose à
faire. Par exemple : « Prêt : 3 arrêts à ajouter. Ouvrez l'onglet
Découverte… ».

Les noms des appareils commencent par **STS –**. Vous pouvez les renommer
librement dans Gladys.

### Afficher les passages sur le tableau de bord

1. Ouvrez le tableau de bord, puis cliquez sur **Modifier**.
2. Ajoutez un widget et choisissez **Passages STS**.
3. Choisissez l'arrêt, puis enregistrez.

Les passages sont des **horaires prévus**, marqués d'un **~** : « ~12 min »
signifie « prévu dans 12 minutes ».

## Et le temps réel ?

La STS publie un flux de passages en temps réel, mais il est **vide et figé
depuis le 8 décembre 2025** (vérifié le 8 décembre 2026). Les passages
viennent donc des **horaires prévus** de la STS, par Transitous, un service
communautaire gratuit, lus au plus toutes les 2 minutes.

Les **perturbations**, elles, sont en direct : la STS publie ses avis
(« l'arrêt 552 ne sera pas desservi ce soir ») dans un flux ouvert, lu au plus
toutes les 5 minutes pour tous vos arrêts à la fois.

## Surveiller d'autres arrêts (travail, école…)

Pour un arrêt loin de chez vous :

1. En bas de la page de configuration, cliquez sur **Chercher un arrêt**.
   Tapez un nom de rue ou le numéro de l'arrêt, par exemple « Wellington » ou
   « Belvédère ».
2. La réponse liste les arrêts avec leur numéro et la direction de leurs
   lignes, par exemple `5100 — King / Wellington (14 → Université de Sherbrooke, …)`.
3. Copiez le numéro (`5100`) dans **Arrêts**, enregistrez, puis ajoutez
   l'arrêt dans l'onglet **Découverte**.

Le numéro est celui inscrit sur chaque panneau d'arrêt de la STS.

### Pour aller plus loin

Le champ **Arrêts** accepte plusieurs numéros séparés par des virgules, un
filtre de lignes après `@` et un nom après `:`.

| Saisie                 | Signification                                   |
| ---------------------- | ----------------------------------------------- |
| `5100`                 | toutes les lignes qui passent à l'arrêt 5100    |
| `552@7`                | seulement la ligne 7                            |
| `5100@1\|7`            | les lignes 1 et 7                               |
| `552@7:Bus du travail` | ligne 7, affiché sous le nom « Bus du travail » |

Avec un filtre de lignes, l'appareil ne montre que les perturbations de ces
lignes à cet arrêt.

## Ce que contient chaque appareil

- **Prochain passage**, **Passage 2**… : les minutes d'attente. 999 signifie
  qu'aucun passage n'est prévu dans l'horaire lu.
- **Ligne du prochain passage**… : le numéro de ligne (« 7 », « X800 »).
- **Prochains passages** : un résumé, par exemple `1 ~3 min · 7 ~11 min`.
  Une attente de plus de 2 heures se lit en heures (« ~7 h »), à partir de
  48 heures en jours (« ~3 j »).
- **Perturbations** : « Normal », « Perturbé » (arrêt non desservi, service
  réduit, retards importants) ou « Avis » (détour, arrêt déplacé, autre avis).
- **Message de perturbation** : le texte de la STS, vide quand tout est
  normal.

Quand le flux des perturbations ne peut pas être lu pendant 15 minutes, ou
qu'il est illisible, sans date ou n'a pas bougé depuis plus de 24 heures,
**Perturbations** affiche « Inconnu » et le message est vidé, plutôt que
d'afficher « Normal » sans le savoir ; la page de configuration le dit aussi.
Un flux manqué une fois laisse la dernière valeur pendant ces 15 minutes. Les
passages continuent d'être lus.

Quand l'horaire ne peut pas être lu trois fois de suite (4 à 6 minutes),
l'arrêt affiche 999, aucune ligne et « Horaire indisponible », et la page de
configuration dit pourquoi, jusqu'à la prochaine bonne lecture. Au-delà de 5
minutes, « Passage imminent » n'annonce pas en retard les seuils franchis
entre-temps. Un horaire vide est vérifié en redemandant à Transitous les
passages de midi le jour de service suivant : s'il y en a, c'est la nuit (ou
le week-end d'une ligne de semaine) et l'arrêt affiche « aucun passage » ;
vide aussi, les passages sont inconnus, pas « aucun passage ».

Quand Transitous ne connaît pas un des quais de l'arrêt, le résumé finit par
« (liste incomplète) » : les passages des autres quais sont justes, il peut en
manquer.

## Scènes

**Déclencheur :** **Passage imminent** : un passage a lieu dans moins de 1, 2,
3, 5, 10 ou 15 minutes. Exemple : « quand le 7 est à 5 minutes, allumer la
lampe de l'entrée ».

**Action :** **Lire les prochains passages** : par exemple, un message chaque
matin « Ton 7 passe dans {{minutes}} minutes ». `count` vaut 0 seulement quand
aucun passage n'est prévu. Quand les passages sont inconnus (arrêt supprimé,
horaire indisponible), l'action échoue et ne donne aucune valeur : `count` est
**vide**, et la condition « `count` = 0 » est fausse.

Pour réagir à une perturbation, utilisez une condition sur la valeur
**Perturbations** de l'appareil.

## Dépannage

| Message ou symptôme                                    | Que faire                                                                                                                                                    |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| « indiquez l'adresse de votre maison »                 | _Paramètres → Maisons_ : placez la maison sur la carte, puis enregistrez à nouveau la configuration de l'intégration.                                        |
| « Gladys n'a pas partagé la position de votre maison » | Réinstallez l'intégration et acceptez l'accès à la position, ou tapez des numéros d'arrêt.                                                                   |
| Rien dans l'onglet Découverte                          | Lisez le message de la page de configuration : il dit ce qui manque.                                                                                         |
| « L'arrêt … n'est pas dans la liste des arrêts »       | Vérifiez le numéro sur le panneau. Un arrêt tout nouveau arrive avec la prochaine version de l'intégration.                                                  |
| Un arrêt reste à 999                                   | Aucun passage prévu (la nuit), un filtre de ligne qui ne correspond à aucune ligne de l'arrêt, ou « Horaire indisponible » : lisez la page de configuration. |
| Perturbations affiche « Inconnu »                      | Le flux de la STS ne répond pas ou est figé : la page de configuration et les journaux le disent. Les passages restent à jour.                               |

## Débit et limites

- Horaires (Transitous) : une requête par arrêt et par intervalle de
  rafraîchissement, au plus toutes les 2 minutes par arrêt (une action de
  scène « Lire les prochains passages » lit en plus au moment où elle
  s'exécute).
- Perturbations (STS) : une seule requête pour tous les arrêts, au plus toutes
  les 5 minutes, et une réponse « inchangé » ne retélécharge rien.
- Si un serveur refuse (trop de requêtes, panne), l'intégration attend avant
  de redemander : au moins ce que le serveur demande, d'abord 1 minute, puis
  le double à chaque refus, 6 heures au plus. Un arrêt en panne chez
  Transitous ne met pas les autres en pause.

## Vie privée, données et licences

- La position de la maison ne sert qu'à chercher les arrêts proches, dans la
  liste des arrêts livrée avec l'intégration : elle n'est envoyée nulle part.
- Liste des arrêts et avis de perturbation : données ouvertes de la Société de
  transport de Sherbrooke, jeu « Transport en commun » de
  [Données Québec](https://www.donneesquebec.ca/recherche/dataset/transport-sts),
  licence [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.fr).
  La liste des arrêts est dérivée du GTFS (seuls le numéro, le nom et la
  position des arrêts sont gardés).
- Passages : [Transitous](https://transitous.org/sources/), un service
  communautaire gratuit, à partir des horaires de la STS.
- Pas de logo de la STS : la STS ne publie pas de logo pour l'usage de tiers
  (voir `TODO.md`).
- Code de l'intégration : licence Apache 2.0.
