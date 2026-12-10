# ADR 0005: Side-effect ledger for exactly-once intent
Status: accepted. Each side-effecting step writes `pending` before and `done` after. After a crash a `pending` effect is
checked by its postcondition; when unknown, the run stops for a person rather than risk a duplicate booking or payment.
