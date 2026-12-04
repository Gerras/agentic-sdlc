CREATE TABLE workflow_artifacts (
  digest TEXT PRIMARY KEY NOT NULL,
  bytes BLOB NOT NULL
) STRICT;

CREATE TABLE workflow_plan_results (
  run_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  result_json TEXT NOT NULL CHECK (json_valid(result_json)),
  artifact_digest TEXT NOT NULL REFERENCES workflow_artifacts (digest),
  PRIMARY KEY (run_id, attempt_id),
  FOREIGN KEY (run_id, attempt_id) REFERENCES workflow_dispatch_intents (run_id, attempt_id)
) STRICT;

PRAGMA user_version = 4;
