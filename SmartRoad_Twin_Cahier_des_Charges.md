# SmartRoad Twin

## Cahier des charges technique et fonctionnel

**Version :** 1.0\
**Type :** Projet académique -- Digital Twin, Intelligence Artificielle,
IoT et simulation\
**Contexte :** Candidature au programme International Cooperation on
Digital-Twin Projects (IC DT-P), ISIMS -- 2026/2027

------------------------------------------------------------------------

## 1. Présentation du projet

### 1.1. Vision

**SmartRoad Twin** est une plateforme de surveillance et d'aide à la
décision pour les infrastructures routières. Elle construit une
représentation numérique d'un segment de route et la met à jour à partir
de données d'inspection, de détections par vision artificielle et de
mesures de capteurs IoT réels ou simulés.

La plateforme doit permettre de visualiser l'état d'une route, localiser
les défauts, suivre leur évolution et simuler des scénarios de
maintenance.

Le projet doit être conçu comme un véritable **Digital Twin**, et non
comme un simple tableau de bord 3D : le modèle numérique est relié à des
données physiques ou simulées, conserve un historique et reflète les
changements de l'infrastructure observée.

### 1.2. Problématique

Les inspections routières sont souvent périodiques et les informations
sur les défauts peuvent être dispersées. Il devient alors difficile de
suivre leur évolution, de prioriser les interventions et d'évaluer
l'effet d'une opération de maintenance.

SmartRoad Twin propose une solution intégrée qui centralise les
observations, les données des capteurs et les analyses IA dans un jumeau
numérique géolocalisé.

### 1.3. Objectifs

-   Détecter automatiquement certains défauts routiers à partir
    d'images.
-   Géolocaliser les observations sur un segment routier.
-   Construire une représentation numérique 2D/3D de la route.
-   Recevoir et visualiser des données IoT en temps réel ou en
    simulation.
-   Suivre l'évolution de l'état de la route dans le temps.
-   Estimer la priorité de maintenance à partir de règles explicables.
-   Simuler des interventions et comparer différents scénarios.
-   Fournir une interface claire pour les opérateurs et les décideurs.

------------------------------------------------------------------------

## 2. Périmètre fonctionnel

### 2.1. Fonctionnalités principales

  -----------------------------------------------------------------------
  Module                              Fonctionnalités attendues
  ----------------------------------- -----------------------------------
  Gestion des routes                  Créer des routes, segments, voies
                                      et zones d'inspection

  Inspection visuelle                 Importer des images ou vidéos et
                                      lancer l'analyse IA

  Détection IA                        Identifier les fissures,
                                      nids-de-poule et autres classes
                                      prises en charge par le modèle

  Géolocalisation                     Associer chaque observation à une
                                      position GPS ou à une position
                                      simulée

  Digital Twin                        Afficher le segment routier et ses
                                      défauts sur une carte et dans une
                                      scène 3D

  IoT                                 Recevoir ou simuler des mesures de
                                      vibration, température, humidité et
                                      trafic

  Historique                          Conserver les inspections, mesures,
                                      défauts et interventions

  Analyse                             Calculer des indicateurs d'état et
                                      une priorité de maintenance
                                      explicable

  Simulation                          Simuler l'évolution d'un défaut et
                                      l'effet d'une intervention

  Tableau de bord                     Présenter les indicateurs, alertes,
                                      cartes, graphiques et rapports
  -----------------------------------------------------------------------

### 2.2. Utilisateurs

-   **Administrateur :** gère les utilisateurs, les routes et les
    paramètres.
-   **Opérateur d'inspection :** importe des images, lance les
    inspections et vérifie les résultats.
-   **Gestionnaire d'infrastructure :** consulte l'état des routes, les
    alertes et les priorités.
-   **Visiteur / démonstrateur :** consulte les données de démonstration
    avec des droits limités.

### 2.3. Hors périmètre de la première version

-   Contrôle direct de véhicules ou d'équipements routiers.
-   Prédiction certifiée de durée de vie des chaussées.
-   Remplacement d'une expertise d'ingénieur ou d'une inspection
    réglementaire.
-   Déploiement national à grande échelle.
-   Garantie de précision sur des images prises dans toutes les
    conditions météo.

Les résultats IA et les simulations sont des aides à la décision. Ils
doivent être présentés avec leurs limites et ne doivent pas être
considérés comme des diagnostics officiels.

------------------------------------------------------------------------

## 3. Parcours principal

1.  L'utilisateur sélectionne une route et un segment.
2.  Il importe une image/vidéo d'inspection ou active le jeu de données
    de démonstration.
3.  Le service de vision détecte les défauts et retourne les classes,
    scores de confiance et zones détectées.
4.  L'utilisateur vérifie ou corrige les résultats.
5.  Les observations validées sont associées à une position GPS ou à une
    position simulée sur le segment.
6.  Le jumeau numérique actualise la représentation de la route.
7.  Les mesures IoT sont reçues ou simulées et affichées avec leur
    horodatage.
8.  Le moteur d'analyse met à jour les indicateurs et les alertes.
9.  Le gestionnaire consulte l'historique et simule une opération de
    maintenance.
10. La plateforme compare l'état avant/après simulation et génère un
    rapport.

------------------------------------------------------------------------

## 4. Architecture technique cible

### 4.1. Architecture logique

``` text
                    UTILISATEURS
                         |
              Angular Web Application
                         |
                 Spring Boot API
                         |
        +----------------+----------------+
        |                |                |
   Inspection API    Digital Twin     IoT Service
        |              Service            |
   FastAPI / AI       PostgreSQL       MQTT Broker
        |             + PostGIS            |
   OpenCV / YOLO          |          IoT Simulator
        |                 |                |
        +-----------------+----------------+
                         |
               Analytics / Simulation
                         |
                3D Viewer / Map Viewer
```

### 4.2. Technologies recommandées

  -----------------------------------------------------------------------
  Couche                  Technologie proposée    Rôle
  ----------------------- ----------------------- -----------------------
  Frontend                Angular                 Interface web, cartes,
                                                  tableaux de bord

  Backend principal       Java + Spring Boot      API, authentification,
                                                  logique métier

  Service IA              Python + FastAPI        Analyse d'images et
                                                  inférence

  Vision artificielle     OpenCV + modèle YOLO    Prétraitement et
                                                  détection des défauts

  Base de données         PostgreSQL + PostGIS    Données métier et
                                                  données géospatiales

  Temps réel              MQTT (Mosquitto) +      Transport et diffusion
                          WebSocket               des mesures

  Carte                   Leaflet ou MapLibre     Visualisation
                                                  géographique

  3D                      Three.js                Représentation 3D de la
                                                  route

  Graphiques              Apache ECharts ou       Séries temporelles et
                          Chart.js                indicateurs

  Conteneurisation        Docker Compose          Lancement reproductible
                                                  des services

  Tests                   JUnit, pytest, tests    Vérification de la
                          Angular                 qualité
  -----------------------------------------------------------------------

**Choix de réalisation :** privilégier une architecture modulaire et un
déploiement local avec Docker Compose. Les technologies peuvent être
remplacées si un partenaire du programme dispose d'une plateforme ou
d'outils imposés.

### 4.3. Organisation des services

-   `frontend/` : application Angular.
-   `backend/` : API Spring Boot et logique métier.
-   `ai-service/` : service FastAPI, modèle de détection et traitement
    d'images.
-   `iot-simulator/` : génération de mesures et publication MQTT.
-   `digital-twin/` : composants de visualisation 3D et synchronisation
    des états.
-   `infra/` : Docker Compose, configuration et scripts.
-   `docs/` : architecture, décisions techniques, guide utilisateur et
    rapports.

Les services doivent communiquer par des API documentées. Les contrats
d'API doivent être versionnés et décrits avec OpenAPI lorsque c'est
pertinent.

------------------------------------------------------------------------

## 5. Module d'intelligence artificielle et vision

### 5.1. Objectif

Analyser les images routières afin de localiser et classifier les
défauts visibles.

### 5.2. Défauts ciblés

Le premier prototype doit se limiter aux classes réellement disponibles
dans le modèle et le jeu de données choisis. Un jeu de données de
référence possible est **RDD2022**, qui comprend notamment :

-   `D00` : fissure longitudinale.
-   `D10` : fissure transversale.
-   `D20` : fissuration de type faïençage.
-   `D40` : nid-de-poule.

Ne pas annoncer la détection automatique de l'affaissement ou de
l'orniérage si le modèle utilisé n'a pas été entraîné et évalué pour ces
classes.

### 5.3. Pipeline

1.  Vérifier le format, la taille et la qualité du fichier.
2.  Extraire les images d'une vidéo à une fréquence configurable.
3.  Redimensionner et préparer les images.
4.  Exécuter le modèle de détection.
5.  Retourner la classe, le score de confiance et la boîte englobante.
6.  Appliquer un seuil de confiance configurable.
7.  Permettre à l'opérateur de confirmer, corriger ou rejeter une
    détection.
8.  Enregistrer le résultat validé avec la date, la source et la
    localisation disponible.

### 5.4. Résultat d'une détection

Chaque détection doit contenir au minimum :

-   identifiant ;
-   identifiant de l'inspection ;
-   classe du défaut ;
-   score de confiance ;
-   coordonnées de la boîte dans l'image ;
-   chemin ou référence de l'image ;
-   position GPS si disponible ;
-   date et heure ;
-   statut de validation humaine.

### 5.5. Évaluation

Évaluer le modèle sur un jeu de test séparé, sans fuite entre les images
d'entraînement et de test. Rapporter au minimum la précision, le rappel,
le mAP et les limites observées. Ne pas présenter une valeur de
performance non mesurée.

------------------------------------------------------------------------

## 6. Digital Twin : modèle numérique de la route

### 6.1. Modèle de données physique-numérique

Le jumeau numérique doit représenter :

-   une route ;
-   des segments routiers ;
-   les voies si les données le permettent ;
-   les inspections ;
-   les défauts détectés et validés ;
-   les capteurs ;
-   les mesures horodatées ;
-   les interventions de maintenance.

Chaque objet numérique doit posséder un identifiant stable et des
relations avec les données sources.

### 6.2. Visualisation 2D et 3D

**Vue 2D :** - carte avec tracé de la route ; - marqueurs des défauts
; - filtres par classe, gravité, date et statut ; - sélection d'un
segment pour afficher ses informations.

**Vue 3D :** - modèle simplifié de la chaussée ; - représentation des
défauts à leur position relative ; - couleurs ou symboles pour
distinguer les catégories ; - sélection d'un défaut pour afficher ses
détails ; - mise à jour de la scène lorsque de nouvelles observations
sont validées.

La scène 3D peut commencer par une géométrie procédurale simple. Une
modélisation photogrammétrique ou un scan 3D avancé est une évolution,
pas une exigence du MVP.

### 6.3. Synchronisation

Lorsqu'une inspection ou une mesure est enregistrée, le système doit
mettre à jour les données du segment concerné. La scène 3D et la carte
doivent lire le même état métier depuis le backend afin d'éviter des
représentations contradictoires.

------------------------------------------------------------------------

## 7. Module IoT et temps réel

### 7.1. Prototype sans matériel obligatoire

La première version doit fonctionner sans capteurs physiques. Un
simulateur publiera des mesures synthétiques via MQTT.

### 7.2. Types de mesures

-   vibration ;
-   température ;
-   humidité ;
-   volume ou densité de trafic, si simulé ;
-   état de connexion du capteur.

Ces mesures sont des exemples de télémétrie. Elles ne permettent pas, à
elles seules, de conclure à l'existence d'un défaut structurel.

### 7.3. Format de message indicatif

``` json
{
  "sensorId": "SENSOR-001",
  "roadSegmentId": "SEG-001",
  "timestamp": "2026-10-01T10:15:00Z",
  "measurements": {
    "vibration": 0.42,
    "temperature": 31.5,
    "humidity": 48.0,
    "trafficLevel": 0.67
  }
}
```

Les unités, plages valides et fréquences d'émission doivent être
documentées. Les messages invalides ou trop anciens doivent être rejetés
ou signalés.

### 7.4. Temps réel

-   réception MQTT ;
-   validation du message ;
-   stockage de la mesure ;
-   diffusion vers le frontend par WebSocket ;
-   affichage de la dernière mesure et de son horodatage ;
-   indicateur de connexion et détection des données obsolètes.

------------------------------------------------------------------------

## 8. Analyse, état de la route et simulation

### 8.1. Indicateur d'état

Créer un indicateur synthétique d'état du segment à partir de règles
documentées : nombre de défauts validés, catégories, dimensions estimées
lorsque disponibles, ancienneté des observations et mesures pertinentes.

La formule doit être configurable, expliquée à l'utilisateur et
présentée comme un indicateur expérimental, pas comme un indice
réglementaire.

### 8.2. Priorité de maintenance

Le système peut classer les segments selon une règle transparente
prenant en compte :

-   type de défaut ;
-   niveau de gravité estimé ;
-   confiance de détection ;
-   proximité d'autres défauts ;
-   date de la dernière inspection ;
-   facteurs de contexte disponibles.

Chaque priorité doit être accompagnée d'une explication lisible. Une
détection IA de faible confiance ne doit pas déclencher automatiquement
une recommandation critique.

### 8.3. Simulation de maintenance

L'utilisateur peut sélectionner une intervention fictive, par exemple
: - réparation d'un nid-de-poule ; - traitement d'une fissure ; -
inspection complémentaire.

La simulation doit modifier un **état simulé**, sans effacer les
observations historiques. Elle permet de comparer les indicateurs avant
et après intervention et d'estimer des coûts uniquement si des
hypothèses documentées sont fournies.

### 8.4. Évolution dans le temps

Le prototype peut utiliser des scénarios déterministes ou des règles
simples pour illustrer l'évolution d'un défaut. Toute projection doit
être clairement identifiée comme simulée. Une prédiction scientifique de
dégradation nécessitera des données longitudinales réelles et une
validation dédiée.

------------------------------------------------------------------------

## 9. Modèle de données initial

Entités principales recommandées :

  Entité              Informations principales
  ------------------- ------------------------------------------------------
  User                identité, email, rôle, mot de passe haché
  Road                nom, description, zone géographique
  RoadSegment         route, géométrie PostGIS, longueur, métadonnées
  Inspection          segment, date, opérateur, source, statut
  Media               inspection, type, chemin, métadonnées
  Defect              inspection, classe, confiance, géométrie, validation
  Sensor              segment, type, unité, statut
  SensorMeasurement   capteur, horodatage, valeurs
  MaintenanceAction   segment, type, date, statut, coût estimé
  Simulation          scénario, paramètres, résultats, date
  AuditLog            utilisateur, action, ressource, horodatage

Prévoir des index géospatiaux et temporels. Les fichiers médias doivent
être stockés dans un stockage de fichiers, tandis que la base conserve
leurs références et métadonnées.

------------------------------------------------------------------------

## 10. API principales

Exemples de routes REST à adapter pendant la conception :

  Méthode   Endpoint                           Description
  --------- ---------------------------------- --------------------------
  `POST`    `/api/roads`                       Créer une route
  `GET`     `/api/roads`                       Lister les routes
  `GET`     `/api/roads/{id}/segments`         Lister les segments
  `POST`    `/api/inspections`                 Créer une inspection
  `POST`    `/api/inspections/{id}/media`      Ajouter un média
  `POST`    `/api/ai/detect`                   Lancer une détection
  `GET`     `/api/segments/{id}/twin`          Obtenir l'état du jumeau
  `GET`     `/api/segments/{id}/history`       Consulter l'historique
  `GET`     `/api/sensors/{id}/measurements`   Consulter les mesures
  `POST`    `/api/simulations`                 Lancer un scénario
  `GET`     `/api/dashboard/summary`           Obtenir les indicateurs

Les API doivent gérer les erreurs, la pagination, la validation des
entrées et les autorisations. Documenter les schémas de requête et de
réponse.

------------------------------------------------------------------------

## 11. Interface utilisateur

### 11.1. Pages attendues

1.  **Connexion :** authentification et gestion de session.
2.  **Dashboard :** état global, statistiques, alertes et dernières
    inspections.
3.  **Routes :** liste et recherche des routes et segments.
4.  **Digital Twin :** carte 2D et scène 3D synchronisées.
5.  **Inspection :** import d'images/vidéos et lancement de l'analyse.
6.  **Résultats IA :** détections, scores et validation humaine.
7.  **IoT :** état des capteurs et graphiques des mesures.
8.  **Simulation :** choix d'un scénario et comparaison avant/après.
9.  **Rapports :** génération d'un rapport PDF ou export CSV.
10. **Administration :** utilisateurs, rôles et paramètres.

### 11.2. Exigences UX

-   Interface responsive et cohérente.
-   États de chargement, erreurs et absence de données.
-   Légendes explicites pour les couleurs et symboles.
-   Distinction visuelle entre données réelles, simulées et estimées.
-   Affichage des dates, unités et scores de confiance.
-   Navigation simple depuis une route vers ses inspections et défauts.

------------------------------------------------------------------------

## 12. Sécurité, qualité et traçabilité

-   Authentification sécurisée et mots de passe hachés.
-   Autorisations par rôle côté backend.
-   Validation des fichiers importés : taille, extension et type réel.
-   Limitation de taille et de fréquence des requêtes d'analyse.
-   Protection des API et configuration CORS restrictive.
-   Secrets et clés dans des variables d'environnement, jamais dans Git.
-   Journalisation des actions importantes et des validations humaines.
-   Sauvegarde de la base et des médias.
-   Conservation de l'origine des données et des versions du modèle IA.
-   Ne pas exposer publiquement des données GPS ou médias sensibles sans
    autorisation.
-   Utiliser uniquement des images et jeux de données dont la licence
    autorise l'usage prévu.

------------------------------------------------------------------------

## 13. Exigences non fonctionnelles

  -----------------------------------------------------------------------
  Domaine                             Exigence
  ----------------------------------- -----------------------------------
  Maintenabilité                      Architecture modulaire, code
                                      documenté et conventions cohérentes

  Fiabilité                           Gestion des erreurs et reprise
                                      après indisponibilité d'un service

  Performance                         Traitement asynchrone des vidéos et
                                      tâches IA longues

  Extensibilité                       Possibilité d'ajouter des classes
                                      de défauts et types de capteurs

  Portabilité                         Lancement local reproductible avec
                                      Docker Compose

  Accessibilité                       Contrastes suffisants, libellés et
                                      navigation claire

  Traçabilité                         Historique des inspections,
                                      mesures, modifications et
                                      simulations

  Interopérabilité                    API documentées et formats
                                      géospatiaux standards lorsque
                                      possible
  -----------------------------------------------------------------------

Les objectifs de performance doivent être mesurés sur le matériel
réellement utilisé et documentés dans le rapport de test.

------------------------------------------------------------------------

## 14. Plan de réalisation par phases

### Phase 1 --- Cadrage et données

-   Définir un scénario de démonstration et un segment routier fictif ou
    documenté.
-   Sélectionner les données d'images et vérifier leurs licences.
-   Définir les classes IA, le schéma de données et les contrats API.
-   Produire les diagrammes d'architecture et le backlog.

**Livrable :** spécifications validées, jeu de données identifié et
architecture initiale.

### Phase 2 --- Backend et gestion des routes

-   Mettre en place Spring Boot et PostgreSQL/PostGIS.
-   Créer les entités, migrations et API.
-   Ajouter l'authentification et les rôles.
-   Enregistrer routes, segments et inspections.

**Livrable :** API fonctionnelle et données persistées.

### Phase 3 --- Vision artificielle

-   Développer le service FastAPI.
-   Intégrer OpenCV et un modèle YOLO adapté.
-   Implémenter l'import d'images et le pipeline de détection.
-   Ajouter la validation humaine et l'évaluation du modèle.

**Livrable :** démonstration de détection avec résultats mesurés.

### Phase 4 --- Digital Twin 2D/3D

-   Ajouter la carte et les géométries PostGIS.
-   Construire la scène Three.js.
-   Positionner les défauts validés.
-   Synchroniser l'affichage avec les données backend.

**Livrable :** jumeau numérique navigable et synchronisé.

### Phase 5 --- IoT et temps réel

-   Déployer Mosquitto.
-   Développer le simulateur de capteurs.
-   Enregistrer les mesures et diffuser les mises à jour.
-   Afficher les courbes et l'état de connexion.

**Livrable :** flux IoT simulé visible dans la plateforme.

### Phase 6 --- Analyse et simulation

-   Définir l'indicateur d'état et les règles de priorité.
-   Ajouter l'historique des observations.
-   Développer les scénarios de maintenance.
-   Comparer l'état initial et l'état simulé.

**Livrable :** module d'aide à la décision explicable.

### Phase 7 --- Qualité et présentation

-   Tests unitaires, intégration et parcours utilisateur.
-   Dockerisation et documentation d'installation.
-   Préparer les données de démonstration.
-   Enregistrer une vidéo et publier un dépôt GitHub propre.

**Livrable :** prototype reproductible, documentation et démonstration.

------------------------------------------------------------------------

## 15. Priorités MVP et extensions

### MVP obligatoire

Le MVP doit démontrer une boucle complète :

1.  sélectionner un segment routier ;
2.  importer une image ;
3.  détecter au moins une catégorie de défaut prise en charge ;
4.  vérifier et valider la détection ;
5.  afficher le défaut sur la carte et dans la scène 3D ;
6.  recevoir des mesures IoT simulées ;
7.  mettre à jour les indicateurs du jumeau ;
8.  simuler une intervention et conserver l'historique.

### Extensions possibles

-   Connexion à de vrais capteurs ESP32 ou Raspberry Pi.
-   Acquisition vidéo depuis un véhicule ou un smartphone.
-   Modèle de segmentation pour estimer plus précisément la surface des
    défauts.
-   Nuage de points ou modèle 3D issu de photogrammétrie.
-   Prévision de dégradation basée sur des historiques réels.
-   Intégration de données météo et trafic externes.
-   Export vers des outils SIG ou plateformes partenaires.

Les extensions ne doivent être commencées qu'après validation du MVP.

------------------------------------------------------------------------

## 16. Tests et critères d'acceptation

  -----------------------------------------------------------------------
  ID                                  Critère d'acceptation
  ----------------------------------- -----------------------------------
  AC-01                               Un utilisateur autorisé peut créer
                                      une route et ses segments

  AC-02                               Une inspection peut recevoir une
                                      image valide

  AC-03                               Le service IA retourne une classe,
                                      une confiance et une zone détectée

  AC-04                               L'opérateur peut confirmer ou
                                      rejeter une détection

  AC-05                               Une détection validée apparaît sur
                                      la carte et dans la vue 3D

  AC-06                               Le simulateur publie des mesures
                                      horodatées via MQTT

  AC-07                               Les mesures reçues sont
                                      enregistrées et affichées

  AC-08                               L'historique d'un segment reste
                                      consultable après une nouvelle
                                      inspection

  AC-09                               Une simulation de maintenance crée
                                      un état simulé sans supprimer
                                      l'historique réel

  AC-10                               Le projet peut être lancé à partir
                                      de la documentation avec Docker
                                      Compose
  -----------------------------------------------------------------------

Les tests IA doivent aussi documenter le jeu de test, les métriques, les
erreurs typiques et les limites du modèle.

------------------------------------------------------------------------

## 17. Démonstration recommandée pour le comité de sélection

Préparer une démonstration courte de 3 à 5 minutes :

1.  Présenter une route et son jumeau numérique.
2.  Importer une image routière contenant un défaut.
3.  Montrer la détection IA et son score de confiance.
4.  Valider la détection et afficher sa position dans les vues 2D et 3D.
5.  Montrer l'arrivée de mesures IoT simulées.
6.  Afficher l'évolution de l'indicateur du segment.
7.  Lancer une simulation de réparation.
8.  Comparer l'état avant/après et consulter l'historique.

La vidéo doit montrer une application réellement fonctionnelle.
Identifier clairement les éléments simulés et les éléments issus de
données réelles.

------------------------------------------------------------------------

## 18. Livrables finaux

-   Code source organisé en dépôt GitHub.
-   Application web Angular.
-   API Spring Boot documentée.
-   Service IA FastAPI et modèle utilisé avec sa licence.
-   Simulateur IoT et configuration MQTT.
-   Jumeau numérique 2D/3D.
-   Base de données et scripts de migration/initialisation.
-   Tests automatisés et résultats d'évaluation IA.
-   Documentation d'installation et guide utilisateur.
-   Diagrammes d'architecture et modèle de données.
-   Vidéo de démonstration de 3 à 5 minutes.
-   Rapport présentant les résultats, limites et perspectives.

------------------------------------------------------------------------

## 19. Consignes pour l'implémentation

Le développement doit suivre les principes suivants :

1.  Commencer par le MVP et éviter de construire toutes les extensions
    simultanément.
2.  Ne pas utiliser de données ou de résultats inventés comme s'ils
    étaient réels.
3.  Séparer strictement les données réelles, simulées et estimées.
4.  Garder l'historique des observations : une réparation simulée ne
    supprime jamais une observation réelle.
5.  Documenter les choix techniques et les limites des modèles.
6.  Fournir des données de démonstration reproductibles.
7.  Écrire des tests pour les fonctionnalités critiques.
8.  Ne pas ajouter de dépendance payante ou de clé API obligatoire pour
    exécuter la démonstration de base.
9.  Utiliser des variables d'environnement et fournir un fichier
    `.env.example` sans secret.
10. Mettre à jour la documentation à chaque changement important.

### Résultat attendu

À la fin du projet, SmartRoad Twin doit être un prototype fonctionnel
qui démontre clairement le lien entre une infrastructure routière, ses
données d'inspection, ses capteurs, son modèle numérique et les
décisions de maintenance. La valeur principale du projet réside dans
cette synchronisation et dans la traçabilité des données, pas uniquement
dans la visualisation 3D.
