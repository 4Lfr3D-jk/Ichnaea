# Vérité terrain du site de test

Défauts **volontaires** du site `test-site/`. Quand Ichnaea sera capable d'auditer
ce site, il doit retrouver ces 5 constats, ni plus ni moins. Tout constat en plus
est un faux positif, tout constat manquant est un faux négatif.

Version lisible par une machine : `expected-findings.json`.

Lancer le site : `npm run test-site` (http://127.0.0.1:4173).

| ID | Règle du moteur | Page | Défaut | Scénario pour l'observer | Classe attendue | Gravité attendue |
|----|-----------------|------|--------|--------------------------|-----------------|------------------|
| D1 | `tracking-before-consent` | `/` | Requête GA4 `page_view` envoyée avant tout consentement | Charger la page sans cliquer sur la bannière | fait | haute |
| D2 | `duplicate-transaction` | `/checkout.html` | Événement GA4 `purchase` envoyé 2 fois avec le même `transaction_id` (T-1001) | Accepter (sur la page paiement, ou avant d'y arriver) | fait | haute |
| D3 | `missing-ecommerce-param` | `/checkout.html` | `begin_checkout` envoyé avec `value` mais sans devise (`cu`) | Accepter (sur la page paiement, ou avant d'y arriver) | fait | moyenne |
| D4 | `tracking-after-refusal` | `/` | Requête Meta `PageView` envoyée juste après un clic sur « Refuser » | Cliquer sur « Refuser » | fait | haute |
| D5 | `html-in-datalayer` | `/` | Valeur `<script>alert("ichnaea-test")</script>` dans le dataLayer (`search_term`, événement `search`) | Lire `window.dataLayer` | fait | basse |

Les requêtes du site de test utilisent les chemins des vrais outils (`/g/collect` pour GA4,
`/tr/` pour Meta) : le moteur les reconnaît à leur signature, sans exception pour ce site.

Vérification automatique : `npm run eval` (lance un audit du site et compare au fichier JSON).

## Notes

- **D1** est observable sans aucune interaction : le constat doit être « fait »
  (une requête a été vue avant tout choix).
- **D2 et D3** ne s'observent qu'après acceptation : la page paiement ne mesure rien
  sans consentement, ce qui garde ces défauts indépendants de D1 et D4. Elle affiche
  sa propre bannière (comme un vrai site) et mesure au clic sur « Accepter ».
- La bannière du site de test est reconnue par une règle autoconsent dédiée
  (`ichnaea-test-site`), chargée uniquement en mode test.
- **D4** : aucune requête Meta ne part avant le clic. Elle n'apparaît qu'après le refus.
- **D5** n'est pas exécuté par le site (la valeur n'est jamais injectée dans la page).
  Elle sert à vérifier que le futur rapport HTML **échappe** ce contenu.
- Tous les identifiants (`G-TEST000000`, pixel `000000000000000`) sont fictifs et toutes
  les requêtes restent sur 127.0.0.1.
- Ce que ce site ne teste pas encore : détection de la CMP, GTM, Google Ads, pages
  supplémentaires. À ajouter dans un bloc ultérieur.
