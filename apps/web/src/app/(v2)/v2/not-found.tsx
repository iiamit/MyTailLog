import type { Metadata } from "next";
import { NotFoundBoard } from "@/ui/ShellStates";

export const metadata: Metadata = { title: "Not found" };

/** notFound() anywhere in the new design without a closer boundary: an aircraft this account can't open, for one. */
export default function V2NotFound() {
  return (
    <div className="flex h-dvh flex-col">
      <NotFoundBoard />
    </div>
  );
}
