-- ============================================================
-- 20261203100000_purchase_access_token.sql
-- Correctif S3 : lecture des codes via /api/purchases/[id] par
-- quiconque connaît l'UUID de la commande.
--
-- La route exige désormais une preuve d'accès :
--   - soit la session Supabase du propriétaire (purchases.user_id) ;
--   - soit un jeton aléatoire de 256 bits remis au navigateur qui a fait
--     le checkout, dans un cookie httpOnly limité au chemin
--     /api/purchases/<id>. Seul le hash SHA-256 (hex) du jeton est stocké.
--
-- Ajoute aussi l'horodatage du dernier renvoi d'email des codes, pour
-- limiter la fréquence des renvois (anti-relais d'emails).
--
-- Migration additive et idempotente. Aucune donnée existante modifiée.
-- Retour arrière : voir en fin de fichier.
-- ============================================================

ALTER TABLE public.purchases
  ADD COLUMN IF NOT EXISTS access_token_hash        text,
  ADD COLUMN IF NOT EXISTS codes_email_last_sent_at timestamptz;

COMMENT ON COLUMN public.purchases.access_token_hash IS
  'SHA-256 (hex) du jeton d''accès invité posé en cookie httpOnly au checkout. Jamais le jeton en clair.';
COMMENT ON COLUMN public.purchases.codes_email_last_sent_at IS
  'Dernier renvoi de l''email des codes via /api/purchases/[id]/resend-email (limitation de fréquence).';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'purchases_access_token_hash_format'
  ) THEN
    ALTER TABLE public.purchases
      ADD CONSTRAINT purchases_access_token_hash_format
      CHECK (access_token_hash IS NULL OR access_token_hash ~ '^[0-9a-f]{64}$');
  END IF;
END;
$$;

-- ----------------------------------------------------------
-- PLAN DE RETOUR ARRIÈRE (ne pas exécuter sauf décision explicite)
-- À faire APRÈS avoir redéployé un code qui n'utilise plus ces colonnes,
-- sinon le checkout et /api/purchases/[id] échouent.
--
--   ALTER TABLE public.purchases DROP CONSTRAINT IF EXISTS purchases_access_token_hash_format;
--   ALTER TABLE public.purchases DROP COLUMN IF EXISTS access_token_hash;
--   ALTER TABLE public.purchases DROP COLUMN IF EXISTS codes_email_last_sent_at;
-- ----------------------------------------------------------
