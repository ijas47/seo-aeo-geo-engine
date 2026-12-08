import { readJsonStore, writeJsonStore } from "../lib/store.js";

export interface FounderNote {
  at: string;
  note: string;
  tags: string[];
}

export interface FeedbackStore {
  notes: FounderNote[];
}

const DEFAULT_PATH = "data/founder-feedback.json";

export async function addFounderFeedback(
  note: string,
  tags: string[] = [],
  path = DEFAULT_PATH,
): Promise<FounderNote> {
  const store = await loadFounderFeedback(path);
  const entry: FounderNote = {
    at: new Date().toISOString(),
    note: note.trim(),
    tags,
  };
  store.notes.push(entry);
  await writeJsonStore(path, store);
  return entry;
}

export async function loadFounderFeedback(path = DEFAULT_PATH): Promise<FeedbackStore> {
  return readJsonStore<FeedbackStore>(path, { notes: [] });
}

export function feedbackPromptBlock(store: FeedbackStore, limit = 8): string {
  if (store.notes.length === 0) {
    return "";
  }
  const recent = store.notes.slice(-limit);
  return [
    "Founder feedback to apply:",
    ...recent.map((item) => `- ${item.note}`),
  ].join("\n");
}
