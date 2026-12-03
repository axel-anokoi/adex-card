-- ============================================================
-- Migration : dédoublonnage des gift_codes + traçabilité de l'ajout
-- ============================================================
--
-- PRÉREQUIS (obligatoire, en lecture seule) :
--   Exécuter d'abord supabase/sql/detect_duplicate_gift_codes.sql sur la base
--   cible. Si des doublons (au sens normalisé) existent, cette migration
--   s'arrête volontairement (RAISE EXCEPTION) : aucun code n'est supprimé ni
--   modifié automatiquement. Traiter les doublons à la main (procédure décrite
--   dans le fichier de détection), puis relancer la migration.
--
-- Contenu :
--   1. Fonctions public.normalize_gift_code(text) et public.clean_gift_code(text)
--   2. Garde-fou : détection des doublons normalisés et des codes vides
--   3. Colonne générée code_normalized + index unique + check non vide
--   4. Trigger BEFORE INSERT / UPDATE OF code : trim Unicode du code stocké
--   5. Colonne created_by (admin ayant ajouté le code) + index + trigger
--   6. Garde-fou anti-revente (sold / refunded -> available / reserved)
--   7. Audit dédié gift_codes (INSERT + UPDATE), code masqué + empreinte
--
-- Toute la migration s'exécute dans une transaction (comportement par défaut
-- de la CLI Supabase) : en cas d'échec, rien n'est appliqué.
--
-- Normalisation (doit rester STRICTEMENT identique à normalizeGiftCode()
-- dans src/lib/gift-codes.ts) :
--   - suppression, n'importe où dans la chaîne, des blancs ASCII
--     (U+0009 à U+000D, U+0020) et des blancs / invisibles Unicode :
--     U+0085, U+00A0, U+1680, U+180E, U+2000 à U+200D (dont zero-width
--     space / non-joiner / joiner), U+2028, U+2029, U+202F, U+205F, U+2060,
--     U+3000, U+FEFF (BOM) ;
--     + (revue sécurité du 30/10/2026) U+00AD (trait d'union conditionnel),
--     U+034F, U+061C, U+115F, U+1160, U+17B4, U+17B5, U+180B à U+180D,
--     U+200E, U+200F, U+202A à U+202E, U+2061 à U+2064, U+2066 à U+2069,
--     U+3164, U+FE00 à U+FE0F, U+FFA0, U+E0000 à U+E007F (tags) ;
--     (l'API refuse en plus tout caractère hors ASCII imprimable, cf.
--     FORBIDDEN_CHARS dans src/lib/gift-codes.ts) ;
--   - passage en majuscules des lettres ASCII a-z uniquement (translate), pour
--     un résultat indépendant de la locale / collation et identique au code TS.
--   - (décision PO du 30/10/2026 : « AB-CD » et « ABCD » sont le même code)
--     suppression des séparateurs, n'importe où : U+002D (tiret), U+005F
--     (souligné), U+002E (point), U+00B7 (point médian), U+2010 à U+2015
--     (traits d'union et tirets Unicode), U+2212 (signe moins), U+FE58,
--     U+FE63, U+FF0D. Le code stocké garde ses séparateurs tels que saisis ;
--     seule la clé code_normalized les ignore. Une clé vide (ex. « --- »)
--     est refusée par la contrainte gift_codes_code_normalized_not_empty.
--     Le « / » n'est PAS ignoré (non demandé ; à trancher si besoin).
--   - clean_gift_code (valeur stockée) ne retire que les blancs en bordure.
--
-- Les codes existants ne sont PAS réécrits (pas de trim rétroactif) : seule
-- leur valeur normalisée est calculée. Les codes existants ont created_by NULL
-- (ajout non traçable avant cette migration).
--
-- PLAN DE RETOUR ARRIÈRE (à exécuter manuellement si nécessaire) :
--   drop trigger if exists trg_audit_gift_codes on public.gift_codes;
--   create trigger trg_audit_gift_codes after update of status on public.gift_codes
--     for each row execute function public.fn_audit_log();
--   drop function if exists public.fn_audit_gift_codes();
--   drop function if exists public.gift_code_audit_payload(jsonb);
--   drop trigger if exists trg_gift_codes_guard_resale on public.gift_codes;
--   drop function if exists public.fn_gift_codes_guard_resale();
--   drop trigger if exists trg_gift_codes_set_created_by on public.gift_codes;
--   drop function if exists public.fn_gift_codes_set_created_by();
--   drop trigger if exists trg_gift_codes_clean_code on public.gift_codes;
--   drop function if exists public.fn_gift_codes_clean_code();
--   alter table public.gift_codes drop constraint if exists gift_codes_code_normalized_not_empty;
--   drop index if exists public.uq_gift_codes_code_normalized;
--   drop index if exists public.idx_gift_codes_created_by;
--   alter table public.gift_codes drop column if exists code_normalized;
--   alter table public.gift_codes drop column if exists created_by;   -- perte de la traçabilité
--   drop function if exists public.clean_gift_code(text);
--   drop function if exists public.normalize_gift_code(text);
--   (les lignes d'audit 'insert' déjà écrites dans audit_logs sont conservées)
-- ============================================================

-- Revue sécurité 30/10/2026 : l'ajout de la colonne générée réécrit la table
-- sous verrou ACCESS EXCLUSIVE (bloque aussi le checkout). Ne pas rester en
-- file d'attente derrière une transaction longue : échouer vite et relancer
-- en heure creuse. Sans effet (simple avertissement) hors transaction.
set local lock_timeout = '10s';


-- ----------------------------------------------------------
-- 1. Fonctions de normalisation
-- ----------------------------------------------------------

-- Clé d'unicité : supprime tous les blancs (y compris Unicode) puis met en
-- majuscules les lettres ASCII. IMMUTABLE (requis pour une colonne générée).
-- ATTENTION : si cette fonction est modifiée plus tard, les valeurs stockées
-- de code_normalized ne sont PAS recalculées automatiquement ; il faudra
-- forcer un recalcul (update public.gift_codes set code = code;) après
-- vérification de l'absence de nouveaux doublons.
create or replace function public.normalize_gift_code(p_code text)
returns text
language sql
immutable
strict
parallel safe
set search_path = ''
as $$
  select pg_catalog.translate(
    pg_catalog.regexp_replace(
      p_code,
      '[\u0009-\u000D\u0020\u0085\u00A0\u1680\u180E\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180D\u200E\u200F\u202A-\u202E\u2061-\u2064\u2066-\u2069\u3164\uFE00-\uFE0F\uFFA0\U000E0000-\U000E007F\u002D\u005F\u002E\u00B7\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]',
      '',
      'g'
    ),
    'abcdefghijklmnopqrstuvwxyz',
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  );
$$;

comment on function public.normalize_gift_code(text) is
  'Clé d''unicité des gift_codes : suppression de tous les blancs (ASCII et Unicode, BOM, zero-width) puis majuscules ASCII. Doit rester identique à normalizeGiftCode() (src/lib/gift-codes.ts).';

-- Valeur stockée : trim des blancs (y compris Unicode) en début et fin
-- uniquement ; la casse et les espaces internes sont conservés pour
-- l'affichage au client.
create or replace function public.clean_gift_code(p_code text)
returns text
language sql
immutable
strict
parallel safe
set search_path = ''
as $$
  select pg_catalog.regexp_replace(
    p_code,
    '^[\u0009-\u000D\u0020\u0085\u00A0\u1680\u180E\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180D\u200E\u200F\u202A-\u202E\u2061-\u2064\u2066-\u2069\u3164\uFE00-\uFE0F\uFFA0\U000E0000-\U000E007F]+|[\u0009-\u000D\u0020\u0085\u00A0\u1680\u180E\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180D\u200E\u200F\u202A-\u202E\u2061-\u2064\u2066-\u2069\u3164\uFE00-\uFE0F\uFFA0\U000E0000-\U000E007F]+$',
    '',
    'g'
  );
$$;

comment on function public.clean_gift_code(text) is
  'Trim des blancs ASCII et Unicode en début et fin de code. Doit rester identique à cleanGiftCode() (src/lib/gift-codes.ts).';


-- ----------------------------------------------------------
-- 2. Garde-fou : aucun doublon normalisé ni code vide existant
--    (aucune suppression automatique)
-- ----------------------------------------------------------
do $$
declare
  v_groups integer;
  v_rows   integer;
  v_empty  integer;
begin
  select count(*), coalesce(sum(n), 0)
    into v_groups, v_rows
  from (
    select count(*) as n
    from public.gift_codes
    group by public.normalize_gift_code(code)
    having count(*) > 1
  ) d;

  if v_groups > 0 then
    raise exception
      'gift_codes : % groupe(s) de codes en doublon après normalisation (% lignes concernées). Migration interrompue, aucune donnée modifiée.',
      v_groups, v_rows
      using hint = 'Exécuter supabase/sql/detect_duplicate_gift_codes.sql, traiter chaque groupe à la main (jamais un exemplaire vendu), puis relancer la migration.';
  end if;

  select count(*) into v_empty
  from public.gift_codes
  where public.normalize_gift_code(code) = '';

  if v_empty > 0 then
    raise exception
      'gift_codes : % code(s) vide(s) ou composé(s) uniquement de blancs. Migration interrompue, aucune donnée modifiée.',
      v_empty
      using hint = 'Voir la seconde requête de supabase/sql/detect_duplicate_gift_codes.sql.';
  end if;
end $$;


-- ----------------------------------------------------------
-- 3. Colonne générée + unicité + code non vide
-- ----------------------------------------------------------
alter table public.gift_codes
  add column if not exists code_normalized text
  generated always as (public.normalize_gift_code(code)) stored;

create unique index if not exists uq_gift_codes_code_normalized
  on public.gift_codes (code_normalized);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'gift_codes_code_normalized_not_empty'
      and conrelid = 'public.gift_codes'::regclass
  ) then
    alter table public.gift_codes
      add constraint gift_codes_code_normalized_not_empty
      check (code_normalized <> '');
  end if;
end $$;


-- ----------------------------------------------------------
-- 4. Trim Unicode du code stocké (insert et modification du code)
--    La colonne générée est calculée APRÈS les triggers BEFORE.
-- ----------------------------------------------------------
create or replace function public.fn_gift_codes_clean_code()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.code := public.clean_gift_code(new.code);
  return new;
end;
$$;

drop trigger if exists trg_gift_codes_clean_code on public.gift_codes;
create trigger trg_gift_codes_clean_code
before insert or update of code on public.gift_codes
for each row execute function public.fn_gift_codes_clean_code();


-- ----------------------------------------------------------
-- 5. Traçabilité : created_by
-- ----------------------------------------------------------
-- Colonne ajoutée SANS défaut puis défaut posé ensuite : les lignes existantes
-- restent à NULL (ajout non traçable), sans réécriture évaluant auth.uid().
alter table public.gift_codes
  add column if not exists created_by uuid
  references public.users(id) on delete set null;

alter table public.gift_codes
  alter column created_by set default auth.uid();

create index if not exists idx_gift_codes_created_by
  on public.gift_codes (created_by);

comment on column public.gift_codes.created_by is
  'Utilisateur (admin) ayant ajouté le code. NULL pour les codes créés avant la migration 20261030000000 ou par un processus sans session (service_role).';

-- Garantit que created_by reflète l'utilisateur authentifié (impossible de
-- l'usurper depuis l'API) et qu'il ne peut pas être réattribué ensuite.
-- Le passage à NULL n'est permis que lorsque le créateur n'existe plus dans
-- public.users (FK on delete set null) : un admin ne peut pas effacer
-- silencieusement la traçabilité d'un code (revue sécurité du 30/10/2026).
create or replace function public.fn_gift_codes_set_created_by()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- Session utilisateur : toujours l'utilisateur authentifié.
    -- Sans session (service_role, SQL editor, script) : NULL forcé, la valeur
    -- fournie est ignorée (revue sécurité F1 : impossible d'attribuer un code
    -- à un autre admin). Un code ajouté par script n'est donc pas attribué.
    new.created_by := auth.uid();
  elsif new.created_by is distinct from old.created_by then
    if new.created_by is null
       and not exists (select 1 from public.users u where u.id = old.created_by) then
      null; -- effacement par la FK (créateur supprimé) : autorisé
    else
      new.created_by := old.created_by;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_gift_codes_set_created_by on public.gift_codes;
create trigger trg_gift_codes_set_created_by
before insert or update of created_by on public.gift_codes
for each row execute function public.fn_gift_codes_set_created_by();


-- ----------------------------------------------------------
-- 6. Garde-fou anti-revente : un code livré (sold / refunded) ne peut pas
--    revenir en 'available' ou 'reserved'.
--    Vérifié le 30/10/2026 : aucune fonction existante ne fait légitimement
--    ces transitions. Les seules transitions de status en base sont :
--      available -> reserved  (handle_cart_reservation_insert, checkout_reserve_codes)
--      reserved  -> available (trigger trg_cart_reservation_delete, appelé par
--                              purge_expired_reservations / cancel_purchase,
--                              filtré sur status = 'reserved')
--      reserved  -> sold      (finalize_purchase)
--      sold      -> refunded  (process_refund)
--    Exception volontaire et tracée (décision PO) : dans la même transaction,
--      set local app.allow_code_resale = 'on';
--    Ce paramètre n'est pas positionnable via l'API PostgREST (set_config
--    n'est pas exposé) ; il s'applique aussi au service_role.
--    L'écriture de 'sold' sans acheteur est déjà refusée par les contraintes
--    gift_codes_sold_requires_sold_at / gift_codes_sold_requires_buyer.
-- ----------------------------------------------------------
create or replace function public.fn_gift_codes_guard_resale()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status in ('sold', 'refunded')
     and new.status in ('available', 'reserved')
     and coalesce(pg_catalog.current_setting('app.allow_code_resale', true), '') <> 'on' then
    raise exception 'gift_code_resale_forbidden'
      using errcode = 'P0001',
            detail  = pg_catalog.format('%s -> %s', old.status, new.status),
            hint    = 'Remise en vente d''un code livré interdite. Exception tracée : set local app.allow_code_resale = ''on'' dans la même transaction.';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_gift_codes_guard_resale on public.gift_codes;
create trigger trg_gift_codes_guard_resale
before update of status on public.gift_codes
for each row execute function public.fn_gift_codes_guard_resale();


-- ----------------------------------------------------------
-- 7. Audit dédié gift_codes, sans code en clair
--    (enum audit_action contient bien 'insert')
--    Revue sécurité M3 : old_data / new_data ne contiennent plus le code ;
--    'code' est masqué ('****' + au plus 4 derniers caractères, jamais plus de
--    la moitié du code), 'code_normalized' est retiré et remplacé par
--    'code_sha256' = 16 premiers caractères hexadécimaux du SHA-256 de la clé
--    normalisée (fonction native pg_catalog.sha256, PostgreSQL >= 11 : pas
--    besoin de pgcrypto). L'empreinte permet de rapprocher deux lignes d'audit
--    du même code sans le révéler (attention : un code très court reste
--    devinable par force brute).
--    fn_audit_log() reste inchangée pour les autres tables.
--    Les lignes d'audit déjà existantes (changements de status antérieurs à
--    cette migration) contiennent le code en clair et NE SONT PAS réécrites ;
--    une purge / un masquage rétroactif relève d'une décision PO (durée de
--    conservation de audit_logs, registre RGPD).
--    Revue sécurité 30/10/2026 : on journalise aussi toute modification du
--    texte du code, de l'acheteur ou du produit.
-- ----------------------------------------------------------
create or replace function public.gift_code_audit_payload(p_row jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when p_row is null then null
    else (p_row - 'code' - 'code_normalized')
      || pg_catalog.jsonb_build_object(
           'code',
           '****' || pg_catalog.right(
             p_row->>'code',
             least(4, pg_catalog.length(p_row->>'code') / 2)
           ),
           'code_sha256',
           pg_catalog.left(
             pg_catalog.encode(
               pg_catalog.sha256(
                 pg_catalog.convert_to(public.normalize_gift_code(p_row->>'code'), 'UTF8')
               ),
               'hex'
             ),
             16
           )
         )
  end;
$$;

create or replace function public.fn_audit_gift_codes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_logs (actor_id, action, table_name, record_id, old_data, new_data)
  values (
    auth.uid(),
    pg_catalog.lower(tg_op)::public.audit_action,
    tg_table_name,
    coalesce((case when tg_op <> 'DELETE' then new.id else null end), old.id),
    case when tg_op in ('UPDATE', 'DELETE') then public.gift_code_audit_payload(pg_catalog.to_jsonb(old)) else null end,
    case when tg_op in ('INSERT', 'UPDATE') then public.gift_code_audit_payload(pg_catalog.to_jsonb(new)) else null end
  );
  return coalesce(new, old);
end;
$$;

revoke all on function public.fn_audit_gift_codes() from public, anon, authenticated;

drop trigger if exists trg_audit_gift_codes on public.gift_codes;
create trigger trg_audit_gift_codes
after insert or update of status, code, sold_to_user_id, product_id on public.gift_codes
for each row execute function public.fn_audit_gift_codes();
