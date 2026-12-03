-- ============================================================
-- 20261203100400_users_email_client_guard.sql
-- PROPOSITION (revue sécurité du 03/12/2026, constat R-S2-01). NON APPLIQUÉE.
--
-- Constat : la policy users_update_self_safe (20260513130120) fige role et
-- is_blocked mais laisse un client modifier public.users.email de son
-- propre profil (PATCH /rest/v1/users?id=eq.<soi> avec la clé anon et son
-- JWT). Or le checkout invité (src/app/api/checkout/route.ts) rattache la
-- commande au compte dont public.users.email = email saisi. Un attaquant
-- qui « réserve » l'email d'une future cliente (adresse encore absente de
-- users) récupère ses commandes invitées : il en devient propriétaire
-- (purchases.user_id), lit ses codes via la RLS gift_codes_read_own ou
-- /api/purchases/[id], et consomme ses quotas de réservation.
--
-- Aucun écran de l'application ne modifie public.users.email (profil :
-- nom, prénoms ; admin : nom, prénoms, téléphone, is_blocked ; l'email
-- est synchronisé depuis auth.users par handle_auth_user_updated, fonction
-- SECURITY DEFINER exécutée en postgres, donc non concernée).
--
-- Correctif : trigger de garde (même principe que
-- fn_guard_purchases_client_writes) qui refuse aux rôles clients toute
-- modification de id et email. Idempotente.
-- ============================================================

CREATE OR REPLACE FUNCTION public.fn_guard_users_client_writes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user::text NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.email IS DISTINCT FROM OLD.email THEN
    RAISE EXCEPTION 'users_protected_columns'
      USING ERRCODE = '42501',
            DETAIL  = 'L''email du profil est synchronisé depuis l''authentification et ne peut pas être modifié ici.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_users_client_writes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_users_client_writes ON public.users;
CREATE TRIGGER trg_guard_users_client_writes
BEFORE UPDATE ON public.users
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_users_client_writes();

-- anon n'a aucune raison d'écrire dans users
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.users FROM PUBLIC, anon;
-- un client ne crée ni ne supprime de profil (trigger on_auth_user_created)
REVOKE INSERT, DELETE, TRUNCATE ON public.users FROM authenticated;

-- ----------------------------------------------------------
-- PLAN DE RETOUR ARRIÈRE (ne pas exécuter sauf décision explicite)
--   DROP TRIGGER IF EXISTS trg_guard_users_client_writes ON public.users;
--   DROP FUNCTION IF EXISTS public.fn_guard_users_client_writes();
-- ----------------------------------------------------------
