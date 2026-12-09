/**
 * Compile bounded lexical retrieval terms without letting one request field
 * consume another field's entire budget. This only selects search terms; it
 * never resolves a project, changes a grant, or establishes action authority.
 */
export const RETRIEVAL_QUERY_VERSION = "memory.retrieval-query.v1";
const MAX_TERMS = 12;
const MIN_TERM_LENGTH = 3;
const MAX_TERM_LENGTH = 64;
const MAX_QUERY_CHARS = 4_000;
const MAX_TASK_CHARS = 2_000;
const MAX_CAPABILITIES = 16;
const MAX_CAPABILITY_CHARS = 96;
const STOP_TERMS = new Set([
  "and", "are", "for", "from", "has", "have", "its", "not", "our", "that",
  "the", "their", "them", "there", "these", "this", "was", "were", "what",
  "when", "which", "with", "you", "your",
]);

type SourceName = "query" | "current_task" | "required_capabilities";
type QueryMode = "query_only" | "task_aware";
type TokenSource = {
  enabled: boolean;
  terms: string[];
  inputTruncated: boolean;
  clippedTermCount: number;
};
type SourceDescriptor = {
  enabled: boolean;
  eligibleTerms: number;
  selectedTerms: number;
  omittedTerms: number;
  inputTruncated: boolean;
  clippedTermCount: number;
};
export type RetrievalQueryDescriptor = {
  schemaVersion: typeof RETRIEVAL_QUERY_VERSION;
  mode: QueryMode;
  maxTerms: number;
  selectedTerms: number;
  eligibleUniqueTerms: number;
  omittedUniqueTerms: number;
  sources: Record<SourceName, SourceDescriptor>;
};

export function normalizeRetrievalText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

function tokenize(text: string, maxChars: number): TokenSource {
  const normalized = normalizeRetrievalText(text.slice(0, maxChars));
  const bounded = normalized.slice(0, maxChars);
  const terms = new Set<string>();
  let clippedTermCount = 0;
  // Dots and underscores separate capability identifiers into the same lexical
  // words used by existing retrieval. Each emitted term remains valid for the
  // SQL 3–64-character alphanumeric/path-token contract.
  const candidates = bounded.match(/[\p{L}\p{N}]+(?:[/:+-][\p{L}\p{N}]+)*/gu) ?? [];
  for (const candidate of candidates) {
    const characters = [...candidate];
    if (characters.length < MIN_TERM_LENGTH || STOP_TERMS.has(candidate)) continue;
    if (characters.length > MAX_TERM_LENGTH) clippedTermCount += 1;
    // PostgreSQL length(text) counts characters, not UTF-16 code units. Avoid
    // emitting half of a supplementary-plane letter at the clipping boundary.
    terms.add(characters.slice(0, MAX_TERM_LENGTH).join(""));
  }
  return {
    enabled: true,
    terms: [...terms],
    inputTruncated: text.length > maxChars || normalized.length > maxChars,
    clippedTermCount,
  };
}

function disabledSource(): TokenSource {
  return { enabled: false, terms: [], inputTruncated: false, clippedTermCount: 0 };
}

export function compileRetrievalQuery(input: {
  query: string;
  currentTask?: string | null;
  requiredCapabilities?: readonly string[];
  mode: QueryMode;
}): { terms: string[]; descriptor: RetrievalQueryDescriptor } {
  const taskAware = input.mode === "task_aware";
  const capabilities = [...new Set(input.requiredCapabilities ?? [])].sort();
  const boundedCapabilities = capabilities.slice(0, MAX_CAPABILITIES);
  const capabilitySource = taskAware
    ? tokenize(
      boundedCapabilities.map((value) => value.slice(0, MAX_CAPABILITY_CHARS)).join(" "),
      MAX_CAPABILITIES * (MAX_CAPABILITY_CHARS + 1),
    )
    : disabledSource();
  if (taskAware) {
    capabilitySource.inputTruncated ||= capabilities.length > MAX_CAPABILITIES ||
      boundedCapabilities.some((value) => value.length > MAX_CAPABILITY_CHARS);
  }
  const sources: Record<SourceName, TokenSource> = {
    query: tokenize(input.query, MAX_QUERY_CHARS),
    current_task: taskAware
      ? tokenize(input.currentTask ?? "", MAX_TASK_CHARS)
      : disabledSource(),
    required_capabilities: capabilitySource,
  };
  const order: SourceName[] = ["query", "current_task", "required_capabilities"];
  const budgets: Record<SourceName, number> = taskAware
    ? { query: 6, current_task: 4, required_capabilities: 2 }
    : { query: MAX_TERMS, current_task: 0, required_capabilities: 0 };
  const cursors: Record<SourceName, number> = {
    query: 0,
    current_task: 0,
    required_capabilities: 0,
  };
  const selected = new Set<string>();

  function takeNext(source: SourceName): boolean {
    const candidates = sources[source].terms;
    while (cursors[source] < candidates.length && selected.size < MAX_TERMS) {
      const term = candidates[cursors[source]++];
      if (selected.has(term)) continue;
      selected.add(term);
      return true;
    }
    return false;
  }

  for (const source of order) {
    for (let slot = 0; slot < budgets[source]; slot += 1) {
      if (!takeNext(source)) break;
    }
  }
  // Reuse every available slot: an empty, short, or duplicate-only source must
  // not shrink the overall search budget. Each pass is deterministic.
  while (selected.size < MAX_TERMS) {
    let added = false;
    for (const source of order) added = takeNext(source) || added;
    if (!added) break;
  }

  const eligible = new Set(order.flatMap((source) => sources[source].terms));
  const describe = (source: SourceName): SourceDescriptor => {
    const value = sources[source];
    const covered = value.terms.filter((term) => selected.has(term)).length;
    return {
      enabled: value.enabled,
      eligibleTerms: value.terms.length,
      selectedTerms: covered,
      omittedTerms: value.terms.length - covered,
      inputTruncated: value.inputTruncated,
      clippedTermCount: value.clippedTermCount,
    };
  };
  return {
    terms: [...selected],
    descriptor: {
      schemaVersion: RETRIEVAL_QUERY_VERSION,
      mode: input.mode,
      maxTerms: MAX_TERMS,
      selectedTerms: selected.size,
      eligibleUniqueTerms: eligible.size,
      omittedUniqueTerms: eligible.size - selected.size,
      sources: {
        query: describe("query"),
        current_task: describe("current_task"),
        required_capabilities: describe("required_capabilities"),
      },
    },
  };
}
