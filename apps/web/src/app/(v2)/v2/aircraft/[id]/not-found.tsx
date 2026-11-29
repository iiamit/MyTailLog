import type { Metadata } from "next";
import { NotFoundBoard } from "@/ui/ShellStates";

export const metadata: Metadata = { title: "Not found" };

/** An entry, page or item that doesn't exist on this aircraft: drawn inside the binder, with "Go to {tail}". */
export default function AircraftNotFound() {
  return <NotFoundBoard />;
}
