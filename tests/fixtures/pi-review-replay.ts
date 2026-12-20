import assert from "node:assert/strict";
import type { Attempt } from "../../v2/attempt.js";
import type { AcceptedPlan } from "../../v2/bindings.js";
import { ReviewGate, ReviewTransition } from "../../v2/review.js";
import { missingScenario } from "./pi-script.js";

/** Replays actual Pi receipts against the same application decision boundary used by production. */
export function verifyReviewReplay(a: Attempt, b: Attempt, plan: AcceptedPlan) {
  const aReview = a.review;
  const bReview = b.review;
  assert.ok(aReview?.result && bReview?.result);
  // Exercise duplicate, conflicting and stale delivery at the same trusted gate with actual Pi receipts.
  const gate = new ReviewGate();
  const first = gate.accept(aReview.receipt.response, aReview.binding, plan.scenarios);
  assert.equal(first.kind, ReviewTransition.Repair);
  assert.ok(first.kind === ReviewTransition.Repair);
  assert.equal(first.result.finding.scenarioId, missingScenario);
  assert.equal(first.result.finding.candidateDigest, a.candidate.digest);
  assert.deepEqual(first.result, aReview.result);
  assert.equal(
    gate.accept(aReview.receipt.response, aReview.binding, plan.scenarios).kind,
    ReviewTransition.Duplicate,
  );
  assert.throws(
    () =>
      gate.accept(
        JSON.stringify({ binding: aReview.binding, decision: "approved" }),
        aReview.binding,
        plan.scenarios,
      ),
    /Conflicting Review result/u,
  );
  assert.throws(
    () => gate.accept(aReview.receipt.response, bReview.binding, plan.scenarios),
    /Incompatible Review binding/u,
  );
  assert.equal(
    gate.accept(bReview.receipt.response, bReview.binding, plan.scenarios).kind,
    ReviewTransition.Approved,
  );
  assert.equal(
    gate.accept(bReview.receipt.response, bReview.binding, plan.scenarios).kind,
    ReviewTransition.Duplicate,
  );
  assert.equal(
    gate.accept(aReview.receipt.response, aReview.binding, plan.scenarios).kind,
    ReviewTransition.Duplicate,
  );
}
