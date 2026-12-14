import type { AlertSeverity } from "@shared/contracts";
import { FilterPicker, type FilterPickerOption } from "./FilterPicker";

type SeverityValue = "all" | AlertSeverity;

const SEVERITY_OPTIONS: ReadonlyArray<FilterPickerOption<SeverityValue>> = [
  { value: "all", label: "Tất cả mức độ" },
  { value: "critical", label: "critical" },
  { value: "warning", label: "warning" },
  { value: "info", label: "info" },
];

interface SeverityPickerProps {
  id: string;
  value: SeverityValue;
  onValueChange: (value: SeverityValue) => void;
}

export function SeverityPicker({ id, value, onValueChange }: SeverityPickerProps) {
  return (
    <FilterPicker
      id={id}
      ariaLabel="Mức độ"
      value={value}
      options={SEVERITY_OPTIONS}
      onValueChange={onValueChange}
    />
  );
}
