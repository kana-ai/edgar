/** A JSON value as a `jsonb` column returns it; the same shape the generated types use. */
export type Json = JsonValue;

/** A JSON array. */
export type JsonArray = JsonValue[];

/** A JSON object. */
export type JsonObject = { [key: string]: JsonValue | undefined };

/** A JSON scalar. */
export type JsonPrimitive = boolean | number | string | null;

/** Any JSON value. */
export type JsonValue = JsonArray | JsonObject | JsonPrimitive;
