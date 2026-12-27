const artifactType = /^[a-z][a-z0-9-]*@[1-9][0-9]*$/u;

export type StageRef = { readonly id: string; readonly version: number };
export type StagePort = { readonly type: string; readonly required?: false };
export type StagePorts = Readonly<Record<string, StagePort>>;

export type StageContract = StageRef & {
  readonly inputs: StagePorts;
  readonly outcomes: Readonly<Record<string, { readonly outputs: StagePorts }>>;
  readonly capabilities: readonly string[];
};

export function stageContract(
  stages: readonly StageContract[],
  ref: StageRef,
): StageContract | undefined {
  return stages.find(({ id, version }) => id === ref.id && version === ref.version);
}

export function validateRef(ref: StageRef, owner: string): void {
  if (!ref.id.trim() || !Number.isSafeInteger(ref.version) || ref.version <= 0) {
    throw new Error(`${owner} needs an ID and a positive integer version`);
  }
}

/** Validates versioned port types before the graph is checked for missing or ambiguous bindings. */
export function validatePorts(ports: StagePorts, owner: string): void {
  for (const [name, port] of Object.entries(ports)) {
    if (!name.trim() || typeof port.type !== "string" || !artifactType.test(port.type)) {
      throw new Error(
        `${owner} declares invalid port ${JSON.stringify(name)} or artifact type ${port.type}`,
      );
    }
    if (Object.hasOwn(port, "required") && port.required !== false) {
      throw new Error(
        `${owner} port ${JSON.stringify(name)} must omit required or set it to false`,
      );
    }
  }
}

export function validateRegistry(stages: readonly StageContract[]): void {
  const seen = new Set<string>();
  for (const stage of stages) {
    validateRef(stage, "Registered stage");
    const label = `Stage ${stage.id}@${stage.version}`;
    if (seen.has(label)) {
      throw new Error(`${label} has duplicate registry contracts`);
    }
    seen.add(label);
    validatePorts(stage.inputs, `${label} inputs`);
    const outcomes = Object.entries(stage.outcomes);
    if (outcomes.length === 0 || outcomes.some(([outcome]) => !outcome.trim())) {
      throw new Error(`${label} needs one or more named outcomes`);
    }
    for (const [outcome, { outputs }] of outcomes) {
      validatePorts(outputs, `${label}.${outcome} outputs`);
    }
    const capabilities = new Set(stage.capabilities);
    if (
      capabilities.size !== stage.capabilities.length ||
      [...capabilities].some((capability) => typeof capability !== "string" || !capability.trim())
    ) {
      throw new Error(`${label} needs distinct, named capabilities`);
    }
  }
}
