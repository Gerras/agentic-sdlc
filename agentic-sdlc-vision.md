# Agentic SDLC — Project Vision

## 1. Overview

Build a local, autonomous software development harness using [Pi](https://pi.dev/) and OpenAI Codex models. The harness should orchestrate the software development lifecycle (SDLC) across specialized agents, assigning responsibilities to models based on their capabilities, reasoning requirements, and usage efficiency.

The goal is not simply to chain prompts or automate coding. It is to establish a repeatable, specification-driven engineering process in which agents can independently design, plan, implement, verify, review, and remediate software changes within well-defined boundaries.

The system should operate autonomously by default, with human review reserved for significant architectural decisions, high-impact changes, and unresolved ambiguity.

## 2. Goals

- Provide a reusable local development harness that works across multiple repositories, languages, and technology stacks.
- Use Pi as the foundation for agent interaction and execution, leveraging existing capabilities wherever practical.
- Leverage existing Codex subscription access where supported, while making model selection configurable and replaceable.
- Route work to the least expensive capable model without sacrificing engineering quality.
- Support autonomous execution of the SDLC from requirements through verified implementation.
- Enforce engineering standards, architectural constraints, scope boundaries, and security policies.
- Establish independent verification and review as first-class capabilities.
- Produce persistent, inspectable artifacts that allow work to be resumed, audited, and understood outside an agent conversation.
- Minimize human intervention without compromising confidence in the outcome.

## 3. Guiding Principles

- **Autonomous by default:** Agents should complete routine work without requiring human approval at every stage.
- **Human review proportional to risk:** Humans review consequential decisions, not routine execution. Review does not necessarily imply a blocking approval gate; policies should distinguish the two.
- **Verification over trust:** Agent assertions are not sufficient evidence of correctness.
- **Evidence-based completion:** Work is complete only when the harness can establish that applicable requirements and quality gates have been satisfied.
- **Deterministic orchestration where practical:** Workflow transitions, permissions, budgets, retries, and completion criteria should be governed by explicit policies rather than left entirely to model discretion.
- **Separation of responsibilities:** Planning, implementation, review, and verification should have distinct responsibilities and appropriately isolated contexts.
- **Bounded autonomy:** Agents must have clear constraints on scope, permissions, resource consumption, and escalation.
- **Escalation over endless retries:** Difficult problems should be routed to more capable agents or surfaced as blockers when autonomous remediation is exhausted.
- **Model independence:** Agent responsibilities and workflows should not be tightly coupled to specific model names or providers.
- **Protected governance:** Agents must not be able to bypass or silently modify the rules governing their execution.
- **Simplicity:** Prefer existing Pi capabilities and straightforward local infrastructure over unnecessary frameworks or distributed systems.

## 4. Model Strategy

The initial model strategy should use the following roles as configurable defaults, subject to model availability and empirical evaluation.

| Role | Preferred model | Responsibility |
| --- | --- | --- |
| Architect | Astra, high reasoning | System design, architectural decisions, complex technical analysis |
| Planner | Sol, medium or high reasoning | Feature planning, decomposition, dependencies, acceptance criteria |
| Implementer | Terra | Scoped implementation, unit tests, routine fixes and refactoring |
| Reviewer | Sol, high reasoning | Independent code review, correctness, design compliance, regressions |
| Acceptance verifier | Sol | Evaluate completed work against original requirements and evidence |
| Troubleshooter | Sol, escalating to Astra when necessary | Diagnose repeated failures and complex issues |

The model strategy is a starting hypothesis, not a fixed requirement. The harness should support per-role model and reasoning configuration, fallback models, escalation policies, and measurement of actual effectiveness. Optimize total usage per successfully completed task, not simply the cost of individual calls.

## 5. Development Lifecycle

A full feature workflow should broadly support:

1. **Requirements and risk assessment:** Establish the intended outcome, constraints, acceptance criteria, and appropriate workflow.
2. **Architecture:** For significant changes, assess the existing system and produce a design with relevant trade-offs, boundaries, contracts, and decisions. Request human review when warranted.
3. **Planning:** Translate requirements and architecture into bounded, actionable tasks with dependencies and verifiable acceptance criteria.
4. **Implementation:** Execute tasks autonomously, using the appropriate model and respecting scope and project constraints.
5. **Verification:** Run applicable deterministic checks and collect actual results.
6. **Independent review:** Evaluate changes against requirements, architecture, engineering standards, and potential regressions.
7. **Remediation:** Address failed checks and review findings automatically within defined limits; replan or escalate when necessary.
8. **Integration and acceptance:** Validate the combined changes against the original feature requirements, not merely the individual tasks.
9. **Completion:** Produce a verified change set and concise report of changes, evidence, decisions, and outstanding risks.

The lifecycle must not be a mandatory heavyweight process for every change. Small fixes should be able to skip architecture and elaborate planning. Existing specifications or plans should be reusable, allowing entry at different stages of the lifecycle.

## 6. Risk-Based Workflow Selection

The harness should support different levels of rigor depending on the nature and risk of the work.

| Risk | Example | Expected workflow |
| --- | --- | --- |
| Low | Small bug fix, styling, isolated utility change | Implementation and automated checks |
| Medium | Feature within an existing subsystem | Planning, implementation, verification, independent review |
| High | New subsystem or cross-module integration | Architecture, planning, implementation, independent review, feature acceptance |
| Critical | Breaking contracts, security boundaries, consequential data migrations | Architecture, human review, autonomous execution within enhanced controls |

Risk should be reassessed when scope expands or new information emerges. Classification should be informed by explicit project policies and observable changes, not solely an agent's self-assessment.

## 7. Autonomy and Human Review

The system should be designed to execute substantial work without ongoing human supervision.

Human involvement should primarily focus on:

- Product intent and significant unresolved requirements.
- Major architectural decisions and meaningful trade-offs.
- Material deviations from established architecture or scope.
- High-impact or irreversible operations governed by project policy.
- Blockers that cannot be resolved safely within autonomous execution limits.

Routine implementation plans, individual tasks, test failures, review findings, and implementation-level decisions should generally be handled autonomously.

The harness should distinguish informational review, blocking approval, and escalation. It should support a configurable review policy rather than assume every significant decision requires synchronous approval. When a blocking review is required, work may continue on independent, unaffected tasks where safe.

## 8. Guardrails and Governance

Guardrails are a foundational capability, not an optional layer of prompting.

The harness should support:

- Scoped filesystem and tool access, with stronger isolation where necessary.
- Repository and task boundaries, including detection of unrelated changes.
- Project-specific engineering principles, architecture rules, and dependency constraints.
- Protection of governing policies, verification configuration, established acceptance criteria, and existing tests from unauthorized modification.
- Restrictions on destructive commands, sensitive credentials, external access, and irreversible operations.
- Resource limits covering execution time, model usage, retries, replanning, and escalation.
- Explicit permissions for Git operations and external side effects. Local implementation autonomy must not imply permission to deploy or publish changes.

Where possible, guardrails should be enforced programmatically outside the agent's own control. Prompt instructions alone are not sufficient enforcement. Legitimate changes to protected artifacts should use a separate, explicitly authorized workflow.

## 9. Verification and Quality

Verification should be layered and appropriate to the risk and technology stack of the project.

- **Execution verification:** Confirm that agents operated within their assigned permissions and scope.
- **Deterministic verification:** Run tests, type checks, linters, builds, static analysis, dependency checks, and other project-defined quality gates.
- **Independent review:** Use a separate review session that assesses actual code changes against authoritative requirements and constraints.
- **Architectural verification:** Detect violations of established boundaries, contracts, invariants, and architectural decisions, using executable checks where feasible.
- **Acceptance verification:** Establish that the completed feature satisfies the original requirements as a whole.

For higher-risk work, independently derived acceptance tests should be considered so that the implementer is not solely responsible for defining and evaluating success. Agents should not be permitted to weaken tests or change acceptance criteria merely to obtain a passing result.

Verification results must come from actual execution or identifiable evidence. Missing, skipped, failed, or inconclusive checks must be represented accurately. An agent may propose completion, but the harness owns the final workflow status. Where correctness cannot be established, the work must be reported as incomplete or blocked rather than falsely marked as verified.

## 10. Autonomous Remediation and Escalation

The harness should support bounded feedback loops that respond to verification failures and review findings without requiring human intervention.

- Retry routine implementation failures with the implementing agent when appropriate.
- Escalate repeated or complex failures to a stronger model.
- Replan when the implementation plan is incorrect or insufficient.
- Revisit architecture when a failure exposes a genuine design problem.
- Detect repeated failures, unchanged results, recurring findings, and lack of meaningful progress.
- Stop when applicable limits are exhausted or a policy prevents safe continuation.

Escalations should carry forward relevant artifacts, failure evidence, and prior attempts without requiring the next agent to reconstruct the entire history.

The system should never resolve a failure by silently relaxing a governing constraint or redefining success.

## 11. Context and Artifact Management

The harness should be artifact-driven rather than rely on a single continuously growing conversation.

Potential artifacts include:

- Project engineering principles and architecture decisions.
- Feature requirements and acceptance criteria.
- Architecture designs and implementation plans.
- Individual task definitions, dependencies, and constraints.
- Execution state and implementation results.
- Verification evidence and independent review findings.
- Escalation history, usage information, and completion reports.

Artifacts should have clear ownership and authority. Lower-level implementation decisions must not silently override higher-level requirements or constraints.

Agents should receive the context appropriate to their responsibilities, with access to additional repository information when needed. Independent reviewers should not depend on the implementer's self-assessment or inherit its assumptions by default.

Workflows should be resumable after interruption, preserving completed work and invalidating stale evidence when relevant code or requirements change.

## 12. Observability and Usage Efficiency

The harness should provide visibility into ongoing and completed work, including:

- Current workflow stage, active tasks, and blockers.
- Models and reasoning levels used for each responsibility.
- Available token usage, execution duration, retries, and escalations.
- Verification results, review findings, and policy violations.
- Completion outcomes and evidence.

Usage accounting should distinguish observed measurements from estimated costs or subscription consumption. The harness should not assume that API pricing corresponds directly to Codex subscription limits.

This information should make it possible to evaluate model effectiveness over time and adjust routing decisions based on quality, reliability, and total usage.

## 13. Developer Experience

The system should integrate naturally with local development through Pi, providing a straightforward way to:

- Start a feature, bug fix, refactor, or architectural investigation.
- Supply existing requirements, specifications, or plans.
- Select or override a workflow or model strategy.
- Inspect progress, artifacts, verification results, and review requests.
- Interrupt, resume, or cancel a workflow.
- Review consequential decisions and resolve blockers.
- Inspect the final change set and supporting evidence.

Repository-specific configuration should define local engineering constraints and verification commands while allowing reusable global defaults. Existing uncommitted user changes must be respected.

Concurrent execution of independent tasks is desirable eventually, provided changes can be isolated and integrated safely. It is not a prerequisite for the initial system.

## 14. Initial Scope and Success Criteria

The initial implementation should prioritize a reliable end-to-end sequential workflow over advanced orchestration or interface features.

A successful initial version should demonstrate that it can:

- Execute specialized agents using configurable Codex models through Pi or a compatible execution adapter.
- Take a feature requirement or existing specification and produce actionable tasks.
- Implement those tasks autonomously within enforceable boundaries.
- Run project-defined checks and collect their results.
- Independently review changes and automatically remediate actionable findings.
- Escalate failures within bounded policies and request human review only when warranted.
- Preserve workflow state and resume interrupted work.
- Produce an inspectable change set with evidence of verification, without silently bypassing failed checks.

Advanced parallelism, rich dashboards, distributed execution, automatic deployment, and sophisticated model optimization are not initial requirements.

## 15. Architectural Assessment Brief

Use this document as the input to a subsequent architectural design exercise. The architecture should evaluate the current Pi ecosystem, its SDK, extensions, existing community packages, model provider support, and the official Codex integration alternatives before deciding what must be built.

The assessment should address:

- How to integrate Pi and Codex while preserving configurable model routing and reliable authentication.
- Which existing capabilities can be reused rather than rebuilt.
- How to separate agent execution, orchestration, policy enforcement, artifacts, verification, remediation, and observability.
- How to represent workflow state, task dependencies, contracts, and authoritative verification evidence.
- How to enforce isolation and protected policies, including the relevant trust boundaries and limitations of local execution.
- How to manage context, recovery, retries, escalation, and resource budgets.
- How to provide human review without turning the system into an approval-driven pipeline.
- How to test the harness itself, including failure recovery, policy bypass attempts, and invalid completion claims.
- What the smallest useful implementation looks like and how it can evolve incrementally.

Produce a proposed architecture, key design decisions and trade-offs, identified risks, open questions, and a phased implementation roadmap. Validate assumptions against current Pi and Codex capabilities. Avoid committing to unnecessary infrastructure or implementation details without justification.

## 16. North Star

Build the equivalent of a CI/CD pipeline for autonomous software engineering: specialized agents perform the work, while a trusted harness governs execution, enforces constraints, verifies outcomes, and manages the lifecycle. Humans provide direction and review significant decisions rather than supervise every step.

The measure of success is not how much code the agents generate, but how reliably they deliver correct, maintainable, verified software with minimal unnecessary human intervention and efficient model usage.
