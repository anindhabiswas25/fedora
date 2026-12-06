import agreementSchema from "@fedora/schemas/json/agreement.schema.json" with { type: "json" };
import commonSchema from "@fedora/schemas/json/common.schema.json" with { type: "json" };
import errorSchema from "@fedora/schemas/json/error.schema.json" with { type: "json" };
import quoteRequestSchema from "@fedora/schemas/json/quote-request.schema.json" with {
  type: "json",
};
import manifestSchema from "@fedora/schemas/json/service-manifest.schema.json" with {
  type: "json",
};
import commonV2Schema from "@fedora/schemas/json/v2/common.schema.json" with { type: "json" };
import errorV2Schema from "@fedora/schemas/json/v2/error.schema.json" with { type: "json" };
import intentSchema from "@fedora/schemas/json/v2/intent.schema.json" with { type: "json" };
import manifestV2Schema from "@fedora/schemas/json/v2/service-manifest.schema.json" with {
  type: "json",
};
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import type { FastifyInstance } from "fastify";

/**
 * Route validation uses JSON Schema 2020-12 and the frozen Step 1 schemas by $id, so the API accepts
 * exactly what the schemas package accepts. The same schemas are published in the OpenAPI document.
 */
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ??
  addFormatsModule) as (ajv: Ajv2020) => Ajv2020;

export const SHARED_SCHEMAS = [
  commonSchema,
  errorSchema,
  quoteRequestSchema,
  manifestSchema,
  agreementSchema,
  // v2 (ADR-010): beside v1, never inside it.
  commonV2Schema,
  errorV2Schema,
  manifestV2Schema,
  intentSchema,
];

function makeAjv(coerce: boolean): Ajv2020 {
  const a = new Ajv2020({
    strict: true,
    allErrors: true,
    allowUnionTypes: true,
    removeAdditional: false,
    useDefaults: true,
    coerceTypes: coerce,
  });
  addFormats(a);
  a.addKeyword("example");
  for (const s of SHARED_SCHEMAS) a.addSchema(s);
  return a;
}

const bodyAjv = makeAjv(false);
/** Query strings and path params arrive as strings; integers there are coerced. */
const paramAjv = makeAjv(true);

export const ajv = {
  compile(schema: unknown, httpPart?: string) {
    return (
      httpPart === "querystring" || httpPart === "params" || httpPart === "headers"
        ? paramAjv
        : bodyAjv
    ).compile(schema as object);
  },
};

export function registerSharedSchemas(app: FastifyInstance): void {
  for (const s of SHARED_SCHEMAS) app.addSchema(s);
}

// ---------------------------------------------------------------- reusable fragments

export const ref = {
  error: { $ref: "urn:fedora:schema:error:1" },
  manifest: { $ref: "urn:fedora:schema:service-manifest:1" },
  quoteRequest: { $ref: "urn:fedora:schema:quote-request:1" },
  agreement: { $ref: "urn:fedora:schema:agreement:1" },
  address: { $ref: "urn:fedora:schema:common:1#/$defs/address" },
  bytes32: { $ref: "urn:fedora:schema:common:1#/$defs/bytes32" },
  baseUnits: { $ref: "urn:fedora:schema:common:1#/$defs/uint256String" },
  sha256Label: { $ref: "urn:fedora:schema:common:1#/$defs/sha256Label" },
  profile: { $ref: "urn:fedora:schema:common:1#/$defs/evaluationProfile" },
} as const;

export const refV2 = {
  error: { $ref: "urn:fedora:schema:error:2" },
  manifest: { $ref: "urn:fedora:schema:service-manifest:2" },
  categoryId: { $ref: "urn:fedora:schema:common:2#/$defs/categoryId" },
  capabilityId: { $ref: "urn:fedora:schema:common:2#/$defs/capabilityId" },
  profileId: { $ref: "urn:fedora:schema:common:2#/$defs/profileId" },
  catalogStatus: { $ref: "urn:fedora:schema:common:2#/$defs/catalogStatus" },
  semver: { $ref: "urn:fedora:schema:common:1#/$defs/semver" },
} as const;

/** Error responses for /v2 routes (v2 error vocabulary). */
export function errorsV2(...statuses: number[]) {
  return Object.fromEntries(
    statuses.map((s) => [s, { description: "Error object (v2)", ...refV2.error }]),
  );
}

export const signature65 = { type: "string", pattern: "^0x[0-9a-fA-F]{130}$" } as const;

export function idParam(prefix: string) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["id"],
    properties: { id: { type: "string", pattern: `^${prefix}_[0-9A-HJKMNP-TV-Z]{26}$` } },
  } as const;
}

export const paginationQuery = {
  cursor: { type: "string", maxLength: 200 },
  limit: { type: "integer", minimum: 1, maximum: 100, default: 25 },
} as const;

/** Standard error responses for the OpenAPI document. */
export function errors(...statuses: number[]) {
  return Object.fromEntries(
    statuses.map((s) => [s, { description: "Error object", ...ref.error }]),
  );
}

export function encodeCursor(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}

export function decodeCursor(cursor: string | undefined): string | null {
  if (!cursor) return null;
  const s = Buffer.from(cursor, "base64url").toString("utf8");
  return /^[A-Za-z0-9_:.-]{1,120}$/.test(s) ? s : null;
}
