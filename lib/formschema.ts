import { z } from "zod";

export type FieldDef = {
  key: string;
  type: "text" | "email" | "textarea";
  required?: boolean;
  max?: number;
};
export type FormSchema = { captcha?: boolean; fields: FieldDef[] };

/**
 * Compile a stored form_versions.schema into a zod validator.
 * Strict: unknown keys are rejected. Optional fields accept an empty string,
 * because the JotForm history has empty values (Q32).
 */
export function compileSchema(schema: FormSchema) {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const f of schema.fields) {
    let s: z.ZodString = z.string();
    if (f.max) s = s.max(f.max);
    let field: z.ZodTypeAny;
    if (f.type === "email") {
      field = f.required ? s.email().min(1) : z.union([z.literal(""), s.email()]);
    } else {
      field = f.required ? s.trim().min(1) : s;
    }
    shape[f.key] = f.required ? field : field.optional();
  }
  return z.object(shape).strict();
}

/** Field names only. Never echo submitted values. */
export function failedFields(err: z.ZodError): string[] {
  return [...new Set(err.issues.map((i) => String(i.path[0] ?? "_")))];
}
