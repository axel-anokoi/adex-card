-- ============================================================
-- 20261203100100_restrict_client_writes_purchases.sql
-- Correctif S4 (revue F-4, F-3) : commandes fictives et écritures client.
--
-- Constat :
--   - policy "purchases_insert_own" : tout compte authentifié pouvait
--     insérer une commande au statut 'paid', avec montant et
--     customer_email arbitraires (faux CA, puis relais d'email via le
--     renvoi des codes) ;
--   - policy "cart_reservations_owner" en FOR ALL : insertion de
--     réservations à durée infinie, modification de purchase_id ou
--     d'expires_at ;
--   - policy "refunds_owner_insert" : demande de remboursement possible
--     sur la commande d'un autre client, avec des champs admin remplis.
--
-- Règle appliquée : seuls le service_role (route handlers serveur avec
-- le client admin) et les fonctions SECURITY DEFINER créent une commande
-- ou la passent en 'paid'. Les rôles clients (anon, authenticated) ne
-- gardent que la lecture (RLS) ; un administrateur connecté peut encore
-- changer le statut d'une commande, sauf vers 'paid' ou 'pending', et ne
-- peut modifier aucune autre colonne.
--
-- Migration idempotente ; auto-contrôle en fin de fichier.
-- Retour arrière : voir en fin de fichier.
-- ============================================================


-- ----------------------------------------------------------
-- 1. purchases : plus aucune insertion ni suppression côté client
-- ----------------------------------------------------------

DROP POLICY IF EXISTS "purchases_insert_own" ON public.purchases;

REVOKE INSERT, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.purchases FROM PUBLIC, anon, authenticated;
-- anon n'a aucune policy UPDATE ; on retire quand même le privilège.
REVOKE UPDATE ON public.purchases FROM PUBLIC, anon;
-- authenticated garde SELECT (policy purchases_read_own) et UPDATE
-- (policy purchases_update_admin, admins uniquement), encadré par le
-- trigger ci-dessous.


-- ----------------------------------------------------------
-- 2. Garde en base : écritures des rôles clients sur purchases
--    Fonction volontairement SANS SECURITY DEFINER : current_user est
--    le rôle qui exécute l'ordre SQL.
--      - via PostgREST avec un JWT client : 'anon' ou 'authenticated' ;
--      - via le client admin : 'service_role' ;
--      - depuis une fonction SECURITY DEFINER (finalize_purchase,
--        checkout_reserve_codes, cancel_purchase, process_refund,
--        purge_expired_reservations) : le propriétaire ('postgres').
-- ----------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_guard_purchases_client_writes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  -- Colonnes qu'un administrateur connecté (rôle authenticated) peut
  -- modifier. Tout le reste (montants, user_id, email client,
  -- références de paiement, remise, jeton d'accès...) est figé.
  c_client_writable CONSTANT text[] := ARRAY['status', 'updated_at'];
BEGIN
  IF current_user::text NOT IN ('anon', 'authenticated') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'purchases_client_insert_forbidden'
      USING ERRCODE = '42501',
            DETAIL  = 'Les commandes sont créées uniquement par le serveur (checkout).';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'purchases_client_delete_forbidden'
      USING ERRCODE = '42501';
  END IF;

  -- UPDATE
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status IN ('paid', 'pending') THEN
    RAISE EXCEPTION 'purchases_status_transition_forbidden'
      USING ERRCODE = '42501',
            DETAIL  = format('Passage en %s réservé au serveur (paiement vérifié).', NEW.status);
  END IF;

  IF (to_jsonb(NEW) - c_client_writable) IS DISTINCT FROM (to_jsonb(OLD) - c_client_writable) THEN
    RAISE EXCEPTION 'purchases_protected_columns'
      USING ERRCODE = '42501',
            DETAIL  = 'Seul le statut d''une commande est modifiable par un administrateur connecté.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_purchases_client_writes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_purchases_client_writes ON public.purchases;
CREATE TRIGGER trg_guard_purchases_client_writes
BEFORE INSERT OR UPDATE OR DELETE ON public.purchases
FOR EACH ROW EXECUTE FUNCTION public.fn_guard_purchases_client_writes();


-- ----------------------------------------------------------
-- 3. purchase_items : écriture admin via RLS ; rien pour anon
-- ----------------------------------------------------------

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.purchase_items FROM PUBLIC, anon;


-- ----------------------------------------------------------
-- 4. cart_reservations : lecture seule côté client
--    (les écritures passent par checkout_reserve_codes, finalize_purchase,
--    cancel_purchase et purge_expired_reservations, réservées au serveur)
-- ----------------------------------------------------------

DROP POLICY IF EXISTS "cart_reservations_owner" ON public.cart_reservations;
DROP POLICY IF EXISTS "cart_reservations_read_own" ON public.cart_reservations;
CREATE POLICY "cart_reservations_read_own"
ON public.cart_reservations
FOR SELECT
TO authenticated
USING (auth.uid() = user_id OR public.is_admin());

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.cart_reservations FROM PUBLIC, anon, authenticated;


-- ----------------------------------------------------------
-- 5. refund_requests : une demande ne porte que sur une commande payée
--    du demandeur, et ne peut pas préremplir les champs d'administration.
-- ----------------------------------------------------------

DROP POLICY IF EXISTS "refunds_owner_insert" ON public.refund_requests;
CREATE POLICY "refunds_owner_insert"
ON public.refund_requests
FOR INSERT
TO authenticated
WITH CHECK (
  auth.uid() = user_id
  AND status = 'pending'
  AND admin_note IS NULL
  AND reviewed_by IS NULL
  AND reviewed_at IS NULL
  AND stripe_refund_id IS NULL
  AND amount IS NULL
  AND EXISTS (
    SELECT 1
    FROM public.purchases p
    WHERE p.id = refund_requests.purchase_id
      AND p.user_id = auth.uid()
      AND p.status = 'paid'
  )
);

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.refund_requests FROM PUBLIC, anon;


-- ----------------------------------------------------------
-- 6. Auto-contrôle : la migration échoue (et tout est annulé) si un rôle
--    client garde un droit d'écriture interdit.
-- ----------------------------------------------------------

DO $$
DECLARE
  v_role text;
  v_priv text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH v_priv IN ARRAY ARRAY['INSERT', 'DELETE'] LOOP
      IF has_table_privilege(v_role, 'public.purchases', v_priv) THEN
        RAISE EXCEPTION 'restrict_client_writes: % garde % sur purchases', v_role, v_priv;
      END IF;
    END LOOP;
    FOREACH v_priv IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE'] LOOP
      IF has_table_privilege(v_role, 'public.cart_reservations', v_priv) THEN
        RAISE EXCEPTION 'restrict_client_writes: % garde % sur cart_reservations', v_role, v_priv;
      END IF;
    END LOOP;
  END LOOP;

  IF has_table_privilege('anon', 'public.purchases', 'UPDATE') THEN
    RAISE EXCEPTION 'restrict_client_writes: anon garde UPDATE sur purchases';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename  = 'purchases'
      AND cmd IN ('INSERT', 'ALL')
      AND roles && ARRAY['anon', 'authenticated', 'public']::name[]
      AND policyname <> 'purchases_update_admin'
  ) THEN
    RAISE EXCEPTION 'restrict_client_writes: une policy INSERT/ALL client subsiste sur purchases';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_guard_purchases_client_writes'
      AND tgrelid = 'public.purchases'::regclass
  ) THEN
    RAISE EXCEPTION 'restrict_client_writes: trigger de garde absent';
  END IF;
END;
$$;


-- ----------------------------------------------------------
-- PLAN DE RETOUR ARRIÈRE (ne pas exécuter sauf décision explicite)
-- Un retour arrière ROUVRE S4 (commandes 'paid' fictives). Aucun code
-- applicatif n'écrit dans purchases ou cart_reservations avec le client
-- de session, hormis le changement de statut admin (toujours permis).
--
--   DROP TRIGGER IF EXISTS trg_guard_purchases_client_writes ON public.purchases;
--   DROP FUNCTION IF EXISTS public.fn_guard_purchases_client_writes();
--   CREATE POLICY "purchases_insert_own" ON public.purchases
--     FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
--   GRANT INSERT ON public.purchases TO authenticated;
--   DROP POLICY IF EXISTS "cart_reservations_read_own" ON public.cart_reservations;
--   CREATE POLICY "cart_reservations_owner" ON public.cart_reservations
--     FOR ALL TO authenticated
--     USING (auth.uid() = user_id OR public.is_admin())
--     WITH CHECK (auth.uid() = user_id OR public.is_admin());
--   GRANT INSERT, UPDATE, DELETE ON public.cart_reservations TO authenticated;
--   DROP POLICY IF EXISTS "refunds_owner_insert" ON public.refund_requests;
--   CREATE POLICY "refunds_owner_insert" ON public.refund_requests
--     FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
-- ----------------------------------------------------------
