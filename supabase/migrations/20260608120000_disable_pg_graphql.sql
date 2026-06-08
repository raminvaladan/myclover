-- Disable the auto-generated GraphQL API (pg_graphql).
-- The app uses PostgREST (supabase-js) + the NestJS API exclusively and never
-- calls /graphql/v1, so dropping pg_graphql removes an unused attack surface and
-- clears the ~31 "GraphQL schema exposure" advisor warnings (lints 0026/0027).
-- Reversible: `create extension pg_graphql;` re-enables it.
drop extension if exists pg_graphql;
