-- Archivage non destructif des commandes existantes.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ NULL;

-- Accélère les listes de commandes actives et archivées sans toucher aux RLS.
CREATE INDEX IF NOT EXISTS orders_archived_at_idx
  ON public.orders (archived_at);
