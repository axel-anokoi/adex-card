-- ============================================================
-- 20261203100300_is_admin_security_definer.sql
-- PROPOSITION (revue sécurité du 03/12/2026, point O-1). NON APPLIQUÉE.
-- À appliquer seulement après validation du PO et vérification en
-- production :
--   SELECT prosecdef, proconfig, pg_get_functiondef(oid)
--   FROM pg_proc WHERE proname = 'is_admin' AND pronamespace = 'public'::regnamespace;
-- Si prosecdef = true en production, cette migration ne fait que
-- figer le search_path (sans effet fonctionnel).
--
-- Constat : public.is_admin() (20260513125828_rls_1.sql) est une fonction
-- SQL SECURITY INVOKER qui lit public.users. Or la RLS de public.users
-- (policy users_admin_all) appelle elle-même is_admin(). Selon le plan
-- choisi par Postgres (parcours séquentiel sur une petite table), chaque
-- ligne de users autre que celle de l'appelant réévalue is_admin(), qui
-- relit users, etc. : erreur « stack depth limit exceeded ». Reproduit
-- sur PGlite par dev-backend-data. Échec « fermé » (erreur, pas d'accès
-- accordé), donc un risque de disponibilité, pas une fuite.
--
-- Correctif : SECURITY DEFINER (le propriétaire, postgres, n'est pas
-- soumis à la RLS de users, puisque la table n'est pas en FORCE RLS),
-- search_path vide et noms qualifiés. La fonction ne dépend que de
-- auth.uid() : aucun paramètre contrôlé par l'appelant, donc pas
-- d'élévation de privilège possible via RPC (/rest/v1/rpc/is_admin ne
-- renvoie que le statut de l'appelant).
--
-- CREATE OR REPLACE conserve l'ACL existante (EXECUTE pour authenticated,
-- requis par les policies). Idempotente.
-- ============================================================

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users u
    WHERE u.id = auth.uid()
      AND u.role = 'admin'
      AND u.is_blocked = false
  );
$$;

-- Les policies sont évaluées avec les droits de l'appelant : authenticated
-- doit pouvoir exécuter la fonction.
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;

DO $$
BEGIN
  IF NOT (SELECT prosecdef FROM pg_proc
          WHERE oid = 'public.is_admin()'::regprocedure) THEN
    RAISE EXCEPTION 'is_admin_security_definer: la fonction n''est pas SECURITY DEFINER';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.is_admin()', 'EXECUTE') THEN
    RAISE EXCEPTION 'is_admin_security_definer: authenticated n''a pas EXECUTE';
  END IF;
END;
$$;

-- ----------------------------------------------------------
-- PLAN DE RETOUR ARRIÈRE (ne pas exécuter sauf décision explicite)
--   CREATE OR REPLACE FUNCTION public.is_admin()
--   RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER
--   SET search_path = public
--   AS $f$ select exists (select 1 from public.users u
--          where u.id = auth.uid() and u.role = 'admin' and u.is_blocked = false); $f$;
-- ----------------------------------------------------------
