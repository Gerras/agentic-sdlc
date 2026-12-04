-- Plan and Implement share the dispatch identity and one-artifact result shape.
-- SQLite renames the existing tables in place, preserving their rows and constraints.
ALTER TABLE workflow_plan_results RENAME TO workflow_stage_results;
ALTER TABLE workflow_plan_failures RENAME TO workflow_stage_failures;

PRAGMA user_version = 6;
