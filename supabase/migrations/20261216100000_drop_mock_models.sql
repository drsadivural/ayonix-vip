-- The Models page listed three face models that never existed: mock entries
-- seeded with the model registry (20260308011337_...), with made-up benchmark
-- numbers, two of them ArcFace (AF-R100, AF-R50). No server runs them, and
-- recognition never reads the registry: the functions use the server's own
-- engine. So the page described an engine that is not there.
--
-- Remove them, but only while they are exactly the seed (same id, name and
-- mock hash): a model someone has since edited, or added, stays. The seeded
-- global assignment goes with them (model_assignments: on delete cascade).
delete from public.model_registry
where (id, model_name, metrics ->> 'hash') in (
  ('00000000-0000-0000-0000-000000000001'::uuid, 'AF-R100', 'a7b3c9d2e1f0'),
  ('00000000-0000-0000-0000-000000000002'::uuid, 'AF-R50', 'f4e5d6c7b8a9'),
  ('00000000-0000-0000-0000-000000000003'::uuid, 'CosFace-R34', 'c1d2e3f4a5b6')
);
