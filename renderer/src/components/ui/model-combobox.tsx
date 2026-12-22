import { useEffect } from "react";
import { observer } from "mobx-react-lite";
import { modelsStore } from "@/stores/models-store";
import { Combobox, type ComboboxOption } from "./combobox";

export interface ModelComboboxProps {
  agent: string;
  value: string;
  onChange: (next: string) => void;
  "data-testid"?: string;
  "aria-label"?: string;
  className?: string;
  triggerClassName?: string;
  compact?: boolean;
  disabled?: boolean;
}

/**
 * Searchable model picker shared by Chat and the Inspector. The empty value
 * maps to the harness default; options come from the cached per-harness
 * catalog fetched by the run-host.
 */
export const ModelCombobox = observer(function ModelCombobox({
  agent,
  value,
  onChange,
  "data-testid": testId,
  "aria-label": ariaLabel = "Model",
  className,
  triggerClassName,
  compact,
  disabled,
}: ModelComboboxProps) {
  useEffect(() => {
    modelsStore.ensure(agent);
  }, [agent]);

  const catalog = modelsStore.catalogFor(agent);
  const loading = modelsStore.catalogs.has(agent) && catalog.status === "loading";
  const options: ComboboxOption[] = [
    {
      value: "",
      label: "(harness default)",
      description: "Use the harness's configured default model",
    },
    ...modelsStore.optionsWith(agent, value).map((option) => ({
      value: option.id,
      label: option.displayName ?? option.id,
      ...(option.displayName !== undefined && option.displayName !== option.id ? { description: option.id } : {}),
      ...(option.isDefault ? { hint: "default" } : {}),
    })),
  ];

  return (
    <Combobox
      data-testid={testId}
      aria-label={ariaLabel}
      value={value}
      onChange={onChange}
      options={options}
      placeholder="(harness default)"
      loading={loading}
      note={catalog.unavailable}
      searchable={options.length > 7}
      searchPlaceholder="Search models…"
      emptyText="No models found"
      className={className}
      triggerClassName={triggerClassName}
      compact={compact}
      disabled={disabled}
    />
  );
});
