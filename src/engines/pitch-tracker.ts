import { toCsv } from "../lib/csv.js";
import { readJsonStore, writeJsonStore, writeTextFile } from "../lib/store.js";

export type PitchStatus = "draft" | "ready" | "sent" | "replied" | "linked" | "skipped";
export type BacklinkTactic =
  | "recover"
  | "mentions"
  | "competitor"
  | "dead-resource"
  | "outdated"
  | "roundup"
  | "tool"
  | "template"
  | "research"
  | "journalist"
  | "visual"
  | "video";

export interface PitchRecord {
  id: string;
  tactic: BacklinkTactic;
  sourceUrl: string;
  targetUrl: string;
  reason: string;
  contact?: string;
  draft: string;
  status: PitchStatus;
  recovered: boolean;
  referringDomain?: string;
  liveLink?: string;
  sentAt?: string;
  repliedAt?: string;
  result?: string;
  createdAt: string;
}

export interface PitchStore {
  pitches: PitchRecord[];
}

const DEFAULT_PATH = "data/pitch-tracker.json";

const PITCH_CSV_HEADERS = [
  "id",
  "tactic",
  "sourceUrl",
  "targetUrl",
  "reason",
  "contact",
  "status",
  "recovered",
  "referringDomain",
  "liveLink",
  "result",
];

function pitchCsvRows(pitches: PitchRecord[]): Array<Record<string, unknown>> {
  return pitches.map((pitch) => ({
    id: pitch.id,
    tactic: pitch.tactic,
    sourceUrl: pitch.sourceUrl,
    targetUrl: pitch.targetUrl,
    reason: pitch.reason,
    contact: pitch.contact,
    status: pitch.status,
    recovered: pitch.recovered,
    referringDomain: pitch.referringDomain,
    liveLink: pitch.liveLink,
    result: pitch.result,
  }));
}

export async function loadPitchStore(path = DEFAULT_PATH): Promise<PitchStore> {
  return readJsonStore<PitchStore>(path, { pitches: [] });
}

export async function upsertPitch(
  input: Omit<PitchRecord, "id" | "createdAt" | "status"> & { status?: PitchStatus; id?: string },
  path = DEFAULT_PATH,
): Promise<PitchRecord> {
  const store = await loadPitchStore(path);
  const existing = input.id ? store.pitches.find((item) => item.id === input.id) : undefined;
  const record: PitchRecord = existing
    ? { ...existing, ...input, status: input.status ?? existing.status }
    : {
        id: input.id ?? `pitch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
        status: input.status ?? "draft",
        tactic: input.tactic,
        sourceUrl: input.sourceUrl,
        targetUrl: input.targetUrl,
        reason: input.reason,
        draft: input.draft,
        recovered: input.recovered,
        ...(input.contact !== undefined ? { contact: input.contact } : {}),
        ...(input.referringDomain !== undefined ? { referringDomain: input.referringDomain } : {}),
        ...(input.liveLink !== undefined ? { liveLink: input.liveLink } : {}),
        ...(input.result !== undefined ? { result: input.result } : {}),
      };
  if (!existing) {
    store.pitches.push(record);
  } else {
    Object.assign(existing, record);
  }
  await writeJsonStore(path, store);
  await writeTextFile(path.replace(/\.json$/, ".csv"), toCsv(PITCH_CSV_HEADERS, pitchCsvRows(store.pitches)));
  return record;
}

export async function recordPitchResult(options: {
  id: string;
  status: PitchStatus;
  liveLink?: string;
  result?: string;
  path?: string;
}): Promise<PitchRecord> {
  const store = await loadPitchStore(options.path);
  const pitch = store.pitches.find((item) => item.id === options.id);
  if (!pitch) {
    throw new Error(`No pitch ${options.id} in the tracker.`);
  }
  pitch.status = options.status;
  if (options.status === "sent") {
    pitch.sentAt = new Date().toISOString();
  }
  if (options.status === "replied" || options.status === "linked") {
    pitch.repliedAt = new Date().toISOString();
  }
  if (options.liveLink) {
    pitch.liveLink = options.liveLink;
  }
  if (options.result) {
    pitch.result = options.result;
  }
  const storePath = options.path ?? DEFAULT_PATH;
  await writeJsonStore(storePath, store);
  await writeTextFile(storePath.replace(/\.json$/, ".csv"), toCsv(PITCH_CSV_HEADERS, pitchCsvRows(store.pitches)));
  return pitch;
}

export function pitchSummary(store: PitchStore): Record<string, number> {
  const counts: Record<string, number> = {
    pitches: store.pitches.length,
    sent: 0,
    replied: 0,
    linked: 0,
    recovered: 0,
    referringDomains: 0,
  };
  const domains = new Set<string>();
  for (const pitch of store.pitches) {
    if (pitch.status === "sent") {
      counts.sent = (counts.sent ?? 0) + 1;
    }
    if (pitch.status === "replied") {
      counts.replied = (counts.replied ?? 0) + 1;
    }
    if (pitch.status === "linked") {
      counts.linked = (counts.linked ?? 0) + 1;
    }
    if (pitch.recovered) {
      counts.recovered = (counts.recovered ?? 0) + 1;
    }
    if (pitch.referringDomain) {
      domains.add(pitch.referringDomain);
    }
  }
  counts.referringDomains = domains.size;
  return counts;
}
