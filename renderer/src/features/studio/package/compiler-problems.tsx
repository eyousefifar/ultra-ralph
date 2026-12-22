import type { PackageCompileIssue } from "@shared/preload-api";

export interface CompilerProblemsProps {
  issues: readonly PackageCompileIssue[];
  onSelect: (path: string) => void;
}

export function CompilerProblems({ issues, onSelect }: CompilerProblemsProps) {
  return (
    <section
      data-testid="package-problems"
      aria-label="Compiler problems"
      className="max-h-40 shrink-0 overflow-auto border-t border-border bg-card/60 px-3 py-2"
    >
      <div className="flex items-center gap-2 text-[11px]">
        <h3 className="font-medium">Problems</h3>
        <span className="text-muted-foreground">
          {issues.length === 0 ? "none" : `${issues.length} issue${issues.length === 1 ? "" : "s"}`}
        </span>
      </div>
      {issues.length === 0 ? (
        <p className="mt-1 text-[12px] text-muted-foreground">No problems.</p>
      ) : (
        <ul className="mt-1 space-y-1">
          {issues.map((issue, index) => (
            <li key={`${issue.file}-${issue.field}-${index}`}>
              <button
                type="button"
                className="block w-full rounded-sm px-1 py-0.5 text-left text-[12px] hover:bg-accent"
                title={issue.file}
                onClick={() => onSelect(issue.file)}
              >
                <span className="font-mono text-foreground">{issue.file}</span>
                <span className="text-muted-foreground"> · {issue.field}: </span>
                <span className="text-destructive">{issue.message}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
