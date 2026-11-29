"use client";

import { createContext, useContext } from "react";

export type AircraftShell = { id: string; tail: string };

const Ctx = createContext<AircraftShell | null>(null);

/** The open aircraft, for the shell states rendered inside its binder (not-found, error, loading; 03 §16). */
export function AircraftShellProvider({ value, children }: { value: AircraftShell; children: React.ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAircraftShell(): AircraftShell | null {
  return useContext(Ctx);
}

/**
 * The tail above the board title at tablet width (768 to 1023, 03 §15): there the spine's label column hides and the
 * rail plate shows the tail alone, so the board head carries it. Hidden in every other band and outside a binder.
 */
export function BoardTail() {
  const shell = useContext(Ctx);
  if (!shell) return null;
  return (
    <p data-testid="board-tail" className="board-tail hidden w-full text-small font-bold text-on-board-2 md:max-lg:block">
      {shell.tail}
    </p>
  );
}
