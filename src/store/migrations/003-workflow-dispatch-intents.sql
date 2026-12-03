-- Entry dispatches have a named graph entry. Later transitions can cite an accepted stage attempt.
CREATE TABLE workflow_dispatch_intents (
  run_id TEXT NOT NULL REFERENCES runs (run_id),
  cause_invocation_id TEXT NOT NULL CHECK (length(cause_invocation_id) > 0),
  entry_id TEXT CHECK (entry_id IS NULL OR length(trim(entry_id)) > 0),
  node_id TEXT NOT NULL CHECK (length(node_id) > 0),
  attempt_id TEXT NOT NULL CHECK (length(attempt_id) > 0 AND attempt_id <> cause_invocation_id),
  invocation_json TEXT NOT NULL CHECK (json_valid(invocation_json)),
  PRIMARY KEY (run_id, attempt_id)
) STRICT;

CREATE UNIQUE INDEX workflow_dispatch_intents_run_cause
  ON workflow_dispatch_intents (run_id, cause_invocation_id);

PRAGMA user_version = 3;
