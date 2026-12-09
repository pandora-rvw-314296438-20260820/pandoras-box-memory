// Extract the actual fixed SELECTs without connecting to any database.
import { readCandidateReceiptWith, sanitizeCandidateReceiptRows } from "../ops/memory-cutover/tokyo/functions/pandora-memory-search/candidate-receipt.ts";
import { readRecordWith, sanitizeRecordRows } from "../ops/memory-cutover/tokyo/functions/pandora-memory-search/record-read.ts";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";

const principal = {
  issuer: "https://oidc.vercel.com/fixture", audience: "https://vercel.com/fixture",
  subject: "owner:fixture:project:mcpmaster:environment:production",
  owner_id: "team_fixture", project_id: "prj_fixture", project_name: "mcpmaster",
  environment: "production", memory_user_id: "0a436417-517f-461f-819f-08f66899cdda",
  allowed_namespaces: ["real_life"], scopes: ["memory:read", "memory:write"], is_active: true,
};
const scope = {
  principal, namespace: "real_life",
  projectId: "43f619bb-ecc2-4a9a-bd56-424325eb81ac", projectKey: "memory",
};
const cases = [
  ["candidate", readCandidateReceiptWith, { ...scope, candidateId: "65afc73e-b03a-4c2e-9f48-2bdd331429e1" }],
  ["record", readRecordWith, { ...scope, recordId: "33e5b2de-048b-4814-b601-7d7daac7a649" }],
];

if (process.argv[2] === "sanitize") {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const payload = JSON.parse(input);
  const definition = cases.find(([name]) => name === payload.kind);
  if (!definition) throw new Error("Unknown synthetic read kind");
  const result = payload.kind === "candidate"
    ? sanitizeCandidateReceiptRows(payload.rows, definition[2])
    : sanitizeRecordRows(payload.rows, definition[2]);
  process.stdout.write(JSON.stringify(result));
} else {
  const queries = {};
  for (const [name, read, input] of cases) {
    const tx = async (strings, ...values) => {
      queries[name] = { sql: strings.join("%s"), values, input };
      return [];
    };
    await read(tx, input);
  }
  // Compile only the existing scoped adapter definition, never its Deno server.
  const evidenceSource = await readFile(new URL("../ops/memory-cutover/tokyo/functions/pandora-memory-evidence/index.ts", import.meta.url), "utf8");
  const start = evidenceSource.indexOf("const candidateCols=");
  const end = evidenceSource.indexOf("\nDeno.serve(");
  if (start < 0 || end <= start) throw new Error("Scoped evidence adapter boundary missing");
  const context = vm.createContext({});
  vm.runInContext(stripTypeScriptTypes(evidenceSource.slice(start, end) + "\nglobalThis.scopedClient = scopedClient;"), context);
  const tx = async (strings, ...values) => {
    queries.correction = { sql: strings.join("%s"), values };
    return [];
  };
  await context.scopedClient(tx, principal, false).readCorrectionTarget({
    namespace: scope.namespace, project_id: scope.projectId,
    correction_of: cases[1][2].recordId, correction_expected_content_hash: "a".repeat(64),
    correction_expected_version: 1,
  });
  process.stdout.write(JSON.stringify(queries));
}
