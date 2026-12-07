import { Toaster } from "sonner";
import { useTheme } from "@/lib/theme";

/** The one toaster for the portal: action results ("Crane deactivated.") show here. */
export function AppToaster() {
  const { theme } = useTheme();
  return <Toaster theme={theme} position="bottom-right" richColors closeButton />;
}
