# Ichnaea

**Audit externe du tracking marketing et du consentement** — GA4, Meta Pixel, Google Ads et bannières de consentement (CMP).

[English version](README.md)

Ichnaea ouvre un site dans un navigateur isolé, observe les requêtes de mesure qui partent
**avant** tout choix de consentement, **après un refus** et **après une acceptation**, et transforme
ces observations en un rapport de constats techniques.

> Ichnaea produit **uniquement des constats techniques**. Il ne rend jamais de verdict juridique
> sur le RGPD, la directive ePrivacy ou les recommandations de la CNIL.

## Démarrage rapide (sans être développeur)

1. Installez **Node.js** (gratuit) depuis [nodejs.org](https://nodejs.org) — choisissez la version « LTS ».
2. Sur cette page GitHub, cliquez sur **Code → Download ZIP**, puis décompressez le dossier.
3. Ouvrez le **Terminal** (Mac : application Terminal ; Windows : PowerShell) dans ce dossier et
   lancez, une seule fois :
   ```bash
   npm install
   npx playwright install chromium
   ```
4. Lancez un audit :
   ```bash
   npm run audit -- https://www.votre-site.fr/
   ```
5. Ouvrez dans votre navigateur le fichier `report.html` indiqué à la fin. Les problèmes y sont
   classés du plus grave au moins grave, avec leurs preuves.

Vous préférez laisser faire une IA ? Voir [Utilisation avec l'IA](#utilisation-avec-lia).

## Ce qui est vérifié

**Outils reconnus** (à ce qu'ils envoient, pas au script qu'ils chargent) : GA4, Universal
Analytics, Google Ads, Meta Pixel, Piano Analytics (AT Internet), TikTok Pixel, LinkedIn Insight,
Criteo, Microsoft Clarity, Microsoft Ads (Bing UET).

**Bannières de consentement** : les règles [autoconsent](https://github.com/duckduckgo/autoconsent)
(Didomi, OneTrust, Axeptio, Complianz, AppConsent…) et une règle TrustCommander basée sur le texte
des boutons.

| Règle | Signification |
|-------|---------------|
| `tracking-before-consent` | Une requête de mesure part avant toute réponse à la bannière |
| `tcf-signal` | Le signal de consentement IAB TCF transmis aux partenaires contredit le choix de l'utilisateur |
| `tracking-after-refusal` | Une requête de mesure part après un clic sur « Refuser » |
| `consent-mode-ping` | Requêtes « sans cookie » du Consent Mode Google envoyées avec stockage refusé (gravité basse) |
| `tracking-cookie-before-consent` | Un cookie de mesure (`_ga`, `_fbp`, `_gcl_au`…) déposé avant tout choix |
| `duplicate-transaction` | La même transaction GA4 (`purchase` / `refund`) envoyée plusieurs fois |
| `duplicate-event` | Le même événement envoyé deux fois en moins d'une seconde |
| `missing-ecommerce-param` | Événement e-commerce GA4 avec une valeur sans devise, ou achat sans `transaction_id` |
| `html-in-datalayer` | Code HTML/JS exécutable dans une valeur du dataLayer (risque d'injection) |
| `pii-in-tracking` | Données personnelles détectées dans une requête de mesure |
| `consent-action-unverified` / `audit-incomplete` | Le test n'a pas pu aller au bout : rien n'est conclu |

Chaque constat porte une **classe** (`fait` = observé, `probable` = indices forts,
`invérifiable` = test impossible à mener), une **gravité**, un niveau de **confiance** et ses
**preuves**. Les constats sont décidés par des règles déterministes : la même collecte donne
toujours les mêmes constats. Un modèle de langage pourra aider à les expliquer ; il ne les décide jamais.

## Prérequis

- Node.js LTS (24 ou plus)
- macOS, Linux ou Windows

## Installation

```bash
npm install
npx playwright install chromium
```

## Utilisation

```bash
# auditer jusqu'à 3 pages d'un site
npm run audit -- https://www.exemple.fr/ https://www.exemple.fr/panier

# auditer le site de test fourni (mode test explicite)
npm run audit -- --test-site

# ouvrir le navigateur à l'écran (pour vos propres sites qui bloquent les robots)
npm run audit -- --visible https://www.votre-site.fr/
```

Les rapports sont écrits en local dans `./ichnaea-reports/<hôte>-<date>/` :

- `report.html` — rapport lisible, autonome
- `report.json` — collecte et constats (schéma `ichnaea-report/1`)

## Utilisation avec l'IA

**Option 1 — laisser un assistant IA tout faire.** Ouvrez le dossier d'Ichnaea dans un assistant IA
capable d'utiliser un terminal (par exemple Claude Code ou Cursor) et écrivez simplement :

> Installe cet outil, audite https://www.votre-site.fr/ et explique-moi les résultats simplement.

L'assistant installe Ichnaea, lance l'audit, lit `report.json` et vous répond. Vous pouvez ensuite demander :

> Quels problèmes sont les plus graves ? · Rédige un ticket pour notre développeur sur le problème 1. ·
> Est-ce que notre tracking envoie encore des données après un refus ?

**Option 2 — depuis une conversation normale, avec le serveur MCP (Claude Desktop, Cursor…).**
Après l'installation (étapes 1 à 3 du démarrage rapide) :

1. Dans le dossier d'Ichnaea, lancez `npm run mcp:config`. La commande affiche un bloc de
   configuration avec les bons chemins pour votre ordinateur.
2. Dans Claude Desktop : **Réglages → Développeur → Modifier la configuration**, collez ce bloc dans
   `claude_desktop_config.json` (en le fusionnant avec d'éventuels `mcpServers` existants),
   enregistrez, puis redémarrez Claude Desktop.
3. Dans une conversation, écrivez simplement : *« Audite https://www.votre-site.fr/ et explique-moi
   les résultats. »*

Les rapports sont enregistrés dans le dossier `ichnaea-reports` de votre dossier personnel. Le
serveur MCP tourne sur votre ordinateur : il fonctionne dans les applications de bureau, pas dans
une conversation sur claude.ai dans le navigateur.

**Option 3 — seulement expliquer un rapport.** Après un audit, glissez `report.json` dans n'importe
quelle conversation IA et demandez « explique-moi ce rapport ».

- **L'IA explique, elle ne décide jamais.** Les constats viennent uniquement des règles déterministes
  d'Ichnaea ; l'IA ne doit ni en ajouter, ni en retirer, ni les reclasser.
- **Confidentialité.** Les données personnelles sont déjà masquées dans `report.json`, mais
  l'envoyer à un service d'IA en ligne le fait sortir de votre machine (il contient toujours les URL
  auditées et le détail du tracking). C'est à vous d'en décider, à chaque fois.

## Usage responsable

- Auditez des sites qui vous appartiennent ou que vous êtes autorisé à tester. Ichnaea visite les
  pages comme un visiteur ordinaire et ne contourne jamais les protections anti-robot, mais auditer
  un tiers reste sous votre responsabilité.
- Les constats sont des observations techniques de quelques pages à un instant donné. Vérifiez-les
  à la main avant de partager quoi que ce soit sur un tiers, et ne les présentez jamais comme un
  verdict juridique.

## Sécurité

Détails complets et signalement d'une faille : [SECURITY.md](SECURITY.md).

Ichnaea visite des sites que vous ne contrôlez pas : chaque page est traitée comme hostile.

- **Garde-fou réseau.** Tout le trafic du navigateur passe par un proxy local. Pour chaque requête
  et chaque étape de redirection, il résout lui-même le DNS, refuse les adresses privées, locales,
  link-local et de métadonnées cloud (IPv4 et IPv6), puis se connecte à l'IP vérifiée (pas de
  DNS rebinding). Seuls les ports 80 et 443 sont autorisés. WebRTC et QUIC sont désactivés.
- **Sandbox.** Chromium tourne toujours avec son sandbox actif, dans un profil jetable.
- **Limites.** 5 redirections, 30 s par page, 3 min par audit, 3 pages.
- **Rien ne sort de votre machine.** Aucune télémétrie, aucun envoi. Les rapports restent sur disque.
- **Données personnelles masquées à la capture.** E-mails, téléphones, empreintes (hash) et jetons
  trouvés dans les URL, les corps de requête et le dataLayer sont remplacés par `[masqué:<type>]`
  avant tout enregistrement.
- **Rapport sûr.** Chaque valeur est échappée par construction, et le rapport impose une politique
  de sécurité (CSP) qui interdit tout script.
- **Mode test** : seule exception, il autorise le site de test local (127.0.0.1) et rien d'autre.

## Développement

```bash
npm test              # tous les tests (unitaires + bout en bout dans Chromium)
npm run eval          # moteur comparé à la vérité terrain du site de test
npm run bench -- urls.txt   # audite une liste de vrais sites (une URL par ligne), 4 à la fois
npm run typecheck
```

Le site de test (`test-site/`) contient cinq défauts volontaires et documentés. Sa vérité terrain
est dans [`test-site/EXPECTED_FINDINGS.md`](test-site/EXPECTED_FINDINGS.md) ; `npm run eval` doit
les retrouver tous les cinq, et rien d'autre.

## Limites connues

- Les bannières sont reconnues grâce aux règles
  [autoconsent](https://github.com/duckduckgo/autoconsent). Une bannière inconnue ou faite maison
  rend les résultats refus / acceptation `invérifiable`, jamais une conclusion devinée.
- Les murs « accepter ou s'abonner » n'ont pas de bouton de refus : le refus n'y est pas testable.
- Beaucoup de grands sites bloquent les navigateurs automatisés (HTTP 403). Ichnaea le signale et
  ne cherche jamais à contourner ces protections. Pour votre propre site, utilisez `--visible` ou
  autorisez l'outil.
- Seul ce que le navigateur envoie est visible : le tracking côté serveur (Meta CAPI, relais
  server-side GTM) est hors de portée d'un audit externe.
- Chaque page est auditée séparément ; les parcours sur plusieurs pages ne sont pas encore testés.
- Testé sur 20 sites français (octobre 2026) : le test complet refus/acceptation a abouti sur
  environ la moitié ; les autres bloquaient les robots ou utilisaient une bannière pas encore pilotable.
- La limite de redirections s'applique aux pages auditées et aux cadres du même processus ; les
  iframes d'autres sites restent soumises au garde-fou réseau.

## Licence

MIT © 2026 HMI — voir [LICENSE](LICENSE).

Composant tiers : `@duckduckgo/autoconsent` est utilisé sans modification sous
[Mozilla Public License 2.0](https://www.mozilla.org/MPL/2.0/).
