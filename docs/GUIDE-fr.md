# 'ziq

Bibliotheque audio personnelle : tu colles un lien YouTube (une video ou une playlist entiere),
le serveur recupere la piste audio telle que YouTube la sert, ou en MP3, la range dans une bibliotheque,
et le front la joue en streaming depuis ton serveur.

Meme stack que calendrier-partage : Express en CommonJS, front vanilla sans etape de build,
@libsql/client pour SQLite, PWA (Progressive Web App, une page web installable comme une application).

La documentation est ecrite en ASCII, sans accents, par choix : elle reste lisible dans n'importe quel
terminal ou editeur. L'interface, elle, est en francais accentue.

## Prerequis

1. Node.js 20.12 ou plus (`node -v`). Le script de demarrage utilise `--env-file-if-exists`,
   une option qui n'existe pas avant cette version.
2. yt-dlp : l'outil qui parle a YouTube. Telecharge `yt-dlp.exe` depuis le depot officiel
   (github.com/yt-dlp/yt-dlp/releases) et mets le dans un dossier de ton PATH, ou renseigne `YTDLP_PATH`.
3. ffmpeg : l'outil qui range le flux dans son fichier, ou le convertit en MP3. Sous Windows : `winget install Gyan.FFmpeg`,
   ou l'archive de gyan.dev decompressee dans un dossier, puis renseigne `FFMPEG_LOCATION` avec ce dossier.

Sans ffmpeg, yt-dlp sait telecharger mais pas convertir : le panneau Ajouter te previent si un des deux manque.

## Installation

```
npm install
copy .env.example .env
npm start
```

Puis ouvre http://localhost:3100

## Configuration

Tout est optionnel, les valeurs par defaut suffisent en local.

| Variable | Role |
| --- | --- |
| `PORT` | port du serveur, 3100 par defaut |
| `ZIQ_HOST` | interface d'ecoute, `127.0.0.1` par defaut. `0.0.0.0` ouvre sur le reseau local et exige alors `ZIQ_PASSWORD` |
| `ZIQ_PASSWORD` | si renseigne, une page de mot de passe protege l'application |
| `YTDLP_PATH` | chemin complet vers yt-dlp.exe. A defaut, le serveur prend `yt-dlp.exe` pose a cote de `server.js`, puis celui du PATH, et affiche au demarrage celui qu'il a retenu |
| `ZIQ_COOKIES_BROWSER` | navigateur dont yt-dlp lit les cookies (`firefox`, `chrome`, `edge`), pour les videos qui exigent une session. Firefox est le plus fiable sous Windows, Chrome y chiffre ses cookies |
| `FFMPEG_LOCATION` | dossier contenant ffmpeg.exe et ffprobe.exe |
| `ZIQ_AUDIO_DIR` | ou stocker les fichiers audio, `data/audio` par defaut |
| `ZIQ_DB_FILE` | fichier de base, `data/local.db` par defaut, surtout utile aux tests |
| `SPOTIFY_CLIENT_ID` | identifiant d'application Spotify, pour l'import de playlists |
| `SPOTIFY_CLIENT_SECRET` | secret associe |
| `TURSO_DATABASE_URL` | base distante pour les metadonnees, les fichiers audio restent locaux |

## Utilisation

0. A l'arrivee, tu dis qui tu es, Lucas ou Marie-Lou, comme sur le calendrier partage. Le choix vit
   dans la session cote serveur, et les parametres permettent d'en changer si tu t'es trompe.
   Tout est personnel : bibliotheque, playlists, coups de coeur, podcasts. Aucun des deux ne voit
   ce que l'autre a telecharge.
   Quand les deux detiennent la meme video, il n'y a qu'un fichier sur le disque pour deux fiches,
   et ce fichier ne part que lorsque plus personne ne le designe. Si l'un demande une video que
   l'autre a deja, elle est reprise du disque sans second passage par YouTube.
1. Bouton Ajouter, colle un lien, choisis une destination, valide. Le format ne se choisit plus ici :
   il se regle une fois dans les parametres et vaut pour tous les telechargements suivants, le
   formulaire rappelant lequel est actif. Deux choix :
   Source par defaut, qui copie le flux d'origine sans le reencoder, environ 3,8 Mo pour 4 minutes ;
   MP3 a 245 kbit/s, environ 7 Mo pour 4 minutes, pour un appareil qui ne lit pas l'AAC, au prix d'une
   seconde compression. Le WAV a ete retire : ce n'etait que le meme flux decompresse, dix fois plus lourd
   et pas meilleur. `npm run wav-vers-source` convertit ceux qui restent, en retelechargeant le flux
   d'origine plutot qu'en reencodant le WAV (`-- --apercu` pour voir avant).
   La destination decide ou va tout ce que le lien ramene, un titre comme les cinquante d'une playlist :
   Titres uniquement, Coups de coeur, Podcasts, une playlist existante, ou une nouvelle playlist dont
   tu donnes le nom. Elle est creee avant le premier telechargement, donc une tache interrompue laisse
   quand meme la liste qu'elle remplissait. Les pistes restent dans la bibliotheque dans tous les cas.
   Quand le lien designe une playlist ou un album, le formulaire se prerempli tout seul : la destination
   passe sur Nouvelle playlist avec le nom de la liste d'origine, ou selectionne ta playlist si tu en as
   deja une qui porte ce nom. Il ne touche a rien si tu as deja choisi une destination a la main.
   A noter : Podcasts est un type, pas une appartenance. Une piste envoyee la quitte donc Titres,
   qui ne liste que les morceaux, alors que Coups de coeur et les playlists s'ajoutent sans rien retirer.
2. Un lien qui designe une video donne cette video, meme si il traine un `&list=...` derriere :
   un lien copie depuis une radio ou une file de lecture pointe une chanson, pas la file entiere.
   Pour recuperer une playlist complete, utilise le lien de la playlist, du type `/playlist?list=...`.
   Seuls les liens de video (`/watch`, `/shorts/`, `/live/`, `/embed/`, `youtu.be/...`) et de playlist sont
   acceptes : un lien de chaine, de recherche ou de fil d'abonnements est refuse. Toute liste, quelle que soit
   sa source, est coupee a 1000 titres, et la fiche de tache le signale.
3. Le meme champ accepte une playlist ou un album Spotify ou Deezer. Spotify et Deezer ne donnent jamais
   acces a leur audio, qui est protege chez eux : leur API ne sert que des metadonnees. L'import lit donc
   la liste des titres, puis cherche chaque titre sur YouTube (`ytsearch1`) et telecharge ce resultat.
   La version obtenue peut differer de l'originale. Deezer ne demande aucune cle, Spotify demande
   SPOTIFY_CLIENT_ID et SPOTIFY_CLIENT_SECRET, et ne sait lire que les listes publiques ou partagees
   par lien, pas celles generees par Spotify lui meme.
4. Le bouton engrenage ouvre les parametres : format par defaut, egalisation du volume, versions de yt-dlp
   et ffmpeg, et etat de la configuration Spotify. Quand une version plus recente de yt-dlp est publiee,
   un bouton la installe : c'est le remede habituel quand tous les telechargements se mettent a echouer.
5. Les telechargements passent un par un dans une file, avec une barre de progression par tache.
   Une playlist devient une collection : le selecteur en haut filtre la bibliotheque par collection.
6. La colonne de gauche organise la bibliotheque en sections : Titres, Coups de coeur, Podcasts,
   puis un seul groupe Playlists, qui reunit les listes que tu composes et celles venues des
   telechargements. Sur telephone elle devient une rangee de pastilles qui defile.
   Les trois points a droite d'une liste, toujours visibles, permettent de la renommer ou de la
   supprimer. Regle d'interface tenue partout : rien ne se revele au survol, qui n'existe pas au doigt,
   donc les trois points prennent la place du compteur sur les listes. Supprimer une
   liste ne supprime jamais les pistes, elles restent dans la bibliotheque.
   Une liste venue d'un telechargement qui porte le nom d'une playlist existante laisse la place a
   celle ci dans la colonne, pour ne pas apparaitre deux fois, et reparait si la playlist est supprimee.
   Le coeur de chaque ligne met la piste en coup de coeur. Une piste de plus de vingt minutes est classee
   en podcast a l'ajout, ce n'est qu'une estimation sur la duree : la barre de selection permet de la
   remettre en titres, ou de marquer un titre comme podcast.
   Le selecteur a cote de la recherche trie par titre, artiste, duree ou ajout recent, sans toucher a l'ordre
   manuel, qui revient tel quel. Pendant un tri, la poignee de deplacement est desactivee.
   Les trois points de chaque ligne proposent Lire ensuite, Ajouter a la file, Modifier le titre,
   Enregistrer le fichier et Supprimer. Une piste
   gardee hors ligne l'indique au debut de sa ligne d'informations.
7. Clic sur une piste pour la jouer. La file de lecture est alors figee a partir de la liste affichee :
   changer de section ensuite ne change pas ce qui suit. Le bouton File dans la barre de lecture
   l'ouvre : clic sur une ligne pour sauter dessus, croix pour la retirer, et un bouton pour vider.
   Depuis une selection, Lire ensuite insere juste apres la piste en cours et Ajouter a la file met
   a la fin. La file survit a un rechargement de la page.
   En lecture aleatoire, l'ordre est melange une fois puis parcouru, donc chaque piste passe une fois
   avant qu'aucune ne repasse, et Precedent revient bien sur ce qui vient d'etre joue.
8. La position de lecture est memorisee, mais seulement pour le contenu long, podcast ou piste de plus
   de dix minutes : reprendre une chanson en son milieu agace, reprendre un podcast depuis zero est
   pire. Elle est remise a zero quand la piste se termine.
9. Par defaut chaque ligne porte une poignee a trois traits : maintiens la et deplace pour changer
   l'ordre, a la souris comme au doigt. L'ordre envoye est celui des lignes affichees, et le serveur
   ne redistribue que les places que ces pistes occupaient deja : reordonner une section filtree ou
   un resultat de recherche ne deplace donc pas le reste de la bibliotheque.
   Dans une playlist, c'est l'ordre de la playlist qui change, ailleurs celui de la bibliotheque.
10. Le bouton Selectionner, a cote du compteur de pistes, remplace les poignees par des cases a cocher.
   Tu peux alors agir sur plusieurs pistes d'un coup : coup de coeur, ajout a une playlist, changement
   de type, mise hors ligne ou suppression. Maj plus clic etend la selection. Terminer repasse en
   mode reordonnancement.
11. La fleche vers le bas sur une ligne telecharge le fichier lui meme, la croix supprime la piste et son fichier.
12. Barre d'espace pour lecture/pause, Ctrl plus fleches pour changer de piste.
13. La recherche ignore les accents et tolere une faute de frappe : `francoise` trouve `Françoise`,
    et `fransoise` aussi. La tolerance ne s'applique qu'aux mots de quatre lettres ou plus, sinon une
    recherche courte correspondrait a tout. Un anti-rebond de 150 ms evite de reconstruire la liste
    a chaque touche.
14. Sur telephone : installe la page (Ajouter a l'ecran d'accueil), les boutons de l'ecran verrouille
   fonctionnent grace a l'API MediaSession, barre de progression comprise. La position est poussee
   chaque seconde, et un deplacement depuis cette barre arrive jusqu'au lecteur, de meme que les
   sauts de dix secondes et l'arret. Sur iPhone, les notifications web demandent iOS 16.4 et
   l'installation sur l'ecran d'accueil, et l'application installee a son propre espace de stockage,
   donc une session et une file d'attente distinctes de celles de Safari.

## Comment ca marche

```
public/            front vanilla, aucune dependance, aucun build
  index.html       structure : entete, liste, barre de lecture, boites de dialogue
  js/              scripts classiques charges dans l'ordre de index.html, une section par fichier,
                   qui partagent la meme portee globale : base, bibliotheque, ordre, selection,
                   playlists, lecteur, telechargements, parametres, demarrage
  style.css        theme sombre, variables CSS
  sw.js            service worker : cache la coquille de l'application, et l'audio garde hors ligne
                   index.html et sw.js portent __V__, remplace au demarrage par une empreinte de public/
lib/
  config.js        toutes les variables d'environnement, et leur validation au demarrage
  db.js            client libsql et migrations versionnees
  util.js          petites fonctions pures partagees
  ytdlp.js         appels a yt-dlp, processus en cours, fichiers partiels
  sources.js       lecture d'un lien YouTube, Spotify ou Deezer en liste d'entrees
server.js          file de taches, sessions et routes Express
data/local.db      metadonnees (SQLite) : pistes, coups de coeur, type, collections, playlists
data/thumbs/       pochettes rapatriees, pour ne plus dependre du serveur d'images de YouTube
data/audio/        fichiers audio, nommes <id de la video>.<format>
```

Le cycle d'un telechargement :

1. `POST /api/jobs` verifie que l'adresse designe une video ou une playlist YouTube, ou une liste Spotify ou Deezer, cree une tache en memoire, la met en file.
2. `yt-dlp -J` lit l'index. Un lien qui nomme une video est lu avec `--no-playlist` et donne une entree,
   un lien de playlist est lu avec `--flat-playlist` et donne la liste de ses entrees.
3. Pour chaque entree : `yt-dlp -J` pour les metadonnees (titre, artiste, duree, vignette),
   puis `yt-dlp --extract-audio --audio-format mp3` pour le fichier. La progression est lue sur la sortie standard.
4. La piste est inseree en base. Le seul controle de doublon est l'identifiant de la video : (videoId, format) par personne.
   Deux titres proches, un original et son remix par exemple, coexistent toujours :
   redemander le meme MP3 ne fait rien, demander le MP3 de la meme video marche quand meme.
5. Une entree en echec dans une playlist (video privee, supprimee, bloquee) n'arrete pas les autres.
   La fiche de tache liste ensuite les titres en echec avec leur raison, et propose de relancer
   uniquement ceux la. Les taches sont personnelles, comme la bibliotheque.
6. Le titre est nettoye a l'import : les mentions du type (Official Video), [Lyrics], (Clip officiel) ou HD
   partent, et un titre `Artiste - Titre` est coupe en deux quand l'artiste n'est connu que par le nom de
   la chaine. Remix, live ou remaster restent, ils distinguent deux versions. Le crayon de chaque ligne
   permet de corriger a la main, et montre la taille du fichier et le lien d'origine.

Les taches vivent en memoire, pas en base : ce sont des barres de progression, pas des donnees a conserver.
Un redemarrage du serveur les oublie, les pistes deja telechargees restent.

La lecture passe par `GET /api/stream/:id`, qui repond aux requetes Range (HTTP 206).
C'est ce qui rend le deplacement dans une piste instantane et ce qui permet au navigateur
de ne charger que le morceau de fichier dont il a besoin.

## API

| Methode | Route | Role |
| --- | --- | --- |
| GET | `/api/session` | mot de passe requis ou non |
| POST | `/api/login` | ouvre une session et pose le cookie de jeton |
| POST | `/api/logout` | ferme la session cote serveur |
| GET | `/api/users` | les personnes connues |
| POST | `/api/session/user` | dit qui utilise cette session `{ userId }`, vide pour rouvrir le choix |
| GET | `/api/health` | versions de yt-dlp et de ffmpeg, et derniere version publiee de yt-dlp |
| POST | `/api/ytdlp/update` | met yt-dlp a jour (`yt-dlp -U`), refuse pendant un telechargement |
| GET | `/api/source?url=` | nom de la playlist ou de l'album derriere un lien, avant telechargement |
| GET | `/api/tracks` | bibliotheque |
| GET | `/api/tracks/:id/file` | telecharge le fichier audio |
| GET | `/api/stream/:id` | lecture en streaming, requetes Range |
| GET | `/api/jobs` | taches en cours et recentes |
| POST | `/api/jobs` | nouvelle tache `{ url, format, destination }`, lien YouTube, Spotify ou Deezer |
| POST | `/api/jobs/:id/cancel` | annule une tache et retire sa fiche |
| POST | `/api/jobs/:id/retry` | relance seulement les entrees en echec d'une tache, vers la meme destination |
| POST | `/api/tracks/delete` | supprime plusieurs pistes `{ ids }` |
| POST | `/api/tracks/liked` | met ou retire le coup de coeur `{ ids, liked }` |
| POST | `/api/tracks/kind` | classe en titre ou en podcast `{ ids, kind }` |
| POST | `/api/tracks/order` | nouvel ordre de la bibliotheque `{ ids }` |
| POST | `/api/tracks/:id/meta` | corrige le titre et l'artiste `{ title, artist }` |
| POST | `/api/tracks/:id/progress` | memorise la position de lecture `{ seconds }` |
| GET | `/api/thumb/:videoId` | pochette, mise en cache locale au premier appel |
| GET | `/api/orphans` | fichiers audio sans piste en bibliotheque |
| POST | `/api/orphans/delete` | supprime ces fichiers |
| GET | `/api/maintenance` | taille de la bibliotheque, part du WAV restant, pistes dont le fichier a disparu |
| POST | `/api/tracks/tidy` | nettoie les titres deja importes, `{ dryRun: true }` pour un apercu |
| GET | `/api/playlists` | playlists maison et leurs pistes |
| POST | `/api/playlists` | cree une playlist `{ name }` |
| DELETE | `/api/playlists/:id` | supprime une playlist, garde les pistes |
| POST | `/api/playlists/:id/rename` | renomme une playlist `{ name }` |
| POST | `/api/collections/rename` | renomme une collection `{ name, newName }` |
| POST | `/api/collections/delete` | supprime une collection, garde les pistes `{ name }` |
| POST | `/api/playlists/:id/tracks` | ajoute des pistes `{ ids }` |
| POST | `/api/playlists/:id/tracks/remove` | retire des pistes `{ ids }` |
| POST | `/api/playlists/:id/order` | nouvel ordre dans la playlist `{ ids }` |

## Securite

1. Le serveur ecoute sur `127.0.0.1` par defaut, donc sur ta machine seulement. Pour y acceder depuis
   un telephone sur le meme Wi-Fi, mets `ZIQ_HOST=0.0.0.0`, ce qui exige un `ZIQ_PASSWORD` : sans lui
   le serveur refuse de demarrer, parce qu'ouvrir la bibliotheque et le declenchement de telechargements
   a n'importe quelle machine du reseau n'est pas un defaut acceptable.
2. Le cookie ne contient plus le mot de passe mais un jeton aleatoire de 32 octets, conserve en base.
   Une session se revoque donc sans changer le mot de passe, et le bouton Se deconnecter des parametres
   la ferme pour de bon. Les sessions durent 30 jours et les expirees sont purgees chaque heure.
   `Secure` est pose des que la requete arrive en HTTPS, ce qui sera le cas derriere un hebergeur.
3. La separation entre les deux personnes est une commodite, pas une frontiere de securite, exactement
   comme sur le calendrier : le mot de passe etant partage, chacun peut se declarer l'autre a la
   connexion. Le filtrage se fait cote serveur, a partir de l'identite portee par la session, donc
   la page ne peut pas se donner acces aux donnees de l'autre en changeant une valeur locale, mais
   une vraie isolation demanderait un mot de passe par personne.
4. Le mot de passe est compare en temps constant, sur des empreintes SHA-256 de meme longueur, donc
   ni sa longueur ni son prefixe ne fuient par le temps de reponse. Dix essais faux bloquent dix minutes.
5. Tout acces fichier verifie que le chemin reste dans le dossier audio, et un identifiant de video
   qui ne ressemble pas a ce que YouTube produit fait refuser le telechargement. La sortie de yt-dlp
   est une donnee, pas un chemin de confiance.
6. Chaque reponse porte une politique de contenu stricte (CSP) : scripts, styles, images et sons ne
   viennent que du serveur lui meme, Google Fonts etant la seule origine exterieure admise. S'y ajoutent
   `nosniff`, `no-referrer` et l'interdiction d'afficher l'application dans un cadre. Les pochettes ne sont
   telechargees que depuis les serveurs d'images de YouTube.
7. Sans mot de passe, le serveur refuse toute requete dont l'hote n'est pas `localhost` ou `127.0.0.1`.
   Sans ce controle, une page web hostile pouvait faire pointer son propre domaine sur ta machine
   (DNS rebinding), choisir un utilisateur et supprimer la bibliotheque.
8. Sur le reseau local, l'application passe en HTTP simple : le mot de passe circule en clair sur le Wi-Fi.
   Pour un acces depuis l'exterieur, passe par un tunnel chiffre (Tailscale par exemple) ou un hebergeur en
   HTTPS, jamais par une redirection de port sur la box.

Note aussi que telecharger depuis YouTube sort des conditions d'utilisation du service, sauf pour tes propres
videos ou des contenus libres de droits. A garder pour un usage perso, sans rediffusion.

## Tests

```
npm test
```

`node:test` et `node:assert`, fournis par Node, donc aucune dependance. Les tests couvrent pour
l'instant les fonctions pures des deux cotes : `classifySource`, `namesOneVideo`, `safeFileName`
et `lastErrorLine` cote serveur, `formatTime` et `jobPercent` cote front. Le serveur n'ecoute et
ne migre rien quand il est charge par un test, grace a la garde `require.main === module`.

```
npm run lint
```

ESLint, en dependance de developpement seulement, pour les variables inutilisees et les noms
non definis, pas pour le style. Les scripts du front partagent une portee globale sans modules,
donc seuls les restes locaux y sont signales. `.github/workflows/ci.yml` lance `npm ci`, le lint
et les tests a chaque poussee, des que le depot a un distant GitHub.

## Docker

```
docker build -t ziq .
docker run -p 3100:3100 -v ziq-data:/app/data -e ZIQ_PASSWORD=... ziq
```

Debian, Node 22, ffmpeg et yt-dlp en binaire autonome, sans Python. `npm ci` tourne dans l'image :
le `node_modules` de Windows embarque la variante native Windows de libsql et ne se copie pas.
Le conteneur ecoute sur `0.0.0.0`, donc `ZIQ_PASSWORD` est obligatoire. Tout ce qui compte est
dans `data/`, a monter en volume. yt-dlp utilise Node pour les defis JavaScript de YouTube.

## Pourquoi Source est le choix par defaut

YouTube sert deja de l'audio compresse, en general de l'Opus autour de 130 kbit/s et de l'AAC autour
de 128. Reencoder en MP3 a 245 kbit/s produit donc un fichier presque deux fois plus gros que la
source, pour une qualite au mieux egale et en pratique legerement inferieure, puisque c'est une
seconde compression de ce qui l'etait deja.

Source copie le flux sans le reencoder : seul le conteneur change, ce qui est instantane et sans
perte. L'AAC est prefere a l'Opus, qui est pourtant un peu meilleur a debit egal, parce que Safari
ne lit pas l'Opus de facon fiable et qu'un iPhone doit pouvoir lire la bibliotheque. Le selecteur
`bestaudio[acodec^=mp4a]/bestaudio` est la piece essentielle : sans lui yt-dlp choisirait l'Opus,
que `--audio-format m4a` transcoderait en AAC, donc une perte ajoutee au lieu d'une copie. Si une
video n'offre aucun flux AAC, cas rare, la conversion se fait a 160 kbit/s.

Le format demande est une consigne, ce qui finit sur le disque est un format de fichier : `source`
devient `m4a`, servi en `audio/mp4`. Les fichiers deja telecharges ne sont pas touches et continuent
de jouer, leur type MIME etant lu depuis leur propre format.

Sans perte veut dire sans perte ajoutee : un WAV ou un FLAC obtenu depuis YouTube serait plus gros
sans recuperer un seul detail que la source ne contient pas.

## Schema et demarrage

Le schema est gere par des migrations numerotees, enregistrees dans la table `schema_version` et
envoyees en un seul lot chacune, donc jamais a moitie appliquees. Apres migration, le serveur verifie
que les tables et colonnes attendues sont bien la. Une migration qui echoue, ou un schema qui ne
correspond pas, arrete le demarrage avec le motif en clair : tourner sur un schema douteux est pire
que ne pas demarrer.

La configuration est validee au demarrage. Ce qui est fatal arrete le serveur avec la liste des
problemes : port hors bornes, dossier non accessible en ecriture, `TURSO_DATABASE_URL` sans
`TURSO_AUTH_TOKEN`. Ce qui n'empeche que certaines fonctions se contente d'un avertissement :
une moitie de configuration Spotify, un `FFMPEG_LOCATION` introuvable.

Toutes les routes asynchrones passent par un enrobage qui attrape les promesses rejetees. Express 4
ne le fait pas de lui meme : une erreur de base laissait la requete pendue jusqu'au delai du
navigateur, donc un bouton mort sans message. Elles repondent maintenant un 500 en JSON, avec le
motif, et le serveur le journalise.

## Garde-fous en place

1. Delais : yt-dlp est arrete apres 120 s sans reponse pour une lecture de metadonnees, et un telechargement
   sans aucune progression pendant 2 minutes est arrete aussi. Spotify et Deezer sont coupes apres 20 s.
   Sans ces delais, un processus bloque gelait toute la file, qui est sequentielle.
2. Les fichiers partiels (`.part`) laisses par un arret brutal sont nettoyes au demarrage.
3. Les parametres signalent les fichiers audio orphelins, ceux qui restent sur le disque sans piste
   correspondante, et proposent de les supprimer.
   Ils signalent aussi l'inverse, les pistes dont le fichier a disparu, donnent la taille de la bibliotheque
   et la part du WAV, et proposent de nettoyer les titres importes avant le nettoyage automatique, avec un
   apercu avant de rien modifier.
4. Une selection de plus de 2000 pistes est refusee avec un message, au lieu d'en traiter 1000 en silence.
5. 10 mots de passe faux bloquent `/api/login` pendant 10 minutes, par adresse IP.
6. Les taches terminees sont purgees toutes les 5 minutes, meme sans navigateur ouvert.
7. Annuler une tache tue tout l'arbre de processus, ffmpeg compris : sous Windows, tuer yt-dlp seul
   laissait la conversion tourner jusqu'au bout.
8. Ctrl+C arrete proprement : les telechargements en cours sont tues et leurs fichiers partiels effaces.
10. Un telechargement est refuse quand il reste moins de 500 Mo sur le disque, qui porte aussi la base.
11. La base est copiee chaque jour dans `data/backups/`, les sept dernieres copies sont gardees. Les fichiers
    audio se retelechargent, les playlists, coups de coeur et titres corriges non. Pour restaurer : arrete le
    serveur et remplace `data/local.db` par une copie.
12. Les pochettes sont rapatriees en 320 x 180, environ 11 Ko chacune, au lieu du 1280 x 720 de YouTube :
    un telephone decode chaque image de la liste en entier, 3,7 Mo de memoire chacune en grand format.
9. yt-dlp retente seul les echecs passagers de YouTube (5 essais par telechargement et par fragment).
   Quand une piste echoue quand meme, sa fiche de tache garde la sortie complete de yt-dlp sous Details.

## Hors ligne

La barre de selection propose Garder hors ligne, ou Retirer du hors ligne quand toutes les pistes choisies
le sont deja. Une piste gardee porte une coche a cote de son format. Les pistes sont mises dans un cache
navigateur dedie, et le service worker les sert quand le reseau est absent, requetes Range comprises.
La liste des pistes, les playlists et les pochettes sont aussi gardees a chaque chargement reussi, pour que
la bibliotheque s'affiche sans reseau. En ligne rien ne change : le reseau repond d'abord.
Quand le navigateur n'a plus de place, l'operation s'arrete et le dit. Supprimer une piste la retire aussi
du hors ligne.

Les messages passent par des notifications discretes en bas de l'ecran, et les suppressions par une
boite de confirmation de l'application, plus par les fenetres du navigateur.

## Volume egalise

Chaque fichier est mesure une fois par ffmpeg (filtre `ebur128`, environ une seconde par piste), en tache
de fond : au premier demarrage pour toute la bibliotheque, puis apres chaque telechargement. Le niveau est
stocke en base, en LUFS, et le fichier n'est jamais modifie. A la lecture, une piste plus forte que -14 LUFS
est baissee d'autant, une piste plus faible reste telle quelle : monter le son demanderait l'API Web Audio,
qui coupe la lecture ecran verrouille sur iPhone. Les parametres permettent de le desactiver.

## Pistes d'evolution

1. Remonter aussi les pistes trop faibles, si la lecture ecran verrouille sur iPhone le permet un jour avec Web Audio.
