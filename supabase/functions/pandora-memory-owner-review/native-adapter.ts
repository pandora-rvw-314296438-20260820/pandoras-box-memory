import {
  type OwnerRequest,
  parseOwnerRequest,
  type Principal,
  type ResolvedOwnerScope,
  sqlReviewRequest,
  validVerifiedOwner,
  type VerifiedOwner,
} from "./contract.ts";

const PRINCIPAL_KEY = "pandora-mcpmaster-production";
const deny = (code: string) => Object.assign(new Error(code), { code });
const active = (signal?: AbortSignal) => {
  if (signal?.aborted) throw deny("OWNER_REQUEST_ABORTED");
};
const safeError = (error: unknown) => {
  const code = error && typeof error === "object" && "code" in error
    ? String(error.code)
    : "";
  return {
    code: /^[0-9A-Z]{5}$/.test(code) || /^OWNER_[A-Z_]{1,60}$/.test(code)
      ? code
      : "OWNER_DATABASE_UNAVAILABLE",
  };
};

/** Revalidate and lock the exact current workload/project grant before entering
 * the separate owner executor. This role switch is never the identity check. */
export async function resolveOwnerScopeWith(
  tx: any,
  input: OwnerRequest,
  principal: Principal,
): Promise<ResolvedOwnerScope | null> {
  const needsProposal = input.action !== "read_review_receipt";
  if (
    !parseOwnerRequest(input) || principal.is_active !== true ||
    !principal.scopes.includes("memory:read") ||
    !principal.allowed_namespaces.includes(input.namespace) ||
    (needsProposal && !principal.scopes.includes("memory:write"))
  ) throw deny("OWNER_SCOPE_DENIED");
  const rows = await tx`
    select project.id::text as project_id, project.project_key, project.memory_namespace
    from pandora_memory_native.pandora_projects project
    join pandora_memory_native.pandora_project_grants grant_row
      on grant_row.project_id=project.id and grant_row.principal_key=${PRINCIPAL_KEY}
      and grant_row.environment=${principal.environment} and grant_row.is_active
      and grant_row.can_read and grant_row.revoked_at is null
      and (not ${needsProposal}::boolean or (grant_row.can_propose and not grant_row.can_approve))
    join pandora_memory_native.pandora_service_principals actor
      on actor.principal_key=${PRINCIPAL_KEY} and actor.is_active
      and actor.memory_user_id=${principal.memory_user_id}::uuid and actor.environment=${principal.environment}
      and actor.issuer=${principal.issuer} and actor.audience=${principal.audience}
      and actor.subject=${principal.subject} and actor.owner_id=${principal.owner_id}
      and actor.project_id=${principal.project_id} and actor.project_name=${principal.project_name}
      and 'memory:read'=any(actor.scopes) and ${input.namespace}=any(actor.allowed_namespaces)
      and (not ${needsProposal}::boolean or 'memory:write'=any(actor.scopes))
    where project.memory_namespace=${input.namespace} and project.lifecycle_status='active'
      and (${input.project_id ?? null}::uuid is null or project.id=${
    input.project_id ?? null
  }::uuid)
      and (${input.project_key ?? null}::text is null or project.project_key=${
    input.project_key ?? null
  })
    limit 2 for share of project,grant_row,actor`;
  if (rows.length !== 1) return null;
  return {
    projectId: rows[0].project_id,
    projectKey: rows[0].project_key,
    namespace: rows[0].memory_namespace,
  };
}

export async function callOwnerFunctionWith(
  tx: any,
  input: OwnerRequest,
  scope: ResolvedOwnerScope,
  owner: VerifiedOwner,
) {
  if (!validVerifiedOwner(owner)) throw deny("OWNER_IDENTITY_DENIED");
  let rows;
  if (input.action === "read_review_snapshot") {
    rows = await tx`select pandora_memory_native.memory_owner_candidate_v1(
      ${owner.auth_issuer},${owner.auth_subject}::uuid,${owner.verified_at}::timestamptz,
      ${scope.projectId}::uuid,${scope.namespace},${input.candidate_id}::uuid,${input.review_item_id}::uuid) as value`;
  } else if (input.action === "review_candidate") {
    rows = await tx`select pandora_memory_native.memory_owner_review_v1(
      ${owner.auth_issuer},${owner.auth_subject}::uuid,${owner.verified_at}::timestamptz,
      ${tx.json(sqlReviewRequest(input, scope))}::jsonb) as value`;
  } else if (input.action === "read_review_receipt") {
    rows = await tx`select pandora_memory_native.memory_owner_receipt_v1(
      ${owner.auth_issuer},${owner.auth_subject}::uuid,${owner.verified_at}::timestamptz,
      ${scope.projectId}::uuid,${scope.namespace},${input.idempotency_key}) as value`;
  } else throw deny("OWNER_REQUEST_INVALID");
  if (rows.length !== 1 || rows[0].value === undefined) {
    throw deny("OWNER_RESULT_INVALID");
  }
  return rows[0].value;
}

export function createNativeOwnerClient(sql: any) {
  function from(table: string) {
    const filters: Record<string, unknown> = {};
    const query = {
      select(_fields: string) {
        return query;
      },
      eq(key: string, value: unknown) {
        filters[key] = value;
        return query;
      },
      async maybeSingle() {
        try {
          if (
            table !== "pandora_service_principals" ||
            filters.principal_key !== PRINCIPAL_KEY ||
            filters.is_active !== true
          ) throw deny("OWNER_TABLE_DENIED");
          const data = await sql.begin(async (tx: any) => {
            await tx`set local role pandora_memory_runtime`;
            await tx`set local statement_timeout='4s'`;
            await tx`set local lock_timeout='3s'`;
            const rows =
              await tx`select issuer,audience,subject,owner_id,project_id,project_name,environment,memory_user_id,allowed_namespaces,scopes,is_active
              from pandora_memory_native.pandora_service_principals
              where principal_key='pandora-mcpmaster-production' and is_active limit 2`;
            if (rows.length > 1) throw deny("OWNER_PRINCIPAL_AMBIGUOUS");
            return rows[0] ?? null;
          });
          return { data, error: null };
        } catch (error) {
          return { data: null, error: safeError(error) };
        }
      },
    };
    return query;
  }

  async function execute(
    input: OwnerRequest,
    principal: Principal,
    owner: VerifiedOwner,
    signal?: AbortSignal,
  ) {
    let mutationDispatched = false;
    let scope: ResolvedOwnerScope | null = null;
    try {
      if (!parseOwnerRequest(input) || !validVerifiedOwner(owner)) {
        throw deny("OWNER_REQUEST_INVALID");
      }
      active(signal);
      const data = await sql.begin(async (tx: any) => {
        active(signal);
        await tx`set local role pandora_memory_runtime`;
        await tx`set local statement_timeout='8s'`;
        await tx`set local lock_timeout='3s'`;
        scope = await resolveOwnerScopeWith(tx, input, principal);
        if (!scope) throw deny("OWNER_SCOPE_DENIED");
        active(signal);
        await tx`set local role pandora_memory_owner_executor`;
        active(signal);
        mutationDispatched = input.action === "review_candidate";
        return await callOwnerFunctionWith(tx, input, scope, owner);
      });
      // sql.begin resolves only after COMMIT, never at INSERT RETURNING.
      return { data, scope, error: null, mutationDispatched };
    } catch (error) {
      return { data: null, scope, error: safeError(error), mutationDispatched };
    }
  }
  return { from, execute };
}
