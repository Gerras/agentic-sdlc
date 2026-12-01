CREATE TABLE policy_events (
  run_id TEXT NOT NULL REFERENCES runs (run_id),
  version INTEGER NOT NULL CHECK (version > 0),
  event_json TEXT NOT NULL CHECK (json_valid(event_json)),
  PRIMARY KEY (run_id, version)
) STRICT;

PRAGMA user_version = 2;
