-- ============================================================
-- 20261203100800_audit_purchases_redaction.sql
-- Correctif S4-02 (revue du 03/12/2026) et S5-03 (hygiène).
--
-- S4-02 : fn_audit_log copiait to_jsonb(purchases) dans audit_logs, donc
-- activation_link (lien de récupération de mot de passe = secret) et
-- access_token_hash. On remplace le trigger d'audit de purchases par un
-- trigger dédié qui retire ces colonnes (même principe que l'audit dédié
-- de gift_codes sur la branche fix/gift-codes-dedup-search-dates ;
-- fn_audit_log n'est PAS modifiée, pour éviter tout conflit).
-- Les lignes d'audit existantes sont expurgées : la valeur du lien est
-- remplacée par '[redacted]' (la clé est conservée pour l'investigation).
-- Le code purge aussi purchases.activation_link après l'envoi de l'email
-- d'activation (webhook GeniusPay).
--
-- S5-03 : quand une réservation est supprimée sans achat, le code redevient
-- 'available' mais gardait sold_to_user_id (posé à la réservation) : on
-- l'efface. Analyse (script S2, req. 9 et 10) plus fiable.
--
-- Idempotente. Retour arrière : en fin de fichier.
-- ============================================================


-- ----------------------------------------------------------
-- 1. Audit dédié de purchases, sans secret
-- ----------------------------------------------------------

CREATE OR REPLACE FUNCTION public.purchase_audit_payload(p_row jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_row IS NULL THEN NULL
    ELSE (p_row - 'activation_link' - 'access_token_hash')
         || pg_catalog.jsonb_build_object(
              'activation_link_present', (p_row->>'activation_link') IS NOT NULL,
              'access_token_present',    (p_row->>'access_token_hash') IS NOT NULL
            )
  END;
$$;

CREATE OR REPLACE FUNCTION public.fn_audit_purchases()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.audit_logs (actor_id, action, table_name, record_id, old_data, new_data)
  VALUES (
    auth.uid(),
    pg_catalog.lower(TG_OP)::public.audit_action,
    TG_TABLE_NAME,
    COALESCE((CASE WHEN TG_OP <> 'DELETE' THEN NEW.id ELSE NULL END), OLD.id),
    CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN public.purchase_audit_payload(pg_catalog.to_jsonb(OLD)) ELSE NULL END,
    CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN public.purchase_audit_payload(pg_catalog.to_jsonb(NEW)) ELSE NULL END
  );
  RETURN COALESCE(NEW, OLD);
END;
$$;

REVOKE ALL ON FUNCTION public.fn_audit_purchases() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.purchase_audit_payload(jsonb) FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_audit_purchases ON public.purchases;
CREATE TRIGGER trg_audit_purchases
AFTER INSERT OR UPDATE OR DELETE ON public.purchases
FOR EACH ROW EXECUTE FUNCTION public.fn_audit_purchases();

-- Expurgation de l'historique (lien d'activation uniquement)
UPDATE public.audit_logs
SET old_data = CASE WHEN old_data ? 'activation_link' AND old_data->>'activation_link' IS NOT NULL
                    THEN jsonb_set(old_data, '{activation_link}', '"[redacted]"') ELSE old_data END,
    new_data = CASE WHEN new_data ? 'activation_link' AND new_data->>'activation_link' IS NOT NULL
                    THEN jsonb_set(new_data, '{activation_link}', '"[redacted]"') ELSE new_data END
WHERE table_name = 'purchases'
  AND ((old_data->>'activation_link') IS NOT NULL OR (new_data->>'activation_link') IS NOT NULL)
  AND COALESCE(old_data->>'activation_link', '') <> '[redacted]'
  AND COALESCE(new_data->>'activation_link', '') <> '[redacted]';


-- ----------------------------------------------------------
-- 2. S5-03 : libération d'un code = plus d'acheteur pressenti
-- ----------------------------------------------------------

CREATE OR REPLACE FUNCTION public.handle_cart_reservation_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Remettre disponible seulement si le code n'est pas déjà vendu
  UPDATE public.gift_codes
  SET status          = 'available',
      sold_to_user_id = NULL
  WHERE id = OLD.gift_code_id
    AND status = 'reserved';

  RETURN OLD;
END;
$$;


-- ----------------------------------------------------------
-- 3. Auto-contrôle
-- ----------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE t.tgrelid = 'public.purchases'::regclass
      AND t.tgname = 'trg_audit_purchases'
      AND p.proname = 'fn_audit_purchases'
  ) THEN
    RAISE EXCEPTION 'audit_purchases_redaction: trigger d''audit non remplacé';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.audit_logs
    WHERE table_name = 'purchases'
      AND (COALESCE(old_data->>'activation_link', '[redacted]') <> '[redacted]'
        OR COALESCE(new_data->>'activation_link', '[redacted]') <> '[redacted]')
  ) THEN
    RAISE EXCEPTION 'audit_purchases_redaction: un lien d''activation reste en clair dans audit_logs';
  END IF;
END;
$$;


-- ----------------------------------------------------------
-- PLAN DE RETOUR ARRIÈRE (ne pas exécuter sauf décision explicite)
-- L'expurgation de l'historique n'est pas réversible (voulu : secret).
--   DROP TRIGGER IF EXISTS trg_audit_purchases ON public.purchases;
--   CREATE TRIGGER trg_audit_purchases AFTER INSERT OR UPDATE OR DELETE
--     ON public.purchases FOR EACH ROW EXECUTE FUNCTION public.fn_audit_log();
--   DROP FUNCTION IF EXISTS public.fn_audit_purchases();
--   DROP FUNCTION IF EXISTS public.purchase_audit_payload(jsonb);
--   (handle_cart_reservation_delete : réappliquer la version de
--    20260513130247_cart_audit_notifications.sql)
-- ----------------------------------------------------------
