-- watchlist-api lists items with their person (persons!inner(...)), which
-- PostgREST resolves through a foreign key the watchlist migration never
-- created; without it the Watchlist page fails with "Could not find a
-- relationship between 'watchlist_items' and 'persons'".
--
-- An item for a person that no longer exists can never be shown or match,
-- so those go first; deleting a person now takes their items with them.
DELETE FROM public.watchlist_items w
WHERE NOT EXISTS (SELECT 1 FROM public.persons p WHERE p.id = w.person_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.watchlist_items'::regclass
      AND contype = 'f'
      AND confrelid = 'public.persons'::regclass
  ) THEN
    ALTER TABLE public.watchlist_items
      ADD CONSTRAINT watchlist_items_person_id_fkey
      FOREIGN KEY (person_id) REFERENCES public.persons(id) ON DELETE CASCADE;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
