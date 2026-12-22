import { describe, expect, it } from "vitest";
import type { FormFieldT } from "../contracts/workflow";
import { gateValuesIssues } from "./gate-values";

const fields: FormFieldT[] = [
  { id: "name", label: "Name", kind: "text", required: true, maxLength: 10 },
  { id: "count", label: "Count", kind: "number" },
  { id: "ok", label: "OK", kind: "boolean" },
  {
    id: "tone",
    label: "Tone",
    kind: "select",
    options: [{ value: "warm", label: "Warm" }],
  },
  { id: "color", label: "Color", kind: "color" },
  { id: "file", label: "File", kind: "file" },
];

describe("gateValuesIssues", () => {
  it("accepts valid values and optional omissions", () => {
    expect(
      gateValuesIssues(fields, {
        name: "Ada",
        count: 3,
        ok: true,
        tone: "warm",
        color: "#ffaa00",
        file: { name: "a.txt", base64: "YQ==" },
      }),
    ).toEqual([]);
    expect(gateValuesIssues(fields, { name: "Ada" })).toEqual([]);
  });

  it("refuses missing required fields and wrong types", () => {
    expect(gateValuesIssues(fields, {})).toContain("name is required");
    expect(gateValuesIssues(fields, { name: "Ada", count: "3" })).toContain("count must be a number");
    expect(gateValuesIssues(fields, { name: "Ada", ok: "yes" })).toContain("ok must be true or false");
    expect(gateValuesIssues(fields, { name: "Ada", tone: "cold" })).toContain("tone is not an offered option");
    expect(gateValuesIssues(fields, { name: "Ada", color: "red" })).toContain("color must be a #rrggbb color");
    expect(gateValuesIssues(fields, { name: "Ada", file: { name: "x" } })).toContain("file must be an uploaded file");
  });

  it("refuses overlong text, unknown fields, and non-objects", () => {
    expect(gateValuesIssues(fields, { name: "01234567890" })).toContain("name is longer than 10 characters");
    expect(gateValuesIssues(fields, { name: "Ada", extra: 1 })).toContain("unknown field extra");
    expect(gateValuesIssues(fields, null)).toEqual(["values must be an object"]);
  });
});
