import { secretsCrewOff } from "@shared/secrets";
import { secretAllowsLately } from "./approvalCard";
import { keyringPasswordHere, lockedCopy } from "./keyringFromAWindow";
import type { ProtectedSecrets, SecretsAvailability } from "./protected";
import type { SecretRequests } from "./requests";
import type { SecretsSettingsOptions } from "./settings";
import { sharedRead } from "./sharedRead";

/** What the page reads of Secrets' protected owner (`SecretsSettings`' own). */
type Owner = { protected: ProtectedSecrets; requests: SecretRequests };

/** What `SecretsSettings` lends the page's read. */
export type PageFactsHost = {
  options: SecretsSettingsOptions;
  /** The protected owner, opened when it is not open yet. */
  ready: () => Promise<Owner | undefined>;
  /** The owner open now, without opening one. */
  owner: () => Owner | undefined;
  /** Ends once no entry is being forgotten, so none is shown as left over. */
  swept: () => Promise<void>;
  /** Moves on at each change that makes a read begun before it stale. */
  epoch: () => number;
};

/**
 * What the Secrets page needs that takes a native read, a file or a program,
 * and nothing of the window that asked, read once for every window that asks
 * (docs/secrets.md, "One refresh at a time").
 */
export function pageFacts(host: PageFactsHost) {
  return sharedRead(() => read(host), host.epoch);
}

/**
 * Recovery can replace the owner, and a change can overtake a read: the first
 * always reads again, the second at most twice, since each change also asks
 * every page for a new read and a read that waits for a quiet moment would
 * never end on a busy home.
 */
async function read({ options, ...host }: PageFactsHost) {
  let silentOwner: Owner | undefined;
  for (let rereads = 2; ; rereads -= 1) {
    // A store that gave no answer on the previous pass is neither opened nor asked again
    // during this read: another wait would hold the page for as long as changes keep coming.
    const stillSilent = () =>
      silentOwner && host.owner() === silentOwner && silentOwner.protected.silent();
    const owner = stillSilent() ? silentOwner : await host.ready().catch(() => undefined);
    await host.swept();
    const epoch = host.epoch();
    if (!owner) return undefined;
    const metadata = await owner.protected.metadata();
    const availability: SecretsAvailability =
      owner === silentOwner && stillSilent() ? "unavailable" : await owner.protected.status();
    // A store that gives no answer is asked nothing more: each question would hold the page for its time limit.
    const unanswered: boolean = availability === "unavailable" && owner.protected.silent();
    // What the store lacks before Secrets can keep anything (`ProtectedSecrets.setup`).
    const setup = unanswered ? undefined : await owner.protected.setup(availability);
    const allows = await secretAllowsLately(owner.protected);
    // Only the crew-off notice on a package install names its way out by it.
    const desktop =
      options.install === "package" && secretsCrewOff({ availability, allows })
        ? await options.desktop?.().catch(() => undefined)
        : undefined;
    const noPassword = allows !== "here" && (await owner.protected.lacksPassword());
    const historyBytes = await owner.protected.storageUse();
    // Read for every window, so as the store has it; `view` keeps it from a window that cannot see a
    // seal. A key read meanwhile can move the seal on, so all three answer for the one read here.
    const seal = options.seal?.state();
    const asRead = { ...options, seal: options.seal && { ...options.seal, state: () => seal } };
    const copyLocked = await lockedCopy(asRead, seal);
    const keyringPassword = unanswered
      ? false
      : await keyringPasswordHere(asRead, availability, setup, copyLocked);
    if (host.owner() === owner && (host.epoch() === epoch || rereads <= 0)) {
      return {
        owner,
        metadata,
        availability,
        unanswered,
        setup,
        allows,
        desktop,
        noPassword,
        historyBytes,
        seal,
        copyLocked,
        keyringPassword,
      };
    }
    silentOwner = unanswered ? owner : undefined;
  }
}
