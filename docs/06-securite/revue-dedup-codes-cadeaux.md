# Revue sécurité : anti-doublons des codes cartes cadeaux

- **Date** : 30/10/2026
- **Branche** : `fix/gift-codes-dedup-search-dates` (modifications non commitées, aucune commande git modifiant le dépôt)
- **Périmètre** : `supabase/migrations/20261030000000_gift_codes_dedup_and_created_by.sql`, `supabase/sql/detect_duplicate_gift_codes.sql`, `src/lib/gift-codes.ts`, `src/lib/papaparse.d.ts`, routes `api/admin/codes/manual`, `api/admin/codes/import`, `api/admin/products/[id]/codes`, croisées avec les migrations existantes (RLS, checkout, remboursement, audit).
- **Méthode** : revue de code statique et test local de la normalisation TS (Node 26, client Supabase simulé). **Aucune migration appliquée, aucune connexion à la base distante** : tout constat qui dépend de l'état réel de la base est marqué « à vérifier ».
- **Menace principale** : la même carte vendue deux fois (perte financière directe et litige client), qu'il s'agisse d'une erreur de saisie ou d'une fraude interne.

## Verdict

**OK avec réserves** pour le correctif anti-doublons lui-même, après les corrections appliquées dans cette revue.

La conception est bonne : clé normalisée calculée en base dans une colonne générée, index unique, aucune suppression automatique, un garde-fou qui interrompt la migration, une course entre deux imports qui se termine par un 23505 signalé comme doublon, et des messages Postgres qui ne fuient plus au client.

**Mise en production bloquée** tant que C1 n'est pas levé. C1 est antérieur au correctif mais touche directement à la fraude sur les codes. Il faut aussi traiter E1 avant la mise en production.

## Constats

Légende : **confirmé** = démontré par lecture du code ou par test ; **à vérifier** = dépend de l'état de la base ou d'une hypothèse.

### Critique

**C1. `finalize_purchase` peut être appelée directement par tout utilisateur connecté et livre les codes sans paiement** (hors périmètre du correctif, antérieur à celui-ci). Constat confirmé dans le code des migrations ; état réel des droits en base à vérifier.
- `supabase/migrations/20260525000001_reservation_timer.sql:160-264` : la fonction est `SECURITY DEFINER`, sans aucun contrôle de l'appelant (ni propriétaire de la commande, ni rôle, ni preuve de paiement). Elle passe les codes en `sold` et les **renvoie en clair**. Ligne 264 : `GRANT EXECUTE ... TO authenticated, service_role`. Aucune migration ne fait de `REVOKE`.
- Scénario : un client lance un checkout (codes réservés, commande `pending`), puis appelle `POST /rest/v1/rpc/finalize_purchase {"p_purchase_id": "<sa commande>"}` avec sa clé anon et son JWT. Il obtient les codes et la commande passe en `paid`, sans paiement.
- Correctif : ajouter en tête de fonction `if coalesce(auth.role(),'') <> 'service_role' and not public.is_admin() then raise exception 'forbidden'; end if;`, puis `revoke execute on function public.finalize_purchase(uuid,text,text) from public, anon, authenticated; grant execute ... to service_role;`. La route `api/admin/purchases/[id]` (client admin authentifié) devra alors passer par `createAdminClient()` après `checkAdmin()`. Le même examen est à faire pour `checkout_reserve_codes` (paramètre `p_user_id` fourni par l'appelant, accordé à `authenticated`).
- Vérification en base : `select has_function_privilege('authenticated','public.finalize_purchase(uuid,text,text)','execute');`

### Élevée

**E1. `PUT /api/admin/codes/[id]` permet de remettre un code vendu ou remboursé en `available`, donc de le revendre** (confirmé, antérieur au correctif).
- `src/app/api/admin/codes/[id]/route.ts:8` : `status: z.enum([...])` accepte n'importe quelle transition. Par exemple `sold → available`, ou `refunded → available` (le client remboursé connaît le code). La modification de `code` n'est pas possible (zod retire les clés inconnues), mais celle de `status` l'est.
- La route renvoie aussi `error.message` de Postgres (l.61 et l.99).
- Correctif recommandé (fichier hors liste, non modifié) : n'autoriser que `available ↔ expired` sur un code `available`/`expired`. Interdire toute modification de `status` lorsque `status in ('sold','refunded','reserved')` ou que `sold_at`/`sold_to_user_id` est renseigné. Le doubler en base par un trigger `BEFORE UPDATE OF status` qui refuse `sold|refunded → available|reserved` hors `service_role`.

**E2 (corrigé). Contournement de l'unicité par des caractères invisibles non couverts, des homoglyphes et des lettres en pleine chasse** (confirmé par test).
- Avant : U+00AD (trait d'union conditionnel), U+200E/U+200F, U+202A-U+202E, U+2061-U+2064, U+2066-U+2069, U+FE00-U+FE0F, les caractères tags U+E0000-U+E007F, etc. n'étaient pas supprimés : « AB\u00ADC1 » et « ABC1 » donnaient des clés différentes. Les lettres en pleine chasse (« ＡＢＣ1 ») et le cyrillique (« АBC1 ») passaient aussi.
- Corrections : voir la section « Corrections appliquées », points 1 et 2.

### Moyenne

**M1. Les tirets et séparateurs sont conservés dans la clé : « AB-CD-1234 » et « ABCD1234 » restent deux codes distincts** (confirmé, point laissé ouvert par le dev).
- Les émetteurs (Google Play, Apple, PSN, Steam, Amazon…) affichent le même code avec ou sans tirets ou espaces, et l'utilisation chez l'émetteur ignore ces séparateurs. Le risque de collision légitime (deux cartes réellement différentes qui ne diffèrent que par un tiret) est négligeable ; le risque de double vente ne l'est pas.
- **Recommandation (décision PO)** : clé = `[A-Z0-9]` uniquement, avec `-`, `_`, `.` et `/` supprimés en SQL (`regexp_replace(..., '[-_./]', '', 'g')`) et en TS, dans les 3 requêtes du script de détection, avant la première application de la migration. La valeur stockée et affichée garde la saisie d'origine.
- Alternative plus stricte, à valider avec les fournisseurs : saisie limitée à `^[A-Za-z0-9 -]+$` côté API.

**M2. Mode « legacySchema » : si le code est déployé avant la migration, la vérification devient une égalité exacte et sensible à la casse** (confirmé).
- `src/lib/gift-codes.ts:334, 437, 455` : en l'absence de `code_normalized`, un « abc1 » déjà en base n'est pas détecté face à un nouveau « ABC1 », et seul `unique(code)` protège. Le correctif ne protège donc qu'après la migration.
- Recommandation : imposer l'ordre de déploiement (migration d'abord), puis supprimer le repli ; ou bien échouer en mode fermé (refuser l'import, 503) quand la colonne manque.

**M3. Codes en clair dans `audit_logs`** (confirmé).
- `fn_audit_log()` copie `to_jsonb(new)` (dont `code` et `code_normalized`). Avec le trigger étendu aux INSERT, **chaque code importé est dupliqué à vie dans `audit_logs`**, y compris après la suppression du code, et il est affiché tel quel dans `src/components/admin/audit-logs.tsx:161-174`. Seuls les admins y ont accès (`audit_logs_admin_only`), et ils lisent déjà `gift_codes` : le risque concerne la surface de fuite (sauvegardes, exports) et la conservation.
- Recommandation : pour `TG_TABLE_NAME = 'gift_codes'`, enregistrer `to_jsonb(new) - 'code' - 'code_normalized'` augmenté de `code_last4` et d'un `code_sha256` (`encode(extensions.digest(code_normalized,'sha256'),'hex')`, pgcrypto). Fixer une durée de conservation de `audit_logs` (à inscrire au registre des traitements).

**M4. La RLS `gift_codes_read_own` expose toutes les colonnes au client acheteur** (confirmé, aggravé par le correctif).
- `supabase/migrations/20260523000000_rls_gift_codes_paid_only.sql:6-20` : un client qui appelle directement PostgREST lit `buy_price` (prix d'achat, donc la marge, déjà exposé avant), `batch_reference`, `code_normalized` et désormais `created_by` (UUID d'un salarié administrateur : donnée pseudonyme à minimiser au sens du RGPD).
- Recommandation : retirer la branche client de la policy et servir les codes du client par une RPC `SECURITY DEFINER` `get_my_gift_codes()` qui ne renvoie que `id, code, product_id, expires_at` (commandes `paid` de `auth.uid()`). On peut aussi créer une vue `security_invoker` dédiée et révoquer `select` sur la table pour `authenticated` (attention : les admins utilisent le même rôle).

**M5. Une migration modifiée après une première application ne serait pas rejouée** (à vérifier).
- La migration est non suivie dans git (`??`), ce qui laisse penser qu'elle n'a été appliquée nulle part. Si elle a déjà été appliquée sur un environnement (local partagé, staging), les modifications de cette revue n'y seront pas : il faudrait alors une migration complémentaire, avec recalcul (`update public.gift_codes set code = code;`) et nouvelle détection.

### Faible

**F1. created_by et service_role** (confirmé) : quand `auth.uid()` est NULL (service_role, SQL editor), le trigger conserve la valeur `created_by` fournie par l'appelant, ce qui permet d'attribuer un code à un autre admin. Le service_role est de confiance, donc l'impact est limité. Recommandation : forcer `NULL` dans ce cas, sauf besoin explicite d'attribution par un script.

**F2. URL des recherches `.in()`** : 200 codes × 128 caractères ≈ 26 Ko d'URL, ce qui dépasse probablement la limite de la passerelle. L'échec est fermé (500, rien n'est inséré) : c'est une question de disponibilité, pas d'intégrité. Recommandation : `MAX_CODE_LENGTH = 64` ou des lots de 100 (`src/lib/gift-codes.ts:49, 53`).

**F3. Taille des requêtes** : `request.formData()` lit tout le corps avant le contrôle des 2 Mo (`import/route.ts:46` puis `:67`). Côté `manual`, on a `max(1000)` × 5 000 lignes (≈ 5 Mo de JSON). Ces routes sont réservées aux admins et limitées par la plateforme (Netlify ≈ 6 Mo). Recommandation : vérifier `Content-Length` avant de parser, et `code: z.string().max(256)`.

**F4. Injection de formules CSV** : aucun export CSV des codes n'existe aujourd'hui, l'import reste parsé comme du texte, et React échappe l'affichage. Un code `=HYPERLINK(...)` est accepté (ASCII imprimable). Si un export CSV est ajouté, préfixer d'une apostrophe les cellules qui commencent par `= + - @ \t \r`. Le plus simple reste la liste blanche de M1.

**F5. `checkAdmin()` ne tient pas compte de `is_blocked`** (routes de code) : la RLS `is_admin()` le prend en compte, donc un admin bloqué n'écrit rien. Seul le message d'erreur est trompeur.

**F6. Archive `.next_10.zip` non suivie à la racine du dépôt** : une archive de build peut contenir des variables d'environnement inlinées. À exclure (`.gitignore`) et à ne pas committer.

### Points vérifiés sans défaut

- **Cohérence SQL ↔ TS** : classe de caractères identique, octet par octet (vérifiée par dump des points de code, 3 occurrences dans la migration et 3 dans le script de détection). Les majuscules ne portent que sur l'ASCII des deux côtés (`translate` / `[a-z]`), donc pas de dépendance à la locale. Les codes acceptés par l'API étant désormais en ASCII imprimable, les deux normalisations y sont trivialement équivalentes.
- **Garde-fou de migration (point 6)** : un `RAISE EXCEPTION` arrête tout s'il existe des doublons ou des codes vides, et rien n'est supprimé ni réécrit. Si un doublon est inséré entre le bloc `DO` et `CREATE UNIQUE INDEX`, la création de l'index échoue et la transaction est annulée : l'échec est fermé. L'ajout de la colonne `STORED` réécrit la table sous `ACCESS EXCLUSIVE`, ce qui est acceptable pour une table de quelques milliers de lignes, en heure creuse. Un `lock_timeout` a été ajouté.
- **Scénario de fraude (point 7)** : un code déjà vendu et réimporté est trouvé par `code_normalized`. La RLS admin voit toutes les lignes, y compris `sold`. Le code est rejeté avec `reason: already_exists, existing_status: sold` et affiché dans l'interface (« déjà en base (vendu) », `code-manager.tsx:127-134`). L'index unique le bloque aussi en base, et un 23505 concurrent est signalé comme doublon.
- **Fuites dans les réponses et logs** : `duplicates` ne renvoie à l'admin que le code qu'il vient de soumettre. Les `console.error` des 3 routes du correctif ne journalisent que `pgCode`, des compteurs et des numéros de ligne, jamais de code ni de message Postgres.
- **Chemins d'écriture** : aucune fonction `SECURITY DEFINER` ne modifie `gift_codes.code`. Les fonctions de checkout et de remboursement ne modifient que `status`, `sold_*` et `updated_at`. `process_refund` passe en `refunded`, pas en `available`. L'écriture directe dans `gift_codes` est réservée aux admins (`gift_codes_admin_all`) et au service_role.
- **Injection PostgREST** : `"` et `\` sont refusés, et postgrest-js met entre guillemets les valeurs qui contiennent `,()`.

## Corrections appliquées dans cette revue

| # | Fichier | Modification |
|---|---|---|
| 1 | `src/lib/gift-codes.ts` (l.13-30) | Classe d'invisibles étendue (U+00AD, U+034F, U+061C, U+115F, U+1160, U+17B4-5, U+180B-D, U+200E-F, U+202A-E, U+2061-4, U+2066-9, U+3164, U+FE00-F, U+FFA0, U+E0000-E007F) ; drapeau `u` sur les regex. |
| 2 | `src/lib/gift-codes.ts` (l.55-63) | `FORBIDDEN_CHARS = /[^\u0020-\u007E]\|["\\]/` : après le trim, seul l'ASCII imprimable est accepté (refus des homoglyphes, de la pleine chasse, des invisibles internes et des caractères de contrôle C0/C1). Résultat par ligne : `invalid_characters`. |
| 3 | `src/lib/gift-codes.ts` (l.489-501) | `console.warn` « SECURITY re-import… » quand des doublons visent un code `sold`, `refunded` ou `reserved` (compteur uniquement, sans les codes). |
| 4 | migration, l.1-35 / 79 / 104 | Même extension de la classe dans `normalize_gift_code` et `clean_gift_code` (échappements `\uXXXX` / `\UXXXXXXXX` de la syntaxe ARE de Postgres), en-tête documenté. |
| 5 | migration, l.62-67 | `set local lock_timeout = '10s'`. |
| 6 | migration, l.226-254 | `fn_gift_codes_set_created_by` : le passage à NULL n'est permis que si le créateur n'existe plus (`ON DELETE SET NULL`). Un admin ne peut plus effacer la traçabilité. |
| 7 | migration, l.266-272 | Audit étendu : `after insert or update of status, code, sold_to_user_id, product_id`. Réécrire ou déplacer un code livré laisse désormais une trace. |
| 8 | `supabase/sql/detect_duplicate_gift_codes.sql` | Même classe étendue (3 requêtes). `sold_count` compte aussi `refunded` et `sold_to_user_id` : `process_refund` remet `sold_at` à NULL, si bien qu'un groupe « vendu + remboursé » était classé « un seul exemplaire vendu ». Ajout de `reserved_count`, et d'une requête 4 qui liste les codes existants hors ASCII imprimable (homoglyphes historiques). |

Contrôles :
- `npm run typecheck` : OK, 0 erreur.
- `npm run lint` : 0 erreur, 66 avertissements, tous antérieurs et hors des fichiers modifiés. `eslint` sur les fichiers du correctif ne remonte rien.
- Test local : les 11 variantes testées (casse, espaces, NBSP, ZWSP/ZWNJ/ZWJ, WJ, U+00AD, LRM/RLO, tag, VS16) donnent la même clé. La pleine chasse, le cyrillique et le NBSP interne sont rejetés en `invalid_characters`, et le doublon dans un même lot est détecté.
- **Non testé** : l'exécution SQL réelle de la migration et du script de détection, faute de base disponible. À faire sur une base locale (`supabase db reset`) avant tout `db push` : vérifier en particulier `select public.normalize_gift_code('ab' || chr(173) || 'c' || chr(917569))` = `'ABC'`.

## Traitement des doublons existants (rappel opérationnel)

1. Lancer `detect_duplicate_gift_codes.sql` (lecture seule) sur la production via le SQL editor. C'est une action du PO ou de devops, pas de l'agent.
2. `sold_count >= 2` : **incident de sécurité** (voir le plan de réponse aux incidents). Ne rien supprimer, identifier les acheteurs (requête 3), vérifier auprès de l'émetteur quelle utilisation a été honorée, rembourser ou remplacer le code de l'autre client, et conserver les preuves. Toute correction manuelle d'un code vendu se fait avec l'accord écrit du PO et doit être tracée dans l'audit (le trigger étendu s'en charge).
3. Groupes sans exemplaire livré ou avec un seul : appliquer la procédure du script. Ne jamais toucher un code `reserved` pendant une réservation.
4. Relancer la détection (0 ligne pour les requêtes 1 et 2), examiner la requête 4, puis appliquer la migration en heure creuse.

## Points de conformité RGPD

- `created_by` est une donnée personnelle (pseudonyme) des administrateurs. Sa finalité (traçabilité et lutte contre la fraude) est légitime (intérêt légitime), mais elle est aujourd'hui exposée aux clients (M4). C'est à corriger au titre de la minimisation.
- `audit_logs` : à inscrire au registre des traitements avec une durée de conservation (proposition : 1 an glissant pour l'audit des codes, à valider par le PO). Les données clients des commandes restent dans `purchases`.
- La requête 3 du script de détection affiche le nom et l'email des acheteurs : l'exécuter seulement dans le cadre d'un incident, et ne pas exporter le résultat hors de l'outil.

## Bloquants pour la mise en production

1. **C1** (`finalize_purchase` appelable sans paiement) : à vérifier en base. S'il est confirmé, **veto sécurité** jusqu'au correctif. Le chef de projet est informé.
2. **E1** (retour `sold`/`refunded → available` via `PUT codes/[id]`) : à corriger avant la mise en production du correctif, car c'est l'autre voie de double vente.
3. Migration jouée sur une base locale ou de staging, puis détection exécutée en production avec résultat vide, **avant** le déploiement du code (M2).
4. Décision du PO sur M1 (tirets dans la clé) **avant** la première application de la migration (changer la normalisation après coup impose un recalcul).

## Prochaines étapes / agent suivant

- `dev-backend-data` : C1 (garde dans `finalize_purchase` + `revoke`, route admin purchases en service role), E1 (machine à états des `status` + trigger), M1 selon la décision du PO, M2 (échec fermé), M3 (masquage dans l'audit), M4 (RPC `get_my_gift_codes`).
- `devops-sre` : vérifier les droits sur `finalize_purchase` en base, `supabase db reset` local pour tester la migration, fenêtre de maintenance, `.next_10.zip` hors du dépôt.
- `qa-engineer` : tests de non-régression (variantes Unicode, réimport d'un code vendu, imports concurrents, CSV limites).
- `chef-de-projet-agile` : inscrire C1 et E1 comme bloquants au go / no-go.
- PO : arbitrer M1 et la durée de conservation de l'audit.
