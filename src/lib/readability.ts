import { countWords } from "../schemas/entity-graph.js";

const SLOP =
  /\b(delve|leverage|robust|unlock|elevate|landscape|game-?changer|it's important to note|in this article|in today's|revolutionize|harness|cutting-edge|seamless(ly)?|empower)\b/i;

export function fleschKincaidGrade(text: string): number {
  const sentences = Math.max(splitSentences(text).length, 1);
  const words = Math.max(countWords(text), 1);
  const syllables = Math.max(countSyllables(text), 1);
  return round1(0.39 * (words / sentences) + 11.8 * (syllables / words) - 15.59);
}

export function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function findSlop(text: string): string[] {
  const hits = new Set<string>();
  if (text.includes("—") || text.includes("–")) {
    hits.add("em-dash");
  }
  const re = new RegExp(SLOP.source, "gi");
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    hits.add(match[0].toLowerCase());
  }
  return [...hits];
}

export function hasMarkdownImage(text: string): boolean {
  return /!\[[^\]]*]\([^)]+\)/.test(text) || /<img\s/i.test(text);
}

export function hasCta(text: string): boolean {
  return /\b(talk to us|contact|get started|book a|try it|start with|sign up|write us|open a pr)\b/i.test(
    text,
  );
}

export function simplifyForGrade(text: string, maxGrade: number): string {
  if (fleschKincaidGrade(text) <= maxGrade) {
    return text.replace(/[—–]/g, "-");
  }
  const sentences = splitSentences(text).flatMap((sentence) => {
    if (countWords(sentence) <= 18) {
      return [sentence.replace(/[—–]/g, "-")];
    }
    const parts = sentence.split(/,\s+(?:and|but|which|that)\s+/i);
    return parts.map((part) => {
      const trimmed = part.replace(/[—–]/g, "-").trim().replace(/[.!?]+$/, "");
      return trimmed.endsWith(".") ? trimmed : `${trimmed}.`;
    });
  });
  return sentences.join(" ");
}

function countSyllables(text: string): number {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  let total = 0;
  for (const word of words) {
    const cleaned = word.replace(/e$/i, "").replace(/[^a-z]/g, "");
    const groups = cleaned.match(/[aeiouy]+/g);
    total += Math.max(groups?.length ?? 1, 1);
  }
  return total;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
