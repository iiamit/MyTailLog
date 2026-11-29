import { LoadingBoard } from "@/ui/ShellStates";

/** The maintenance screens' skeleton (03 §16), so a slow load of this section never shows another section's board. */
export default function Loading() {
  return <LoadingBoard section="maint" />;
}
