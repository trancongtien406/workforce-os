# ADR 0002: One SQLite file through node:sqlite
Status: accepted. Upstream already uses `node:sqlite`. A single WAL database with versioned migrations covers tasks,
audit, memory and workflows for a local-first product; no new database, queue or vector store is added. Revisit for
multi-tenant cloud hosting.
