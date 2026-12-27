import assert from "node:assert/strict";
import { test } from "node:test";
import { isolatedDocker } from "../src/runner/docker-check-command.js";
import { inspectCheck } from "../v2/check-container.js";
import { checkArguments } from "../v2/check-observations.js";

test("the Pi check refuses daemon drift before running project code", () => {
  const file = "tests/example.test.mjs";
  const root = "/private/candidate";
  const image = "sha256:controlled";
  const profile = {
    Image: image,
    HostConfig: {
      NetworkMode: "none",
      IpcMode: "none",
      ReadonlyRootfs: true,
      Privileged: false,
      Memory: 268435456,
      MemorySwap: 268435456,
      NanoCpus: 1000000000,
      PidsLimit: 48,
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges"],
    },
    Config: {
      User: "65534:65534",
      WorkingDir: "/candidate",
      Entrypoint: ["/usr/local/bin/node"],
      Cmd: checkArguments(file),
      Env: [
        "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        "NODE_VERSION=24.23.0",
        "YARN_VERSION=1.22.22",
      ],
    },
    Mounts: [{ Type: "bind", Destination: "/candidate", Source: root, RW: false }],
  };

  /** Runs the actual pre-start guard against one controlled container inspection. */
  function inspect(data: unknown) {
    const docker = isolatedDocker(
      (_, args, env) => {
        assert.deepEqual(args.slice(0, 4), [
          "--config",
          "private-config",
          "--host",
          "local-socket",
        ]);
        assert.deepEqual(
          Object.keys(env).filter((key) => key !== "SystemRoot"),
          [],
        );
        assert.equal(args[5], "inspect");
        return {
          succeeded: true,
          stderr: "",
          stdout: args[4] === "image" ? image : JSON.stringify(data),
        };
      },
      "docker",
      "local-socket",
      "private-config",
    );
    return inspectCheck(docker, "container", root, file);
  }

  assert.equal(inspect(profile).imageId, image);
  for (const changed of [
    { Image: "other" },
    { Config: { ...profile.Config, Env: [...profile.Config.Env, "PRIVATE_SENTINEL=1"] } },
    { Mounts: profile.Mounts.map((mount) => ({ ...mount, RW: true })) },
    { Mounts: profile.Mounts.map((mount) => ({ ...mount, Source: "/elsewhere" })) },
    ...[{ Memory: 0 }, { PidsLimit: 0 }, { NetworkMode: "bridge" }, { Privileged: true }].map(
      (value) => ({ HostConfig: { ...profile.HostConfig, ...value } }),
    ),
  ]) {
    assert.throws(() => inspect({ ...profile, ...changed }), {
      message: "Docker did not retain the required isolated check profile",
    });
  }
});
