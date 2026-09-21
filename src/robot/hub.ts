/**
 * What the Hub offers a duck, with enough of it to choose by.
 *
 * **A port of the playground's `hub.ts`**, from `spaces/policy-playground/web/`
 * in the daemon repo, and deliberately a close one: that page and this screen
 * are two front ends onto the same catalogue, and a repo that shows a name and
 * a clip on one and a bare id on the other is two answers to one question.
 *
 * **Why the phone asks the Hub itself, when everything else goes through the
 * robot.** `policy.search` answers with an id, an origin and a like count —
 * which is what the robot needs to fetch one and nothing like enough to pick
 * one. The description and the clip live in the repo, and the robot would have
 * to pull each manifest over its own network and then push it back across a
 * 512-byte MTU to say so. The phone is already holding a network. So the
 * catalogue is read here and **the download is still the robot's**:
 * `policy.fetch` is what checks the manifest against the robot it is going to
 * run on, and that check is the one that matters.
 *
 * Every field below the repo is the publisher's claim, not a fact — displayed,
 * never acted on. What gets installed comes from the robot's own reading of the
 * manifest it downloaded.
 *
 * No token is sent. The Hub is public, and a catalogue that differed per
 * visitor would be a catalogue nobody could talk about.
 */

const HUB_API = 'https://huggingface.co/api/models';
const OFFICIAL_ORG = 'pollen-robotics';
/** The official set, which this app leaves out of the catalogue.
 *
 * The playground lists its entries because proving the connection works is
 * half of what that page is for. Here they would be a shelf of things the duck
 * already has: the moves grid is that list, `policy.install` under "gaits" is
 * how it gets a newer one, and a repo of ten files is also the one repo
 * `policy.fetch` cannot take without being told which file. */
const SET_REPO = 'pollen-robotics/microduck-policies';
const SEARCH = 'microduck';

/** The duck detector's files, from `updater/src/policy.rs`'s `DETECTOR_FILES`.
 *
 * **Not a guess, and needed because a detector passes every other test here.**
 * `?search=microduck` returns `pollen-robotics/microduck-duck-detector`, which
 * is one top-level `.onnx` and no manifest — indistinguishable from a policy
 * repo by shape alone. Downloading it would work, the shape gate would refuse
 * it at load, and the only thing anybody learns is that a card was a lie. The
 * detector has its own install path (`detector.install`) and it is not a move.
 */
const DETECTOR_FILES = ['duck_detect.onnx', 'duck_detect.rknn'];

export type Policy = {
  repo: string;
  /** Which `.onnx`, for a repo that publishes a set. Absent means "the only
   *  one in the repo", which is what the daemon resolves for itself. */
  file: string | null;
  name: string;
  description: string | null;
  kind: string | null;
  encoding: string | null;
  durationS: number | null;
  unwindS: number | null;
  idle: number[] | null;
  official: boolean;
  /** The robot the manifest says it is for, when that is not a plain duck. */
  forRobot: string | null;
  /** A short clip of it being done, when the repo ships one. */
  video: string | null;
  likes: number;
  downloads: number;
  /** `repo` alone is not unique: a set publishes several policies under one. */
  key: string;
  /** Whether a `manifest.json` was read at all. **Absent is not evidence**: a
   *  repo that wrote nothing down is not a repo whose policy holds forever,
   *  and the two have to be told apart or a bow with no manifest gets filed
   *  under "part of how it gets around". */
  said: boolean;
};

/**
 * Why this cannot be a move you ask for, or `null`.
 *
 * The daemon does not make this check and `robot.setSkill` would accept the
 * entry: a policy whose command the daemon generates — a phase for a ground
 * pick, a flag for a sit — fed a constant instead is a robot moving plausibly
 * and wrongly, which is worse than a refusal.
 *
 * The same rule as `policy.ts`'s `destinyOf`, one step earlier: that one reads
 * the manifest the *robot* parsed and decides what a download becomes, and it
 * is the one that decides. This one reads the publisher's claim and decides
 * what to offer, so that nobody is invited to press something that is going to
 * be turned down.
 *
 * Said in words a child can act on: this is not a move, it is part of how the
 * duck gets around.
 */
export function notAMove(policy: Policy): string | null {
  const encoding = (policy.encoding ?? 'constant').toLowerCase();
  // Deliberately generic. The playground's first version named a ground pick,
  // because `phase` was the ground pick's encoding — and then `roller_crouch`
  // arrived, which is also `phase` and is not a ground pick, and the page told
  // somebody it was. The encoding says the duck drives this one itself; it
  // does not say what it is.
  if (encoding === 'phase') {
    return 'The duck drives this one itself. It is part of how it moves, not a move to ask for.';
  }
  if (encoding === 'posture_flag') {
    return 'This is how the duck sits down and stands up, not a move to ask for.';
  }
  if (encoding !== 'constant') return 'The duck does not know how to drive this one.';
  return null;
}

/**
 * Whether this is something to show off, or part of how the duck gets around.
 *
 * **A move has an ending.** `roulade` takes a second and finishes;
 * `alpha_walking` walks until something tells it not to, and it declares no
 * way to be told — no `command.idle`, no `unwind_s`. Held for three seconds it
 * runs and hands straight back to whatever the duck was walking with, which is
 * not wrong and is not a move either. A gait is what a slot is for, and the
 * card says so instead of offering a button that would mislabel it.
 */
export function isAMove(policy: Policy): boolean {
  if (notAMove(policy)) return false;
  // Nobody wrote a manifest, so nothing *claims* it holds forever. The robot
  // reads the file it downloads and decides; offering it is right, and the
  // panel after the download says what it turned out to be.
  if (!policy.said) return true;
  return Boolean(policy.durationS || policy.idle || policy.unwindS);
}

/** How long it takes, in words rather than a field name. */
export function howLong(policy: Policy): string {
  if (policy.durationS) {
    const seconds = policy.durationS;
    return seconds < 1.5 ? 'about a second' : `about ${Math.round(seconds)} seconds`;
  }
  if (!policy.said) return 'nobody wrote down how long';
  return 'keeps going until you stop it';
}

function stem(text: string | null): string {
  if (!text) return '';
  const base =
    text.endsWith('.onnx') || text.endsWith('.json') ? text.replace(/\.[^.]+$/, '') : text;
  // Regexes rather than the playground's `replaceAll`: this app targets ES2020.
  return base.replace(/^microduck-/, '').replace(/_/g, ' ').replace(/-/g, ' ');
}

function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * A clip of the move being done, out of whatever the repo happens to ship.
 *
 * **A convention, not a field.** Nobody specified this, and most publishers
 * landed on the same two paths anyway — `media/preview.mp4` and `preview.mp4`
 * — so those are taken first and everything else is ranked rather than guessed
 * at. The ranking matters: one published repo carries
 * `experiments/2026-09-13/examples/rejected_phrase_609_25_ducks_front_split_v2.mp4`,
 * which is a training artefact and a rejected one, and picking the first `.mp4`
 * in the list would have put it on the card as though it were the move.
 *
 * A `.gif` is taken only when there is no video at all: it is somebody's
 * fallback for a viewer that cannot play one, and this one can.
 */
function previewIn(files: string[]): string | null {
  const clips = files.filter((f) => /\.(mp4|webm|mov)$/i.test(f));
  const pick =
    clips.find((f) => f === 'media/preview.mp4') ??
    clips.find((f) => f === 'preview.mp4') ??
    clips.find((f) => /(^|\/)preview[^/]*$/i.test(f)) ??
    // Shallowest, then shortest: a file at the top of a repo is the one
    // somebody meant to be found, and a deep path is nearly always a run, an
    // experiment or an evaluation.
    clips.sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length)[0] ??
    files.find((f) => /\.gif$/i.test(f));
  return pick ?? null;
}

async function manifestOf(repo: string): Promise<Record<string, unknown> | null> {
  try {
    const answer = await fetch(`https://huggingface.co/${repo}/resolve/main/manifest.json`);
    if (!answer.ok) return null;
    const body: unknown = await answer.json();
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Fields an entry in a set inherits: the claims about the robot, never the
 *  prose about the set. */
const INHERITED = ['schema_version', 'model_api', 'obs_len', 'action_len', 'robot'] as const;

function merge(
  manifest: Record<string, unknown>,
  entry: Record<string, unknown>,
): Record<string, unknown> {
  const inherited: Record<string, unknown> = {};
  for (const field of INHERITED) if (field in manifest) inherited[field] = manifest[field];
  return { ...inherited, ...entry };
}

function policyFrom(
  fields: Record<string, unknown>,
  repo: string,
  file: string | null,
  likes: number,
  downloads: number,
  video: string | null,
): Policy {
  const command = (fields.command ?? {}) as Record<string, unknown>;
  const robot = (fields.robot ?? {}) as Record<string, unknown>;
  // `||` and not `??`, which cost the playground a nameless card: `stem(null)`
  // is `''`, and `''` is not nullish, so a repo whose manifest has no `name`
  // fell through every fallback and rendered as an empty heading with a button
  // under it.
  const name = String(fields.name || stem(file) || stem(repo.split('/')[1] ?? repo) || repo);
  // A manifest naming another robot is kept and labelled rather than dropped.
  // **Labelled, not hidden, and still pressable**: `policy.fetch` compares this
  // against the robot's own model and refuses, but the comparison is the
  // *robot's* to make and this list does not know which kind of duck is on the
  // other end. Excluding a `full_shell` policy would be exactly wrong for
  // somebody holding a full shell, so the card says what it is for and lets the
  // duck answer.
  const model = robot.model == null ? null : String(robot.model);
  return {
    repo,
    file,
    key: file ? `${repo}#${file}` : repo,
    // Empty only in the manifest-less case below, which passes `{}`.
    said: Object.keys(fields).length > 0,
    name: stem(name) || name || repo,
    description: fields.description == null ? null : String(fields.description),
    kind: fields.kind == null ? null : String(fields.kind),
    encoding: command.encoding == null ? null : String(command.encoding),
    durationS: number(fields.duration_s),
    unwindS: number(fields.unwind_s),
    idle: Array.isArray(command.idle) ? (command.idle as number[]) : null,
    official: repo.split('/')[0] === OFFICIAL_ORG,
    forRobot: model && model !== 'microduck' ? model : null,
    video,
    likes,
    downloads,
  };
}

/**
 * Everything the Hub offers, and why the list is short if it is.
 *
 * An unreachable Hub is a fact to report rather than an error to throw: a
 * screen that shows nothing and says nothing is indistinguishable from a Hub
 * with nothing in it.
 */
export async function readHub(): Promise<{ policies: Policy[]; trouble: string | null }> {
  let hits: Array<Record<string, unknown>>;
  try {
    // `full=true` carries each repo's file list in the request being made
    // anyway, which is what makes the preview clips free. Without it they would
    // be one extra request per repo.
    const answer = await fetch(`${HUB_API}?search=${SEARCH}&limit=50&full=true`);
    if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
    hits = (await answer.json()) as Array<Record<string, unknown>>;
  } catch (e) {
    return {
      policies: [],
      trouble: `Could not ask the Hub what moves exist (${e}). This phone needs a network for the list; the duck needs one to download.`,
    };
  }

  const found = new Map<
    string,
    { likes: number; downloads: number; video: string | null; sole: string | null }
  >();
  for (const hit of hits) {
    const id = String(hit.modelId ?? hit.id ?? '');
    if (!id || id === SET_REPO) continue;
    const files = Array.isArray(hit.siblings)
      ? (hit.siblings as Array<{ rfilename?: unknown }>)
          .map((s) => String(s.rfilename ?? ''))
          .filter(Boolean)
      : [];
    const clip = previewIn(files);
    // **The daemon's own rule for "the only `.onnx` in the repo"**, applied
    // here because `full=true` already handed over the file list and the
    // answer decides whether a card can be offered at all. Top level only: a
    // `.onnx` under a subdirectory is a layout `policy.fetch` refuses, and it
    // says so rather than installing the wrong one.
    const onnx = files.filter(
      (f) => f.endsWith('.onnx') && !f.includes('/') && !DETECTOR_FILES.includes(f),
    );
    found.set(id, {
      likes: typeof hit.likes === 'number' ? hit.likes : 0,
      downloads: typeof hit.downloads === 'number' ? hit.downloads : 0,
      video: clip
        ? `https://huggingface.co/${id}/resolve/main/${clip.split('/').map(encodeURIComponent).join('/')}`
        : null,
      sole: onnx.length === 1 ? onnx[0] : null,
    });
  }

  const manifests = new Map<string, Record<string, unknown> | null>();
  await Promise.all([...found.keys()].map(async (r) => manifests.set(r, await manifestOf(r))));

  const policies: Policy[] = [];
  for (const [repo, hit] of found) {
    const manifest = manifests.get(repo);

    // **A repo publishing a set is listed entry by entry**, which is where the
    // playground's `file` plumbing earns its keep: `q2p/microduck-beak-throw`
    // ships a 2.4-second beak throw beside a standing network, and taking the
    // repo as one policy would offer the wrong one or nothing. A `file` with a
    // path in it is skipped, by the same rule the seeder and `policy update`
    // use. Entries with no `file` at all are somebody else's schema — one
    // published repo has a `policies` array of objects that never name a file
    // — and there is nothing to fetch from those.
    const own = Array.isArray(manifest?.policies)
      ? (manifest.policies as Record<string, unknown>[])
      : [];
    if (own.length) {
      for (const entry of own) {
        const file = entry.file;
        if (typeof file !== 'string' || file.includes('/') || file.startsWith('.')) continue;
        policies.push(
          policyFrom(merge(manifest!, entry), repo, file, hit.likes, hit.downloads, hit.video),
        );
      }
      continue;
    }

    // **No manifest is not no policy**, and this is where the playground is
    // stricter than it needs to be for this screen. `updater/src/policy.rs`
    // says it plainly — "No manifest is not a fault. Plenty of repos will not
    // have one, and the shape gate at load is the check that was always going
    // to decide this" — and half of what `?search=microduck` returns is
    // exactly that: a `policy.onnx`, a `preview.mp4`, and nothing written
    // down. Dropping them lost a bow with a clip of it being done.
    //
    // What stands in for the manifest is the file list, which is already here:
    // one `.onnx` at the top of the repo is a policy the robot can fetch
    // without being told which. No `.onnx`, or several with nothing to choose
    // between them, and there is nothing to offer — which is also how a duck
    // *detector* and somebody's training scripts stay out of a list of moves.
    if (!manifest) {
      if (!hit.sole) continue;
      policies.push(policyFrom({}, repo, null, hit.likes, hit.downloads, hit.video));
      continue;
    }
    policies.push(policyFrom(manifest, repo, null, hit.likes, hit.downloads, hit.video));
  }

  // Most-liked first, then by name. Nothing official is in this list, so the
  // playground's "ours first" rule has nothing to sort — what stands in for it
  // is that a stranger's untested policy should at least be one somebody else
  // has already pressed.
  policies.sort((a, b) => b.likes - a.likes || a.name.localeCompare(b.name));
  return { policies, trouble: null };
}
