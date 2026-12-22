import { useTheme, type ThemeChoice } from "@/components/theme-provider";
import { cn } from "@/lib/utils";

const OPTIONS: ReadonlyArray<{
  choice: ThemeChoice;
  label: string;
  testId: string;
}> = [
  { choice: "cupertino", label: "Light", testId: "theme-light" },
  { choice: "midnight", label: "Dark", testId: "theme-dark" },
  { choice: "system", label: "Auto", testId: "theme-system" },
];

interface ThemeControlProps {
  choice: ThemeChoice;
  onChoose: (choice: ThemeChoice) => void;
}

// Props keep the unit test free of a provider. The title bar omits them and
// reads theme context here, so TitleBar itself does not call useTheme.
export function ThemeControl(props: Partial<ThemeControlProps> = {}) {
  if (props.choice !== undefined && props.onChoose !== undefined) {
    return <ThemeControlView choice={props.choice} onChoose={props.onChoose} />;
  }
  return <ThemeControlFromContext />;
}

function ThemeControlFromContext() {
  const { theme, setTheme } = useTheme();
  return <ThemeControlView choice={theme} onChoose={setTheme} />;
}

function ThemeControlView({ choice, onChoose }: ThemeControlProps) {
  return (
    <div
      role="radiogroup"
      aria-label="Appearance"
      data-testid="theme-control"
      className="flex h-8 items-center gap-0.5 rounded-[9px] border border-border bg-secondary p-[3px]"
    >
      {OPTIONS.map((option) => (
        <button
          key={option.choice}
          type="button"
          role="radio"
          aria-checked={choice === option.choice}
          data-testid={option.testId}
          title={option.label}
          onClick={() => onChoose(option.choice)}
          className={cn(
            "h-full rounded-[6px] px-2.5 text-[11.5px] font-medium transition-all duration-150",
            choice === option.choice
              ? "bg-card text-accent-ink shadow-xs"
              : "text-muted-foreground hover:bg-surface-hover hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
