import { useQuery } from "@tanstack/react-query";
import { Select } from "@/components/ui/form";
import { fetchCities } from "@/lib/fleet";

/**
 * The crane City field: a choice from the towns listed for the chosen state.
 *
 * A crane saved before the list existed (or deployed to an RFQ site) can hold a
 * city that is not on it. That value stays selectable as it is, so an edit that
 * does not touch the location still saves; the server accepts it unchanged.
 */
export function CitySelect({
  id,
  stateCode,
  value,
  onChange,
  invalid,
  disabled = false,
}: {
  id: string;
  stateCode: string;
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
  disabled?: boolean;
}) {
  const cities = useQuery({
    queryKey: ["cities", stateCode],
    queryFn: () => fetchCities(stateCode),
    enabled: stateCode !== "",
    staleTime: Infinity,
  });

  const names = cities.data ?? [];
  const options = names.map((name) => ({ value: name, label: name }));
  if (value && cities.isSuccess && !names.includes(value)) {
    options.unshift({ value, label: `${value} (current, not on the list)` });
  }

  const placeholder =
    stateCode === ""
      ? "Choose the state first"
      : cities.isPending
        ? "Loading towns…"
        : cities.isError
          ? "Could not load towns"
          : "Select a city";

  return (
    <Select
      id={id}
      value={value}
      onChange={onChange}
      options={options}
      placeholder={placeholder}
      invalid={invalid}
      disabled={disabled || stateCode === "" || !cities.isSuccess}
    />
  );
}
