-- One observed failure per leased execution of the original queued Plan.
CREATE TABLE workflow_plan_failures (
  run_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation > 0),
  status TEXT NOT NULL CHECK (status IN ('failed', 'invalid_output')),
  PRIMARY KEY (run_id, attempt_id, generation),
  FOREIGN KEY (run_id, attempt_id) REFERENCES workflow_dispatch_intents (run_id, attempt_id)
) STRICT;

PRAGMA user_version = 5;
