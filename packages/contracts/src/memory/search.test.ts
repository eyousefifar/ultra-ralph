import { FACT_PAGE_SQL, SCHEMA_SQL, countLabel, foldText, likeNeedle } from "./search";

describe("memory search", () => {
  it("folds case and escapes LIKE wildcards", () => {
    expect(foldText("CiTe")).toBe("cite");
    expect(likeNeedle("LINK")).toBe("%link%");
    expect(likeNeedle("%_")).toBe("%\\%\\_%");
  });

  it("reports N of M only when the filter is narrower", () => {
    expect(countLabel(4, 4)).toBe("4");
    expect(countLabel(1, 4)).toBe("1 of 4");
    expect(countLabel(3, 4000)).toBe("3 of 4,000");
  });

  it("searches folded columns with LIKE and keeps the spec tables", () => {
    expect(SCHEMA_SQL).toContain("units");
    expect(SCHEMA_SQL).toContain("text_fold");
    expect(SCHEMA_SQL).toContain("subject_fold");
    expect(SCHEMA_SQL).not.toContain("postgres");
    expect(FACT_PAGE_SQL).toContain("subject_fold LIKE");
    expect(FACT_PAGE_SQL).not.toContain("MATCH");
  });
});
