import { Check, Circle } from "lucide-react";
import { cn } from "@/lib/cn";

/**
 * The vendor password rule, the same four checks the server makes
 * (auth.service.ts `passwordRuleProblems`). The server also refuses a few very
 * common passwords; that one is only reported after submitting.
 */
const RULES: { label: string; test: (password: string) => boolean }[] = [
  { label: "At least 8 characters", test: (p) => p.length >= 8 },
  { label: "An upper-case letter", test: (p) => /[A-Z]/.test(p) },
  { label: "A number", test: (p) => /\d/.test(p) },
  { label: "A special character, such as @ # $ !", test: (p) => /[^A-Za-z0-9]/.test(p) },
];

export function passwordMeetsRules(password: string): boolean {
  return RULES.every((rule) => rule.test(password));
}

/** Ticks each rule as the password meets it. */
export function PasswordChecklist({ password, id }: { password: string; id?: string }) {
  return (
    <ul id={id} className="space-y-1 text-sm" aria-label="Password rules">
      {RULES.map((rule) => {
        const met = rule.test(password);
        return (
          <li key={rule.label} className={cn("flex items-center gap-2", met ? "text-emerald-700" : "text-slate-500")}>
            {met ? <Check className="size-4" aria-hidden /> : <Circle className="size-3.5" aria-hidden />}
            <span>{rule.label}</span>
            <span className="sr-only">{met ? "(met)" : "(not met yet)"}</span>
          </li>
        );
      })}
    </ul>
  );
}
