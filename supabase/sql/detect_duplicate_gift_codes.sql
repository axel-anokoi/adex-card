-- ============================================================
-- Détection des gift_codes en doublon (LECTURE SEULE)
-- ============================================================
--
-- À exécuter AVANT la migration 20261030000000_gift_codes_dedup_and_created_by.sql
-- (SQL Editor Supabase, rôle postgres). Fonctionne avant comme après la
-- migration : la normalisation est recalculée à la volée, sans dépendre de
-- public.normalize_gift_code() ni de la colonne code_normalized.
--
-- Normalisation (identique à la migration et à src/lib/gift-codes.ts) :
-- suppression de tous les blancs ASCII et Unicode (espace insécable, zero-width,
-- BOM, tabulations, retours chariot...) et des séparateurs (tiret, souligné,
-- point, point médian, tirets Unicode U+2010 à U+2015, U+2212, U+FE58, U+FE63,
-- U+FF0D ; décision PO du 30/10/2026 : « AB-CD » = « ABCD »), puis majuscules
-- ASCII. La requête 2 liste les codes dont la clé est vide (ex. « --- »).
--
-- Ce fichier est volontairement HORS de supabase/migrations : il n'est jamais
-- exécuté automatiquement.
--
-- ------------------------------------------------------------
-- PROCÉDURE RECOMMANDÉE DE TRAITEMENT MANUEL (groupe par groupe)
-- ------------------------------------------------------------
-- 0. sold_count compte les exemplaires LIVRÉS : status 'sold' ou 'refunded'
--    (un code remboursé a été vu par le client), ou sold_at / sold_to_user_id
--    renseigné. Un groupe avec reserved_count > 0 se traite après expiration
--    ou finalisation de la réservation.
-- 1. sold_count >= 2 (CRITIQUE) : la même carte a été vendue plusieurs fois.
--    Ne rien supprimer. Ouvrir un incident (fraude / litige probable),
--    identifier les acheteurs (requête 3), vérifier auprès de l'émetteur quel
--    acheteur a pu utiliser la carte, puis traiter le litige (remboursement ou
--    remplacement du code pour l'autre acheteur). Une fois le litige réglé,
--    les exemplaires vendus restent en base (historique comptable) ; seul le
--    texte du code d'un exemplaire peut être corrigé à la main si nécessaire
--    pour lever le doublon, après accord du PO, en notant l'action.
-- 2. sold_count = 1 : conserver l'exemplaire vendu tel quel. Pour chaque
--    exemplaire NON vendu (status 'available' ou 'expired', jamais 'reserved'
--    tant qu'une réservation est en cours) : le supprimer à la main après
--    vérification qu'il n'est référencé par aucun purchase_items ni
--    cart_reservations ; à défaut, le passer en status 'expired' et corriger
--    son code (ex. suffixe '-DOUBLON-<id court>') pour lever le doublon.
-- 3. sold_count = 0 : conserver l'exemplaire le plus ancien (created_at), et
--    traiter les autres comme au point 2.
-- 4. Ne jamais modifier ni supprimer un exemplaire 'sold' ou 'refunded' sans
--    accord explicite du PO.
-- 5. Relancer ce script : il doit renvoyer 0 ligne pour les requêtes 1 et 2,
--    puis appliquer la migration.
-- ============================================================


-- ------------------------------------------------------------
-- Requête 1 : groupes de doublons (un groupe par code normalisé)
-- ------------------------------------------------------------
with normalized as (
  select
    gc.id,
    gc.code,
    gc.product_id,
    gc.status,
    gc.sold_at,
    gc.sold_to_user_id,
    gc.created_at,
    translate(
      regexp_replace(
        gc.code,
        '[\u0009-\u000D\u0020\u0085\u00A0\u1680\u180E\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180D\u200E\u200F\u202A-\u202E\u2061-\u2064\u2066-\u2069\u3164\uFE00-\uFE0F\uFFA0\U000E0000-\U000E007F\u002D\u005F\u002E\u00B7\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]',
        '',
        'g'
      ),
      'abcdefghijklmnopqrstuvwxyz',
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    ) as norm_code
  from public.gift_codes gc
),
groups as (
  select
    norm_code,
    count(*)                                                        as occurrences,
    -- "livré" = sold, mais aussi refunded (process_refund remet sold_at et
    -- sold_to_user_id à NULL alors que le client connaît le code) ;
    -- reserved = checkout en cours (ne pas toucher).
    count(*) filter (where status in ('sold', 'refunded') or sold_at is not null
                        or sold_to_user_id is not null)              as sold_count,
    count(*) filter (where status = 'reserved')                     as reserved_count,
    array_agg(id              order by created_at, id)              as ids,
    array_agg(code            order by created_at, id)              as raw_codes,
    -- représentation hexadécimale UTF-8 : rend visibles les caractères invisibles
    array_agg(encode(convert_to(code, 'UTF8'), 'hex') order by created_at, id) as raw_codes_hex,
    array_agg(product_id      order by created_at, id)              as product_ids,
    array_agg(status::text    order by created_at, id)              as statuses,
    array_agg(sold_at         order by created_at, id)              as sold_ats,
    array_agg(sold_to_user_id order by created_at, id)              as sold_to_user_ids,
    array_agg(created_at      order by created_at, id)              as created_ats
  from normalized
  group by norm_code
  having count(*) > 1
)
select
  case
    when sold_count >= 2 then 'CRITIQUE : vendu plusieurs fois (fraude / litige probable)'
    when sold_count = 1  then 'un exemplaire vendu : traiter les autres'
    else 'aucun exemplaire vendu'
  end as severity,
  *
from groups
order by sold_count desc, occurrences desc, norm_code;


-- ------------------------------------------------------------
-- Requête 2 : codes vides ou composés uniquement de blancs / séparateurs
-- (bloquent aussi la migration via la contrainte check)
-- ------------------------------------------------------------
select
  gc.id,
  encode(convert_to(gc.code, 'UTF8'), 'hex') as raw_code_hex,
  gc.product_id,
  gc.status,
  gc.sold_at,
  gc.created_at
from public.gift_codes gc
where regexp_replace(
        gc.code,
        '[\u0009-\u000D\u0020\u0085\u00A0\u1680\u180E\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180D\u200E\u200F\u202A-\u202E\u2061-\u2064\u2066-\u2069\u3164\uFE00-\uFE0F\uFFA0\U000E0000-\U000E007F\u002D\u005F\u002E\u00B7\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]',
        '',
        'g'
      ) = '';


-- ------------------------------------------------------------
-- Requête 3 (optionnelle) : détail des commandes liées aux doublons
-- ------------------------------------------------------------
with normalized as (
  select
    gc.id,
    translate(
      regexp_replace(
        gc.code,
        '[\u0009-\u000D\u0020\u0085\u00A0\u1680\u180E\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180D\u200E\u200F\u202A-\u202E\u2061-\u2064\u2066-\u2069\u3164\uFE00-\uFE0F\uFFA0\U000E0000-\U000E007F\u002D\u005F\u002E\u00B7\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]',
        '',
        'g'
      ),
      'abcdefghijklmnopqrstuvwxyz',
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    ) as norm_code
  from public.gift_codes gc
),
dup as (
  select n.id, n.norm_code
  from normalized n
  where n.norm_code in (
    select norm_code from normalized group by norm_code having count(*) > 1
  )
)
select
  dup.norm_code,
  gc.id            as gift_code_id,
  gc.status,
  gc.sold_at,
  p.id             as purchase_id,
  p.status         as purchase_status,
  p.customer_name,
  p.customer_email,
  p.created_at     as purchase_created_at
from dup
join public.gift_codes gc        on gc.id = dup.id
left join public.purchase_items pi on pi.gift_code_id = gc.id
left join public.purchases p       on p.id = pi.purchase_id
order by dup.norm_code, gc.created_at, p.created_at;


-- ------------------------------------------------------------
-- Requête 4 (revue sécurité 30/10/2026) : codes contenant un caractère hors
-- ASCII imprimable (homoglyphe cyrillique / grec, lettres pleine chasse,
-- invisibles non couverts...). Ils échappent à la normalisation : comparer à
-- la main avec les autres codes du même produit. L'API refuse désormais ces
-- caractères à l'ajout.
-- ------------------------------------------------------------
select
  gc.id,
  gc.code,
  encode(convert_to(gc.code, 'UTF8'), 'hex') as raw_code_hex,
  gc.product_id,
  gc.status,
  gc.created_at
from public.gift_codes gc
where gc.code ~ '[^ -~]'
order by gc.product_id, gc.created_at;
