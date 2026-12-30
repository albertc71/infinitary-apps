/**
 * The Play handover check (docs/android.md, "Releases on Google Play"), run by android.yml's checks job:
 *
 *   node scripts/android-play-handover.ts
 *
 * The release's Play jobs let Gradle Play Publisher upload the bundle and the listing into an edit it leaves open
 * (play.commit false). `scripts/android-release.ts commit upload` commits the upload's edit, and `move` puts the
 * build's track in the listing's edit and commits both together, each asking Play to refuse while Google reviews
 * earlier changes. This runs the real plugin tasks and those real commands against a stand-in for the Android Publisher
 * API on this machine, so a plugin upgrade that commits the edit itself, or keeps its id elsewhere, fails here before any
 * upload, and so does a move that takes a second commit. It sends nothing to Google: the plugin and the commands reach
 * Play's host through a proxy that answers for it, and the service account's key and token are made up here.
 */
import { execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TLSSocket } from "node:tls";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { gunzipSync } from "node:zlib";

// The check imports nothing from the release script and runs it as the workflow does, so what it asserts is typed here:
// the app's package (android/app/build.gradle.kts) and the value every commit must send.
const PLAY_HOST = "androidpublisher.googleapis.com";
const API = "/androidpublisher/v3/applications/com.getinfinitary.app";
const IN_REVIEW_BEHAVIOR = "ERROR_IF_IN_REVIEW";
const VERSION_CODE = 4242;
const FIRST_LISTING = "The handover check's listing, sent only to a stand-in for Play.";

export type PlayRequest = { method: string; path: string; query: URLSearchParams };
type PlayReply = { status: number; json?: unknown; location?: string };
/** What an edit holds, and what Play holds once it is committed: each language's listing and each track's releases. */
type PlayState = { listings: Record<string, unknown>; tracks: Record<string, unknown[]> };

/**
 * A stand-in for Play that answers one call at a time by the Android Publisher API's reference. An account has one open
 * edit, which opening another drops. A committed edit is in review until `decide`; while one is, a commit is refused
 * and its edit stays open when it asks for that, and cancels the review when it does not (edits.commit,
 * changesInReviewBehavior). That page does not say which changes skip a review, so here none does.
 */
export function standInPlay(tracks: PlayState["tracks"] = {}) {
  const edits: string[] = [];
  const canceled: string[] = [];
  let open: { id: string; state: PlayState } | undefined;
  let committed: PlayState = { listings: {}, tracks };
  let inReview: string | undefined;

  function commit(id: string, state: PlayState, query: URLSearchParams): PlayReply {
    if (inReview && query.get("changesInReviewBehavior") === IN_REVIEW_BEHAVIOR) {
      // Google's "Changes in review error message sample" on the edits.commit reference page.
      const message = "You already have changes in review. Cancel this review or wait for it to complete before you try again. See https://developers.google.com/android-publisher/api-ref/rest/v3/applications.tracks.releases";
      const metadata = { editId: id, method: "edits.commit", service: "androidpublisher.googleapis.com" };
      const details = [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "CHANGES_ALREADY_IN_REVIEW", domain: "googleapis.com", metadata }];
      return { status: 400, json: { error: { code: 400, message, status: "FAILED_PRECONDITION", details } } };
    }
    if (inReview) canceled.push(inReview);
    [committed, inReview, open] = [state, id, undefined];
    return { status: 200, json: { id } };
  }

  /** The answer to one call; undefined for a call it does not know, one on an edit that is not open included. */
  function answer(request: PlayRequest, body: string): PlayReply | undefined {
    const { method, path, query } = request;
    const api = path.startsWith("/upload") ? path.slice("/upload".length) : path;
    if (!api.startsWith(API)) return undefined;
    const rest = api.slice(API.length);
    if (method === "POST" && rest === "/edits") {
      const id = `handover-${edits.length + 1}`;
      edits.push(id);
      open = { id, state: structuredClone(committed) };
      return { status: 200, json: { id, expiryTimeSeconds: "4102444800" } };
    }
    const edit = /^\/edits\/([\w-]+)(.*)$/.exec(rest);
    if (!edit || !open || open.id !== edit[1]) return undefined;
    const { id, state } = open;
    const part = edit[2] ?? "";
    const sent = body ? (JSON.parse(body) as { releases?: unknown[] }) : {};
    if (part === "" && method === "GET") return { status: 200, json: { id } };
    if (part === "" && method === "DELETE") {
      open = undefined;
      return { status: 204 };
    }
    if (part === ":validate") return { status: 200, json: { id } };
    if (part === ":commit") return commit(id, state, query);
    if (part === "/details") return { status: 200, json: method === "GET" ? { defaultLanguage: "en-US" } : sent };
    if (part === "/listings" && method === "GET") return { status: 200, json: { listings: Object.values(state.listings) } };
    const language = /^\/listings\/([\w-]+)$/.exec(part)?.[1];
    if (language) {
      if (method !== "GET") state.listings[language] = sent;
      return { status: 200, json: state.listings[language] ?? {} };
    }
    if (/^\/listings\/[\w-]+\/\w+$/.test(part)) {
      if (method === "GET") return { status: 200, json: { images: [] } };
      if (method === "DELETE") return { status: 200, json: { deleted: [] } };
      return { status: 200, json: { image: { id: "1" } } };
    }
    if (part === "/tracks" && method === "GET") {
      return { status: 200, json: { tracks: Object.entries(state.tracks).map(([track, releases]) => ({ track, releases })) } };
    }
    const track = /^\/tracks\/(\w+)$/.exec(part)?.[1];
    if (track) {
      if (method !== "GET") state.tracks[track] = sent.releases ?? [];
      return { status: 200, json: { track, releases: state.tracks[track] ?? [] } };
    }
    if (part === "/bundles" && method === "POST" && query.get("uploadType") === "resumable" && !query.has("upload_id")) {
      return { status: 200, location: `https://${PLAY_HOST}${path}?${query}&upload_id=1` };
    }
    if (part === "/bundles") return { status: 200, json: { versionCode: VERSION_CODE, sha1: "0", sha256: "0" } };
    return undefined;
  }

  return {
    answer,
    /** Every edit's id, in the order they were opened. */
    edits,
    /** The reviews a commit canceled, by what was in review. */
    canceled,
    openEdit: () => open?.id,
    committed: () => committed,
    inReview: () => inReview,
    /** Something else on the account sends a change for review, such as one saved in Play Console. */
    startReview: (what: string) => void (inReview = what),
    /** Google finishes its review. */
    decide: () => void (inReview = undefined),
  };
}

/** A stand-in Play behind an HTTPS proxy on this machine, which also hands out the made-up service account's token. */
export async function startPlay(certificate: { key: string; cert: string }) {
  const requests: PlayRequest[] = [];
  const unknown: string[] = [];
  const standIn = standInPlay();
  const play = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", `https://${PLAY_HOST}`);
      const call = { method: request.method ?? "GET", path: url.pathname, query: url.searchParams };
      requests.push(call);
      // Google's Java client gzips the bodies it sends.
      const raw = Buffer.concat(chunks);
      const body = (request.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw).toString("utf8");
      const isJson = /json/.test(request.headers["content-type"] ?? "");
      let reply: PlayReply | undefined;
      try {
        reply = standIn.answer(call, isJson ? body : "");
      } catch (error) {
        unknown.push(`${call.method} ${call.path} (${error instanceof Error ? error.message : String(error)})`);
        reply = undefined;
      }
      if (!reply) {
        if (!unknown.some((line) => line.startsWith(`${call.method} ${call.path}`))) unknown.push(`${call.method} ${call.path}`);
        response.writeHead(404, { "Content-Type": "application/json" });
        return response.end(JSON.stringify({ error: { code: 404, message: "The stand-in Play does not know this call.", errors: [{ reason: "notFound" }] } }));
      }
      response.writeHead(reply.status, {
        ...(reply.json === undefined ? {} : { "Content-Type": "application/json" }),
        ...(reply.location ? { Location: reply.location } : {}),
      });
      response.end(reply.json === undefined ? undefined : JSON.stringify(reply.json));
    });
  });
  const proxy = createServer((request, response) => {
    if (request.method === "POST" && request.url === "/token") {
      request.resume();
      response.writeHead(200, { "Content-Type": "application/json" });
      return response.end(JSON.stringify({ access_token: "handover-token", expires_in: 3600, token_type: "Bearer" }));
    }
    response.writeHead(404).end();
  });
  // Play's host is answered here; Gradle's own downloads pass through unread, and no other Google API is reached.
  proxy.on("connect", (request: IncomingMessage, socket, head: Buffer) => {
    const [host = "", port = "443"] = (request.url ?? "").split(":");
    if (host === PLAY_HOST) {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      const tls = new TLSSocket(socket, { isServer: true, key: certificate.key, cert: certificate.cert });
      if (head.length > 0) tls.unshift(head);
      play.emit("connection", tls);
      return;
    }
    if (host.endsWith(".googleapis.com")) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const upstream = connect(Number(port), host, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  return {
    port: (proxy.address() as AddressInfo).port,
    requests,
    unknown,
    standIn,
    stop: () => new Promise<void>((done) => proxy.close(() => done())),
  };
}

/** A certificate for Play's host and a trust store that adds it to the JDK's, for the plugin. */
export function makeCertificate(work: string) {
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", `/CN=${PLAY_HOST}`,
    "-addext", `subjectAltName=DNS:${PLAY_HOST}`, "-keyout", join(work, "play.key"), "-out", join(work, "play.pem"),
  ], { stdio: "pipe" });
  const javaHome = process.env.JAVA_HOME;
  if (!javaHome) throw new Error("JAVA_HOME names no JDK, whose trust store the plugin's must extend.");
  const trust = join(work, "trust.p12");
  copyFileSync(join(javaHome, "lib", "security", "cacerts"), trust);
  // The copy keeps the JDK's read-only mode, which keytool cannot write to.
  chmodSync(trust, 0o600);
  execFileSync(join(javaHome, "bin", "keytool"), [
    "-importcert", "-noprompt", "-alias", "handover-play", "-file", join(work, "play.pem"),
    "-keystore", trust, "-storepass", "changeit",
  ], { stdio: "pipe" });
  return {
    key: readFileSync(join(work, "play.key"), "utf8"),
    cert: readFileSync(join(work, "play.pem"), "utf8"),
    pem: join(work, "play.pem"),
    trust,
  };
}

/** A made-up service account whose token the stand-in on `port` hands out. */
export function makeAccount(port: number): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return JSON.stringify({
    type: "service_account",
    project_id: "handover",
    private_key_id: "handover",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
    client_email: "handover@handover.iam.gserviceaccount.com",
    client_id: "1",
    token_uri: `http://127.0.0.1:${port}/token`,
  });
}

const commits = (requests: PlayRequest[]) => requests.filter((request) => request.path.endsWith(":commit"));

async function main() {
  const root = resolve(import.meta.dirname, "..");
  const work = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "play-handover-"));
  const playFolder = join(root, "android", "app", "src", "main", "play");
  if (existsSync(playFolder)) throw new Error(`${playFolder} already exists; the check writes its own listing there.`);
  const failures: string[] = [];
  const certificate = makeCertificate(work);
  const play = await startPlay(certificate);
  const { standIn } = play;
  const account = makeAccount(play.port);
  const proxy = `http://127.0.0.1:${play.port}`;
  // The stand-in answers on this process's event loop, so every child runs without blocking it.
  const run = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) =>
    new Promise<number | null>((done, fail) => {
      spawn(command, args, { ...options, stdio: "inherit" }).on("error", fail).on("close", done);
    });
  const gradle = async (task: string, ...extra: string[]) => {
    const status = await run("./gradlew", [
      "--no-daemon", "--stacktrace",
      `-Dhttps.proxyHost=127.0.0.1`, `-Dhttps.proxyPort=${play.port}`,
      `-Djavax.net.ssl.trustStore=${certificate.trust}`, "-Djavax.net.ssl.trustStorePassword=changeit",
      task, `-Pinfinitary.versionCode=${VERSION_CODE}`, "-Pinfinitary.versionName=0.0.0", ...extra,
    ], { cwd: join(root, "android"), env: { ...process.env, ANDROID_PUBLISHER_CREDENTIALS: account } });
    if (status !== 0) throw new Error(`./gradlew ${task} failed against the stand-in Play.`);
  };
  const release = (command: string[]) =>
    run(process.execPath, [join(root, "scripts", "android-release.ts"), ...command], {
      cwd: root,
      env: {
        ...process.env,
        // What the move job hands its command, for the build the upload put on the internal track.
        ANDROID_VERSION: "0.0.0",
        MODE: "production",
        VERSION_CODE: String(VERSION_CODE),
        ANDROID_PUBLISHER_CREDENTIALS: account,
        NODE_USE_ENV_PROXY: "1",
        HTTPS_PROXY: proxy,
        NO_PROXY: "127.0.0.1,localhost",
        NODE_EXTRA_CA_CERTS: certificate.pem,
      },
    });
  /**
   * The plugin's task must leave one new edit open, and the release's command must then send one commit of that edit.
   * A new edit for each task also shows the command forgot the last one, which the plugin would otherwise reopen.
   */
  const handOver = async (what: string, publish: () => Promise<void>, command: string[], refused = false) => {
    const from = play.requests.length;
    const opened = standIn.edits.length;
    const review = standIn.inReview();
    const held = standIn.committed();
    await publish();
    const byPlugin = play.requests.slice(from);
    const edit = standIn.openEdit();
    if (!edit || standIn.edits.length !== opened + 1) {
      failures.push(`${what}: the plugin opened ${standIn.edits.length - opened} new edits and left ${edit ?? "none"} open, not one of its own.`);
    }
    if (commits(byPlugin).length > 0) failures.push(`${what}: the plugin committed its edit itself.`);
    const status = await release(command);
    if ((status !== 0) !== refused) failures.push(`${what}: android-release.ts ${command.join(" ")} ${refused ? "passed, not refused" : "failed"}.`);
    const sent = commits(play.requests.slice(from + byPlugin.length));
    const wanted = `${API}/edits/${edit}:commit`;
    if (sent.length !== 1 || sent[0]!.path !== wanted || sent[0]!.query.get("changesInReviewBehavior") !== IN_REVIEW_BEHAVIOR) {
      failures.push(`${what}: the command sent ${sent.map((request) => `${request.path}?${request.query}`).join(", ") || "no commit"}, not one commit of ${wanted} with changesInReviewBehavior=${IN_REVIEW_BEHAVIOR}.`);
    }
    if (standIn.openEdit()) failures.push(`${what}: edit ${standIn.openEdit()} is still open.`);
    const reviewed = refused ? review : edit;
    if (standIn.inReview() !== reviewed || standIn.canceled.length > 0) {
      failures.push(`${what}: Google reviews ${standIn.inReview() ?? "nothing"}, not ${reviewed}, and lost its review of ${standIn.canceled.join(", ") || "nothing"}.`);
    }
    console.log(`${what}: the plugin left edit ${edit} open and the command's commit of it was ${standIn.committed() === held ? "refused" : "taken"}.`);
  };
  /** Play holds the first move's listing and build, and nothing another request sent. */
  const holdsFirstMove = (what: string) => {
    const { listings, tracks } = standIn.committed();
    const words = (listings["en-US"] as { fullDescription?: string } | undefined)?.fullDescription?.trim();
    const moved = [{ name: "0.0.0", versionCodes: [String(VERSION_CODE)], status: "completed" }];
    if (words !== FIRST_LISTING || !isDeepStrictEqual(tracks.production, moved)) {
      failures.push(`${what}: Play holds the listing "${words}" and ${JSON.stringify(tracks.production)} in production, not "${FIRST_LISTING}" and ${JSON.stringify(moved)}.`);
    }
  };
  /** The listing the move job copies into the plugin's folder. */
  const writeListing = (words: string) => {
    const listing = join(playFolder, "listings", "en-US");
    mkdirSync(listing, { recursive: true });
    writeFileSync(join(listing, "title.txt"), "Infinitary\n");
    writeFileSync(join(listing, "short-description.txt"), "The handover check's listing.\n");
    writeFileSync(join(listing, "full-description.txt"), `${words}\n`);
  };
  try {
    // The upload job has no listing folder.
    const bundles = join(work, "bundle");
    mkdirSync(bundles);
    writeFileSync(join(bundles, "app-release.aab"), "a stand-in bundle");
    await handOver("upload", () => gradle(":app:publishReleaseBundle", "--artifact-dir", bundles), ["commit", "upload"]);
    if (!play.requests.some((request) => /^\/upload\/.*\/bundles$/.test(request.path))) failures.push("upload: the plugin uploaded no bundle.");
    const internal = standIn.committed().tracks.internal as { versionCodes?: unknown[]; status?: string }[] | undefined;
    if (!internal?.some((held) => held.status === "completed" && held.versionCodes?.map(String).includes(String(VERSION_CODE)))) {
      failures.push(`upload: Play's internal track holds ${JSON.stringify(internal ?? [])}, not a completed release of version code ${VERSION_CODE}.`);
    }
    standIn.decide();

    writeListing(FIRST_LISTING);
    await handOver("move", () => gradle(":app:publishListing"), ["move"]);
    holdsFirstMove("move");

    // Google now reviews that move, so another request is refused, keeps nothing and leaves the review running.
    writeListing("A listing sent while Google reviews.");
    await handOver("move in review", () => gradle(":app:publishListing"), ["move"], true);
    holdsFirstMove("move in review");
  } finally {
    rmSync(playFolder, { recursive: true, force: true });
    await play.stop();
    rmSync(work, { recursive: true, force: true });
  }
  if (play.unknown.length > 0) failures.push(`The stand-in Play does not know ${[...new Set(play.unknown)].join(", ")}.`);
  if (failures.length > 0) throw new Error(failures.join("\n"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "The Play handover check failed.");
    process.exitCode = 1;
  });
}
