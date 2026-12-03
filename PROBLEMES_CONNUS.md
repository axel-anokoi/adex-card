# Problèmes connus, non corrigés

Ces problèmes ont été relevés le 30/10/2026, pendant les chantiers `fix/gift-codes-dedup-search-dates` (doublons de codes, recherche, dates) et `fix/finalize-purchase-auth` (faille de paiement). Ils ne sont pas encore corrigés.

Les rapports détaillés se trouvent dans `docs/05-qualite/` et `docs/06-securite/` de chaque branche.

## Sécurité

| # | Problème | Gravité | Détail |
|---|---|---|---|
| S1 | Jeton GitHub en clair dans l'adresse du dépôt `origin` | Critique | Révoquer le jeton (`ghp_…`) sur GitHub, puis enlever le jeton de l'adresse avec `git remote set-url origin https://github.com/axel-anokoi/<repo>.git`. |
| S2 | Codes peut-être déjà exposés en production | Élevée | La vue `available_gift_codes` et la fonction `finalize_purchase` étaient exploitables avant le correctif. Chercher les commandes `paid` sans référence de paiement et les accès anonymes dans les logs Supabase. Décider ensuite du sort des codes `available` et, si des données personnelles ont fuité, appliquer la procédure RGPD. |
| S3 | `src/app/api/purchases/[id]/route.ts` renvoie les codes à quiconque connaît l'identifiant de la commande | Élevée | La ligne 38 écrit aussi les codes dans les logs. Ce fichier n'a pas été touché parce qu'il contenait des modifications non commitées du PO. |
| S4 | Commandes fictives | Élevée | Un compte client peut insérer lui-même une commande au statut `paid`. Combiné au renvoi d'email, cela permet d'envoyer des emails depuis le domaine de la boutique. |
| S5 | Réservation de stock abusive | Moyenne | N'importe quel compte peut réserver des codes sans limite de quantité ni de durée, ce qui bloque le stock. |

## Paiement et checkout

| # | Problème | Gravité | Détail |
|---|---|---|---|
| P1 | Les codes promo sont tous refusés | Majeure | La fonction `validate_discount_code` plante sur tout code valide. Le checkout refuse donc aujourd'hui tous les codes promo. |
| P2 | Mauvaise devise pour Stripe (paiement par carte) | Majeure | Stripe est appelé en `eur` alors que les prix sont en XOF : le client paierait N euros pour N FCFA. La remise n'est pas non plus appliquée. Ne pas activer le paiement par carte en l'état. |
| P3 | Le montant est obligatoire dans le webhook GeniusPay | À vérifier | Le webhook exige désormais un champ `amount`. S'il est absent des vrais événements GeniusPay, le webhook refuse l'événement et seule la page de succès finalise la commande. À vérifier avec un vrai paiement. |
| P4 | L'email d'activation des invités n'est pas envoyé | Moyenne | Bug antérieur aux chantiers. L'email n'est jamais envoyé quand la page de succès finalise la commande avant le webhook, ce qui est le cas le plus courant. |

## Dashboard admin

| # | Problème | Gravité | Détail |
|---|---|---|---|
| D1 | La liste des codes n'est pas paginée | Mineure | Au-delà de 1000 codes pour un même produit, la liste est tronquée sans avertissement. |
| D2 | La recherche ne porte que sur les données chargées | Mineure | La recherche filtre uniquement ce qui est déjà affiché : 100 commandes, 100 entrées d'audit, 50 remboursements, 50 codes promo. Au-delà, il faut ajouter une recherche côté serveur. |
| D3 | Aucun écran pour l'import CSV des codes | Mineure | La route d'API est prête, mais aucun écran ne l'utilise. |
| D4 | Codes d'erreur de l'API incohérents | Cosmétique | Quelques routes renvoient des codes d'erreur qui ne suivent pas la même logique. |

## Décision en attente

- **Le caractère « / » dans les codes** : il reste pris en compte dans la comparaison, donc « SL/1 » et « SL1 » sont considérés comme deux codes différents. Si on veut qu'il soit ignoré comme les tirets, il faut le décider avant la première application de la migration des doublons.

## Avant la mise en production

- Faire la revue de code de la branche `fix/finalize-purchase-auth` par `architecte-tech-lead`.
- Vérifier que le build Turbopack (`npm run build`) passe en CI.
- Faire un vrai achat GeniusPay de test.
