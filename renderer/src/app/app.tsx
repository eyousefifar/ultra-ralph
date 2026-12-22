import { useEffect } from "react";
import { ThemeProvider } from "@/components/theme-provider";
import { ShellLayout } from "@/components/shell/shell-layout";
import { initRunChannel } from "@/stores/run-store";

export function App() {
  useEffect(() => initRunChannel(), []);
  return (
    <ThemeProvider>
      <ShellLayout />
    </ThemeProvider>
  );
}
