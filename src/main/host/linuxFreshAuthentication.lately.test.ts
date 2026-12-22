import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createLinuxFreshAuthentication, POLKIT_ACTION } from "./linuxFreshAuthentication";

/**
 * Intent: the approved fix for reviews that timed out behind Secrets keeps an
 * open Settings page from starting polkit's programs at every key use, and a
 * press still asks polkit as it stands (docs/secrets.md, "Trusted approvals").
 * Kept apart from linuxFreshAuthentication.test.ts, whose last case asks the
 * computer's real polkit.
 */
function program(path: string, body: string): string {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

it.skipIf(process.platform !== "linux")(
  "a press checks afresh once a password can be asked for, while a page draws from the last check",
  async () => {
    const dir = scratchDir("secrets-polkit-lately-");
    // Exit 1 is polkit's no to a session it will not ask; 2, that a password would confirm it.
    const answers = (code: number) => program(join(dir, "pkcheck"), `exit ${code}`);
    const system = createLinuxFreshAuthentication({
      pkcheck: answers(1),
      pkaction: program(join(dir, "pkaction"), `echo ${POLKIT_ACTION}`),
    });
    expect(await system?.availableLately?.()).toBe(false);
    answers(2);
    expect(await system?.availableLately?.()).toBe(false);
    expect(await system?.available()).toBe(true);
    expect(await system?.availableLately?.()).toBe(true);
  },
);
